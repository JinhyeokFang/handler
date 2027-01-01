import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

const folder = mkdtempSync(join(existsSync("/tmp") ? "/tmp" : tmpdir(), "tui-"));
process.env.HANDLER_CONFIG_DIR = folder;
const { apiSocketPath, clientSocketPath, LineReader, os } = await import("@handler/shared");
const { App } = await import("./app.js");
assert.ok(clientSocketPath().startsWith(folder));

const PANE = "w1:p1";
const POPUP = "w1:p9";
const state = {
  clients: 1,
  ui_state: {},
  tab_layouts: [{ workspace_id: "w1", tab_id: "w1:t1", root: { type: "pane", pane_id: PANE }, focused_pane_id: PANE, zoomed: false }],
  snapshot: {
    focused_workspace_id: "w1",
    focused_tab_id: "w1:t1",
    focused_pane_id: PANE,
    workspaces: [{ workspace_id: "w1", kind: "team", number: 1, label: "team", focused: true, pane_count: 1, tab_count: 1, active_tab_id: "w1:t1", agent_status: "unknown" }],
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "one", focused: true, pane_count: 1, agent_status: "unknown" }],
    panes: [{ pane_id: PANE, terminal_id: "t", workspace_id: "w1", tab_id: "w1:t1", focused: true, agent_status: "unknown", revision: 1, kind: "terminal" }],
    layouts: [],
    agents: [],
  },
};

const servers: Server[] = [];
const live = new Set<Socket>();
let attaches = 0;
let refuse = 0;
const writes: string[] = [];
const asked: { method: string; params: Record<string, string> }[] = [];

function serve(path: string): Promise<void> {
  const server = createServer((socket) => {
    if (path === clientSocketPath()) live.add(socket);
    socket.on("close", () => live.delete(socket));
    socket.on("error", () => undefined);
    const reader = new LineReader((line) => {
      const { id, method, params } = JSON.parse(line) as { id: string; method: string; params: Record<string, string> };
      asked.push({ method, params });
      if (method === "client.attach") {
        attaches += 1;
        if (refuse > 0) {
          refuse -= 1;
          socket.destroy();
          return;
        }
      }
      if (method === "pane.write") return void writes.push(`${params.pane_id} ${params.data}`);
      if (method === "pane.set_size") return;
      if (method === "popup.close") return void socket.write(`${JSON.stringify({ id, error: { code: "popup_not_open", message: "no popup is open" } })}\n`);
      socket.write(`${JSON.stringify({ id, result: { type: "ok", ...(method.startsWith("client.") ? state : {}) } })}\n`);
    });
    socket.on("data", (data) => reader.push(data));
  });
  servers.push(server);
  if (os.name === "windows") writeFileSync(path, String(process.pid));
  return new Promise((resolve) => server.listen(os.socketAddress(path), resolve));
}

const say = (event: string, data: object) => live.forEach((socket) => socket.write(`${JSON.stringify({ event, data: { type: event, ...data } })}\n`));

function screen(columns = 90): { input: PassThrough; output: Writable & { columns: number }; shown: () => string; ended: Promise<{ code: number }> } {
  const input = new PassThrough();
  let shown = "";
  const output = Object.assign(new Writable({ write: (chunk, _encoding, done) => done(void (shown += chunk)) }), { columns, rows: 24 });
  return { input, output, shown: () => shown, ended: new App({ input: input as unknown as NodeJS.ReadStream, output: output as unknown as NodeJS.WriteStream, env: { TERM: "xterm-256color" } }).run() };
}

async function until(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !done(); tries += 1) await sleep(25);
  assert.ok(done());
}

await serve(apiSocketPath());
await serve(clientSocketPath());
after(() => {
  for (const server of servers) server.close();
  for (const socket of live) socket.destroy();
  rmSync(folder, { recursive: true, force: true });
});

test("a popup is forgotten when the daemon goes away, so keys reach the pane and the screen can be left", async () => {
  const { input, ended } = screen();
  await until(() => live.size === 1);
  await sleep(100);
  say("popup_opened", { popup: { popup_id: "popup-1", workspace_id: "w1", tab_id: "w1:t1", width: null, height: null, pane_id: POPUP, plugin: null, title: null } });
  await sleep(100);
  input.write("a");
  await until(() => writes.includes(`${POPUP} a`));
  const before = attaches;
  live.forEach((socket) => socket.destroy());
  await until(() => attaches === before + 1 && live.size === 1);
  await sleep(100);
  input.write("b");
  await until(() => writes.includes(`${PANE} b`));
  say("popup_opened", { popup: { popup_id: "popup-2", workspace_id: "w1", tab_id: "w1:t1", width: null, height: null, pane_id: POPUP, plugin: null, title: null } });
  await sleep(100);
  input.write("\x02x");
  await sleep(150);
  input.write("c");
  await until(() => writes.includes(`${PANE} c`));
  input.write("\x02q");
  assert.equal((await ended).code, 0);
});

test("losing the connection again while coming back leaves only one connection", async () => {
  await until(() => live.size === 0);
  const { input, ended } = screen();
  await until(() => live.size === 1);
  await sleep(100);
  refuse = 2;
  const before = attaches;
  live.forEach((socket) => socket.destroy());
  await until(() => refuse === 0 && live.size === 1);
  await sleep(1_300);
  assert.equal(live.size, 1);
  assert.equal(attaches, before + 3);
  input.write("\x02q");
  assert.equal((await ended).code, 0);
});

test("commands from the settings run with the shell of this system", async () => {
  await until(() => live.size === 0);
  const made = join(folder, "made by key.txt");
  const config = join(folder, "config.toml");
  writeFileSync(config, `[ui]\ntab_bar_right = [{ type = "command", command = "echo from-the-bar", timeout_seconds = 20 }]\n\n[[keys.command]]\nkey = "prefix+g"\ntype = "shell"\ncommand = ${JSON.stringify(`echo by-key> "${made}"`)}\n`);
  const { input, shown, ended } = screen();
  await until(() => shown().includes("from-the-bar"));
  input.write("\x02g");
  await until(() => existsSync(made) && readFileSync(made, "utf8").trim() === "by-key");
  input.write("\x02q");
  assert.equal((await ended).code, 0);
  rmSync(config);
});

test("a paste reaches the pane after a narrow screen with the list open is made wider", async () => {
  await until(() => live.size === 0);
  const { input, output, ended } = screen(50);
  await until(() => live.size === 1);
  await sleep(150);
  input.write("\x1b[200~UNSEEN\x1b[201~");
  await sleep(100);
  assert.ok(!writes.some((each) => each.includes("UNSEEN")));
  output.columns = 100;
  output.emit("resize");
  await sleep(100);
  input.write("\x1b[200~PASTED\x1b[201~");
  await until(() => writes.some((each) => each.startsWith(`${PANE} `) && each.includes("PASTED")));
  input.write("\x02q");
  assert.equal((await ended).code, 0);
});

test("the key row belongs to the popup while one is open", async () => {
  await until(() => live.size === 0);
  const { input, shown, ended } = screen(64);
  await until(() => live.size === 1);
  await sleep(150);
  assert.ok(!shown().includes("Ctrl"));
  say("popup_opened", { popup: { popup_id: "popup-3", workspace_id: "w1", tab_id: "w1:t1", width: null, height: null, pane_id: POPUP, plugin: null, title: null } });
  await until(() => shown().includes("Ctrl"));
  for (let x = 1; x <= 64; x += 1) input.write(`\x1b[<0;${x};24M\x1b[<0;${x};24m`);
  await until(() => writes.includes(`${POPUP} \t`) && writes.includes(`${POPUP} \x1b[D`));
  await sleep(150);
  input.write("\x02");
  input.write("x");
  await sleep(150);
  input.write("\x02q");
  assert.equal((await ended).code, 0);
});

test("a key for duplicating to one side does it without asking where", async () => {
  await until(() => live.size === 0);
  const config = join(folder, "config.toml");
  writeFileSync(config, '[keys]\nclone_session_right = "prefix+u"\n');
  const pane = state.snapshot.panes[0]!;
  pane.kind = "agent";
  const { input, ended } = screen();
  await until(() => live.size === 1);
  await sleep(150);
  input.write("\x02u");
  await until(() => asked.some(({ method, params }) => method === "agent.ui.fork" && params.placement === "right" && params.pane_id === PANE));
  input.write("\x02q");
  assert.equal((await ended).code, 0);
  pane.kind = "terminal";
  rmSync(config);
});
