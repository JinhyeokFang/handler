import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import headless from "@xterm/headless";
import unicode11 from "@xterm/addon-unicode11";
import Ajv from "ajv/dist/2020.js";
import { farMachine, SSHD } from "./far-machine.mjs";
import { environments } from "./own-home.mjs";
import { root, tmpRoot } from "./test-env.mjs";
import { tuiEnv } from "./tui-env.mjs";
import { FakeTerminal } from "./tui-screen.mjs";

const APP_LINE = `sh -c 'p=$(command -v herdr-core) || p=$HOME/.local/bin/herdr-core; [ -x "$p" ] || { echo "herdr-core is not installed here" >&2; exit 127; }; exec "$p" connect'`;
const [DATA, CREDIT, CLOSE, RESIZE, FOCUS, , AUTOMATIC_INPUT] = [0, 1, 2, 3, 4, 5, 6];
const WINDOW = process.argv.includes("--window");
const shots = process.argv.find((arg) => arg.startsWith("--shots="))?.slice("--shots=".length) ?? join(tmpRoot, "shots", "phone");
mkdirSync(shots, { recursive: true });
process.env.TUI_SHOTS = shots;

const api = JSON.parse(readFileSync(join(root, "packages", "tui", "src", "phone", "hc.openrpc.json"), "utf8"));
const ajv = new Ajv({ strict: false, validateFormats: false });
ajv.addSchema({ $id: "hc", components: api.components });
const inApi = (schema) => JSON.parse(JSON.stringify(schema).replaceAll('"#/components/', '"hc#/components/'));
const METHODS = new Map(api.methods.map((method) => [method.name, { params: ajv.compile(inApi({ type: "object", additionalProperties: false, properties: Object.fromEntries(method.params.map(({ name, schema }) => [name, schema])), required: method.params.filter(({ required }) => required).map(({ name }) => name) })), result: method.name === "rpc.discover" ? null : ajv.compile(inApi(method.result.schema)) }]));
const TERMINAL = ajv.compile({ $ref: "hc#/components/schemas/Terminal" });

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : ` — ${(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 900)}`}`);
};
const until = async (look, ready = Boolean, ms = 15_000) => {
  let got;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) {
    got = await look();
    if (ready(got)) return got;
  }
  return got;
};

function encode(channel, kind, payload = Buffer.alloc(0)) {
  const head = Buffer.alloc(9);
  head.writeUInt32LE(channel, 0);
  head.writeUInt8(kind, 4);
  head.writeUInt32LE(payload.length, 5);
  return Buffer.concat([head, payload]);
}

function number(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

function size(cols, rows) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt16LE(cols, 0);
  bytes.writeUInt16LE(rows, 2);
  return bytes;
}

class Phone {
  constructor(child) {
    this.child = child;
    this.held = Buffer.alloc(0);
    this.framed = false;
    this.nextId = 0;
    this.pending = new Map();
    this.channels = new Map();
    this.early = new Map();
    this.events = [];
    this.problems = [];
    this.stderr = "";
    this.gone = new Promise((resolve) => child.once("close", resolve));
    child.stderr.on("data", (chunk) => (this.stderr += chunk));
    child.stdout.on("data", (chunk) => this.read(chunk));
  }

  read(chunk) {
    this.held = Buffer.concat([this.held, chunk]);
    for (;;) {
      if (!this.framed) {
        const end = this.held.indexOf(10);
        if (end < 0) return;
        const line = this.held.subarray(0, end).toString();
        this.held = this.held.subarray(end + 1);
        this.take(JSON.parse(line));
        continue;
      }
      if (this.held.length < 9) return;
      const length = this.held.readUInt32LE(5);
      if (this.held.length < 9 + length) return;
      const [channel, kind, payload] = [this.held.readUInt32LE(0), this.held[4], Buffer.from(this.held.subarray(9, 9 + length))];
      this.held = this.held.subarray(9 + length);
      if (channel === 0) this.take(JSON.parse(payload.toString()));
      else if (this.channels.has(channel)) this.channels.get(channel)(kind, payload);
      else this.early.set(channel, [...(this.early.get(channel) ?? []), [kind, payload]]);
    }
  }

  take(message) {
    if (message.id === undefined) return void this.events.push(message);
    const waiter = this.pending.get(message.id);
    this.pending.delete(message.id);
    if (message.result?.framed) this.framed = true;
    waiter?.(message);
  }

  async raw(method, params = {}) {
    const id = this.nextId++;
    const body = Buffer.from(JSON.stringify({ id, jsonrpc: "2.0", method, params }));
    const answer = new Promise((resolve) => this.pending.set(id, resolve));
    this.child.stdin.write(this.framed ? encode(0, DATA, body) : Buffer.concat([body, Buffer.from("\n")]));
    return await Promise.race([answer, sleep(20_000).then(() => ({ error: { message: `${method} got no answer; ${this.stderr}`, data: { kind: "silent" } } })), this.gone.then(() => ({ error: { message: `closed; ${this.stderr}`, data: { kind: "closed" } } }))]);
  }

  async call(method, params = {}) {
    const known = METHODS.get(method);
    if (!known.params(params)) this.problems.push(`${method} params: ${ajv.errorsText(known.params.errors)}`);
    const { result, error } = await this.raw(method, params);
    if (error) throw Object.assign(new Error(`${method}: ${error.message}`), { kind: error.data.kind, code: error.code });
    if (known.result && !known.result(result)) this.problems.push(`${method} result: ${ajv.errorsText(known.result.errors)}`);
    return result;
  }

  send(channel, kind, payload) {
    this.child.stdin.write(encode(channel, kind, payload));
  }

  listen(channel, take) {
    this.channels.set(channel, take);
    for (const [kind, payload] of this.early.get(channel) ?? []) take(kind, payload);
    this.early.delete(channel);
  }

  async subscribe(params = {}) {
    const first = await this.call("events.subscribe", params);
    let text = "";
    const got = [];
    this.listen(first.channel, (kind, payload) => {
      if (kind !== DATA) return;
      text += payload.toString();
      const lines = text.split("\n");
      text = lines.pop();
      for (const line of lines) got.push(JSON.parse(line));
      this.send(first.channel, CREDIT, number(payload.length));
    });
    return { ...first, got, of: (type, terminal) => got.filter(({ params: each }) => each.type === type && (!terminal || each.terminal === terminal)).map(({ params: each }) => each.data) };
  }

  async attach(terminal, cols, rows, more = {}) {
    const reply = await this.call("terminal.attach", { terminal, cols, rows, history: 500, ...more });
    const term = new headless.Terminal({ cols, rows, allowProposedApi: true, scrollback: 2000 });
    term.loadAddon(new unicode11.Unicode11Addon());
    term.unicode.activeVersion = "11";
    const { channel } = reply;
    const screen = Object.assign(Object.create(FakeTerminal.prototype), {
      term,
      reply,
      exit: null,
      raw: "",
      closed: null,
      proc: { write: (data) => this.send(channel, DATA, Buffer.from(data)), resize: (width, height) => this.send(channel, RESIZE, size(width, height)) },
      focus: (on) => this.send(channel, FOCUS, Buffer.from([on ? 1 : 0])),
      leave: async () => {
        this.send(channel, CLOSE);
        await until(() => screen.closed !== null);
      },
    });
    term.onData((data) => this.send(channel, reply.automatic_input ? AUTOMATIC_INPUT : DATA, Buffer.from(data)));
    this.listen(channel, (kind, payload) => {
      if (kind === CLOSE) screen.closed = payload.length > 0 ? JSON.parse(payload.toString()) : {};
      if (kind !== DATA) return;
      screen.raw = (screen.raw + payload.toString()).slice(-200_000);
      term.write(payload, () => this.send(channel, CREDIT, number(payload.length)));
    });
    return screen;
  }

  async leave() {
    this.child.stdin.end();
    await Promise.race([this.gone, sleep(5_000)]);
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill("SIGKILL");
  }
}

const t = await tuiEnv("phone-app", { TEST_SSHD: process.env.TEST_SSHD });
const SYSTEM_PATH = `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`;
const handler = (args, env = {}) => {
  try {
    return { code: 0, text: execFileSync(t.bin, args, { env: { ...process.env, PATH: SYSTEM_PATH, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (error) {
    return { code: error.status, text: `${error.stdout}${error.stderr}` };
  }
};
const core = join(t.home, ".local", "bin", "herdr-core");
const phones = [];
let far = null;

async function dial() {
  const child = far ? spawn(far.client, ["phone-test", APP_LINE], { stdio: ["pipe", "pipe", "pipe"] }) : spawn("/bin/sh", ["-c", APP_LINE], { cwd: t.home, env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("HANDLE")).concat([["PATH", SYSTEM_PATH]])), stdio: ["pipe", "pipe", "pipe"] });
  const phone = new Phone(child);
  phones.push(phone);
  return phone;
}

const open = async () => {
  const phone = await dial();
  phone.hello = await phone.call("hello", { framed: true, generation: 1 });
  return phone;
};
const kindOf = async (run) => {
  try {
    await run();
    return "answered";
  } catch (error) {
    return error.kind;
  }
};

async function commands() {
  check("phone is off at first", handler(["phone", "status"]).text.trim() === "off" && !existsSync(core));
  const missing = await dial();
  const code = await missing.gone;
  check("the app is told that nothing is installed while it is off", code === 127 && missing.stderr.includes("not installed"), { code, stderr: missing.stderr });
  const fake = join(t.home, "other-bin");
  mkdirSync(fake, { recursive: true });
  writeFileSync(join(fake, "herdr-core"), "#!/bin/sh\necho real\n", { mode: 0o755 });
  const refused = handler(["phone", "on"], { PATH: `${fake}:${SYSTEM_PATH}` });
  check("herdr's own command is reported and not replaced", refused.code === 1 && refused.text.includes(join(fake, "herdr-core")) && !existsSync(core), refused);
  const on = handler(["phone", "on"]);
  check("on adds the command", on.code === 0 && existsSync(core), on);
  check("on works again", handler(["phone", "on"]).code === 0);
  const off = handler(["phone", "off"]);
  check("off removes the command and the folder it made", off.code === 0 && !existsSync(join(t.home, ".local")), off);
  mkdirSync(dirname(core), { recursive: true });
  writeFileSync(core, "#!/bin/sh\necho real\n", { mode: 0o755 });
  check("on and off leave another herdr-core in the same place", handler(["phone", "on"]).code === 1 && handler(["phone", "off"]).code === 1 && readFileSync(core, "utf8").includes("real"));
  rmSync(core);
  const ready = handler(["phone", "on"]);
  check("on again for the rest of the test", ready.code === 0, ready);
}

async function overSsh() {
  if (!SSHD) return console.log("· ssh is skipped: runs only with TEST_SSHD=1, so the app's command line ran in a plain shell");
  far = farMachine("phone-test", { env: { PATH: SYSTEM_PATH } });
  rmSync(join(far.home, ".local"), { recursive: true, force: true });
  symlinkSync(join(t.home, ".local"), join(far.home, ".local"));
}

await commands();
const cwd = t.work("project");
const made = await t.call("workspace.create", { cwd, label: "시험 팀", focus: true });
const team = made.workspace.workspace_id;
const shell = made.root_pane.pane_id;
await t.call("tab.rename", { tab_id: made.tab.tab_id, label: "터미널 탭" });
const second = await t.call("workspace.create", { cwd: t.work("other"), label: "둘째 팀", focus: false });
await t.call("tab.rename", { tab_id: second.tab.tab_id, label: "다른 탭" });
const talk = (await t.call("agent.ui.open", { placement: "tab", workspace_id: team, cwd, focus: false, tab_label: "대화 탭" })).pane;
await sleep(500);
await t.call("agent.ui.trust", { pane_id: talk.pane_id, accept: true }).catch(() => undefined);

let app = null;
let page = null;
const errors = [];
const windowShot = (name) => page.screenshot({ path: join(shots, name) });

async function openWindow() {
  app = await t.launch();
  page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 800));
  await page.locator(`.workspace-item[data-workspace-id="${team}"]`).first().waitFor();
}

const where = (terminals, text) => terminals.find(({ labels }) => labels.where === text);
const sizeOf = async (paneId) => (await t.call("client.state")).pane_sizes[paneId];
const windowShows = async (text) => (page ? (await page.locator("body").innerText()).includes(text) : true);

try {
  await overSsh();
  if (WINDOW) await openWindow();

  const phone = await open();
  check("hello answers in the app's own order", phone.hello.generation === 1 && phone.hello.framed === true && phone.hello.core.id.length > 10, phone.hello);
  const feed = await phone.subscribe({});
  const names = feed.terminals.map(({ labels }) => labels.where).sort();
  check("S1 the list has the names of the workspaces and tabs", JSON.stringify(names) === JSON.stringify(["둘째 팀 / 다른 탭", "시험 팀 / 대화 탭", "시험 팀 / 터미널 탭"]), names);
  const doc = await phone.call("doc.get", { name: "herdr-app" });
  const tree = doc.value.spaces.map(({ name, tabs }) => [name, tabs.map(({ name: tab }) => tab)]);
  check("S1 spaces hold the same workspaces and tabs", JSON.stringify(tree) === JSON.stringify([["시험 팀", ["터미널 탭", "대화 탭"]], ["둘째 팀", ["다른 탭"]]]), tree);
  const listed = await phone.call("terminal.list", { all: true });
  check("terminal.list gives the same terminals", listed.terminals.length === 3 && listed.terminals.every((each) => TERMINAL(each)));
  writeFileSync(join(shots, "S1-list.json"), `${JSON.stringify({ ssh: SSHD, line: APP_LINE, core: phone.hello.core.name, spaces: tree, where: names }, null, 2)}\n`);

  const list = Object.assign(Object.create(FakeTerminal.prototype), { term: new headless.Terminal({ cols: 45, rows: 14, allowProposedApi: true }) });
  list.term.loadAddon(new unicode11.Unicode11Addon());
  list.term.unicode.activeVersion = "11";
  list.term.write([...tree.flatMap(([space, tabs]) => [space, ...tabs.map((tab) => `  ${tab}`)]), "", ...feed.terminals.map(({ address, status, labels }) => `${address}  ${labels.where}  ${status?.state ?? "-"}`)].join("\r\n"));
  await t.shot(list, "S1-phone-list.png", SSHD ? "ssh 로 받은 목록" : "받은 목록");
  if (page) {
    await page.locator(`.workspace-item[data-workspace-id="${team}"]`).first().click();
    await page.locator(".tab-item", { hasText: "대화 탭" }).first().waitFor();
    await windowShot("S1-window.png");
    await page.locator(`.workspace-item[data-workspace-id="${second.workspace.workspace_id}"]`).first().click();
    await page.locator(".tab-item", { hasText: "다른 탭" }).first().waitFor();
    await sleep(500);
    await windowShot("S1-window-second.png");
  }
  const shellAt = where(feed.terminals, "시험 팀 / 터미널 탭").address;
  const talkAt = where(feed.terminals, "시험 팀 / 대화 탭").address;
  check("the inbox has the Claude pane and not the terminal pane", feed.terminals.filter(({ status }) => status).map(({ address }) => address).join() === talkAt);

  const unknown = [];
  for (const name of METHODS.keys()) {
    if (phone.hello.methods.includes(name)) continue;
    const { error } = await phone.raw(name, {});
    if (error?.code !== -32601 || error.data.kind !== "unknown_method") unknown.push(`${name}: ${JSON.stringify(error)}`);
  }
  check(`${phone.hello.methods.length} methods are answered and the other ${METHODS.size - phone.hello.methods.length} get the error of the API`, unknown.length === 0 && phone.hello.methods.every((name) => METHODS.has(name)), unknown);
  const closed = [];
  for (const name of ["client.prove", "client.attach", "agent.ui.respond", "pane.write", "server.stop", "plugin.pane.call", "constructor", "__proto__"]) closed.push((await phone.raw(name, {})).error?.data.kind);
  check("Handler's own methods can't be called from the phone", closed.every((kind) => kind === "unknown_method"), closed);
  check("bad input gets the error of the API", (await kindOf(() => phone.call("terminal.get", { terminal: "t9" }))) === "not_found" && (await kindOf(() => phone.call("terminal.get", { terminal: "mac/t9" }))) === "machine_unknown" && (await phone.raw("terminal.get", {})).error?.code === -32602 && (await phone.raw("hello", { generation: 9 })).error?.data.kind === "unsupported_generation");

  if (page) {
    await page.locator(`.workspace-item[data-workspace-id="${team}"]`).first().click();
    await page.locator(`.tab-item[data-tab-id="${made.tab.tab_id}"]`).click();
    await sleep(1200);
  }
  const before = await sizeOf(shell);
  const screen = await phone.attach(shellAt, 45, 30);
  await screen.wait(/\$/);
  await screen.type("echo 폰-$((40+2)); seq 1 60 | tail -3\r");
  await screen.wait(/폰-42[\s\S]*60/);
  check("S2 a command typed on the phone runs and its output comes back", true);
  check("S5 the pane has the phone's size while the phone shows it", JSON.stringify(await sizeOf(shell)) === JSON.stringify({ cols: 45, rows: 30 }), await sizeOf(shell));
  if (page) check("S2 the window shows the same text", await until(async () => (await t.call("pane.read", { pane_id: shell, source: "recent", lines: 40 })).read.text.includes("폰-42")));
  await screen.type("printf '%s' abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-END; echo\r");
  await screen.wait(/-END/);
  check("S5 a long line wraps inside 45 columns", (await screen.lines()).every((line) => line.length <= 45) && (await screen.text()).replaceAll("\n", "").includes("ABCDEFGHIJKLMNOPQRSTUVWXYZ-END"));
  await t.shot(screen, "S2-phone-terminal.png", "폰 45×30: 터미널 칸");
  if (page) await windowShot("S2-window-terminal.png");
  await screen.type("printf '\\033[c'; sleep 0.4; echo asked\r");
  await screen.wait(/2casked/);
  await sleep(300);
  check("only Handler answers the program's question about the terminal, not the phone too", (await screen.text()).split("\n").filter((line) => line.startsWith("^[[?")).join("").match(/\?/g)?.length === 1, await screen.text());
  await screen.key("\x15");
  screen.resize(60, 20);
  check("turning the phone changes the size", JSON.stringify(await until(() => sizeOf(shell), ({ cols }) => cols === 60)) === JSON.stringify({ cols: 60, rows: 20 }));
  await screen.leave();
  const after = await until(() => sizeOf(shell), ({ cols }) => cols === before.cols);
  check("S5 the size before comes back after the phone leaves", JSON.stringify(after) === JSON.stringify(before), { before, after });
  if (page) {
    await sleep(800);
    await windowShot("S5-window-after.png");
  }
  await phone.call("terminal.send", { terminal: shellAt, text: "seq 1 90" });
  await until(async () => (await phone.call("terminal.read", { terminal: shellAt })).text.includes("90"));
  const dropped = await open();
  const cut = await dropped.attach(shellAt, 45, 30);
  await cut.wait(/\n90/);
  check("scrollback comes with the first screen", cut.term.buffer.active.baseY > 0);
  await until(() => sizeOf(shell), ({ cols }) => cols === 45);
  dropped.child.kill("SIGKILL");
  check("S5 the size comes back when the line just drops", JSON.stringify(await until(() => sizeOf(shell), ({ cols }) => cols === before.cols)) === JSON.stringify(before));
  const watch = await phone.attach(shellAt, 45, 30, { observe: true });
  await watch.wait(/\n90/);
  watch.proc.write("echo no\r");
  await sleep(400);
  check("watching neither types nor resizes", JSON.stringify(await sizeOf(shell)) === JSON.stringify(before) && !(await watch.text()).includes("echo no"));
  await watch.leave();

  if (page) {
    await page.locator(`.tab-item[data-tab-id="${talk.tab_id}"]`).click();
    await sleep(800);
  }
  const chat = await phone.attach(talkAt, 45, 30);
  await chat.wait(/Claude|메시지|Opus|Sonnet/i);
  await chat.type("폰에서 보낸 말");
  await chat.key("\r");
  await chat.wait(/답: 폰에서 보낸 말/);
  check("S3 a message typed on the phone gets its answer there", true);
  if (page) check("S3 the window shows the message and the answer", await until(() => windowShows("답: 폰에서 보낸 말")));
  check("S5 the conversation fits in 45 columns", (await chat.lines()).every((line) => [...line].length <= 45));
  await t.shot(chat, "S3-phone-talk.png", "폰 45×30: Claude 칸");
  if (page) await windowShot("S3-window-talk.png");
  const states = () => feed.of("status", talkAt).map(({ status }) => status?.state);
  const turns = feed.of("turn", talkAt).length;
  await phone.call("terminal.send", { terminal: talkAt, text: "SLOW 천천히 답해" });
  await until(() => states().at(-1) === "working");
  const halted = await phone.call("terminal.interrupt", { terminal: talkAt });
  await until(() => feed.of("turn", talkAt).length > turns);
  check("the inbox hears working and then the end", states().includes("working") && ["done", "idle"].includes(states().at(-1)), states());
  check("interrupt stops Claude and the end of the turn is told", halted.outcome === "stopped" && feed.of("turn", talkAt).length > turns, { halted, turns: feed.of("turn", talkAt) });

  await chat.type("ASK 폰에서 허용");
  await chat.key("\r");
  await until(() => states().at(-1), (state) => state === "blocked");
  const blocked = feed.of("status", talkAt).at(-1).status;
  check("the inbox hears that Claude is waiting for an answer", blocked?.state === "blocked" && blocked.kind === "permission", blocked);
  await chat.wait(/1 허용/);
  if (page) await page.locator(".ag-dialog").first().waitFor();
  check("a message sent while Claude waits is refused as the API says", (await kindOf(() => phone.call("terminal.send", { terminal: talkAt, text: "지금은 안 된다" }))) === "blocked");
  await t.shot(chat, "S4-phone-ask.png", "폰 45×30: 승인 창");
  if (page) await windowShot("S4-window-ask.png");
  await sleep(1000);
  await chat.key("1", 300);
  await chat.wait((text) => !/1 허용/.test(text) && /✓ Bash/.test(text));
  await until(() => states().at(-1), (state) => state === "done" || state === "idle");
  check("S4 allowing on the phone closes the approval and the work goes on", ["done", "idle"].includes(states().at(-1)), states());
  if (page) {
    await page.locator(".ag-dialog").first().waitFor({ state: "detached" });
    check("S4 the window's approval closes too", true);
    await windowShot("S4-window-after.png");
  }
  check("a stopped answer is shown in the user's language", /멈췄습니다/.test(await chat.text()) && !/Request interrupted/.test(await chat.text()));
  await t.shot(chat, "S4-phone-after.png", "폰 45×30: 허용한 뒤");
  await chat.leave();

  const sent = await phone.call("terminal.send", { terminal: talkAt, text: "숫자 7 만 답해" });
  check("terminal.send reaches Claude without opening the pane", typeof sent.turn === "number" && (await until(async () => (await phone.call("terminal.read", { terminal: talkAt, lines: 200 })).text, (text) => /숫자 7 만 답해[\s\S]*7/.test(text))).includes("숫자 7 만 답해"));
  await until(() => phone.call("terminal.get", { terminal: talkAt }), ({ status }) => status.state !== "working");
  const unread = await phone.call("terminal.get", { terminal: talkAt });
  if (unread.status.state === "done") {
    await phone.call("terminal.label", { terminal: talkAt, labels: { "herdr.seen": String(unread.turn) } });
    check("an answer read on the phone is read in Handler too", (await until(() => phone.call("terminal.get", { terminal: talkAt }), ({ status }) => status.state === "idle")).status.state === "idle");
  }
  await phone.call("terminal.send", { terminal: shellAt, text: "echo sent-$((1+1))" });
  check("terminal.send types into a terminal", (await until(async () => (await phone.call("terminal.read", { terminal: shellAt })).text, (text) => text.includes("sent-2"))).includes("sent-2"));
  await phone.call("terminal.keys", { terminal: shellAt, keys: ["e", "c", "h", "o", "space", "k", "e", "y", "enter"] });
  check("terminal.keys presses the named keys", /echo key\s*\nkey/.test(await until(async () => (await phone.call("terminal.read", { terminal: shellAt })).text, (text) => /echo key\s*\nkey/.test(text))));
  check("waiting in a send is refused instead of ignored", (await phone.raw("terminal.send", { terminal: shellAt, text: "no", wait: true })).error?.data.kind === "invalid_params");
  await phone.call("terminal.send", { terminal: shellAt, text: "sleep 30" });
  const stopped = await phone.call("terminal.interrupt", { terminal: shellAt });
  check("interrupt presses ctrl+c in a terminal", stopped.key === "ctrl+c", stopped);

  const home = await phone.call("machine.exec", { line: 'printf %s "$HOME"' });
  check("browse finds the home folder", Buffer.from(home.stdout, "base64").toString().length > 1 && home.code === 0, home);
  const slow = await phone.call("machine.exec", { argv: ["sleep", "20"], timeout: 0.3 });
  check("a command that takes too long is ended", slow.timed_out === true && slow.ms < 5_000, slow);
  const put = await phone.call("terminal.put", { terminal: talkAt, name: "../사진.png", data: Buffer.from("picture").toString("base64") });
  check("a photo lands in Handler's own folder", put.path.startsWith(t.configDir) && readFileSync(put.path, "utf8") === "picture", put);

  const stale = doc.version;
  const now = await phone.call("doc.get", { name: "herdr-app" });
  const renamed = structuredClone(now.value);
  renamed.spaces[1].tabs[0].name = "폰이 고친 이름";
  await phone.call("doc.set", { name: "herdr-app", version: now.version, value: renamed });
  check("renaming a tab on the phone renames it in Handler", (await t.call("tab.get", { tab_id: second.tab.tab_id })).tab.label === "폰이 고친 이름");
  check("writing over a newer list is refused", (await kindOf(() => phone.call("doc.set", { name: "herdr-app", version: stale, value: doc.value }))) === "conflict");
  const started = await phone.call("terminal.run", { cwd, labels: { where: "시험 팀 / tab 3" }, line: "echo started-$((2+1))", size: { cols: 45, rows: 30 } });
  const placed = await phone.call("doc.get", { name: "herdr-app" });
  check("a terminal started on the phone is a new tab in its workspace", placed.value.spaces[0].tabs.length === 3 && (await until(async () => (await phone.call("terminal.read", { terminal: started.address })).text, (text) => /\nstarted-3/.test(text))).includes("started-3"), placed.value.spaces);
  const moved = structuredClone(placed.value);
  const tab = { id: "tb0123", name: "", root: { id: "tb0123", type: "row", children: [{ id: "p1", type: "block", content: { terminal: started.address } }] } };
  moved.spaces[0].tabs.pop();
  moved.spaces.push({ id: "sp0123", name: "폰이 만든 팀", folder: cwd, tabs: [tab] });
  await phone.call("doc.set", { name: "herdr-app", version: placed.version, value: moved });
  const spaces = (await phone.call("doc.get", { name: "herdr-app" })).value.spaces;
  check("a space made on the phone becomes a workspace", spaces.length === 3 && spaces[2].id === "sp0123" && spaces[2].name === "폰이 만든 팀" && (await t.call("workspace.list")).workspaces.some(({ label }) => label === "폰이 만든 팀"), spaces);
  const ran = spaces[2].tabs[0].root.children[0].content.terminal;
  check("moving a terminal keeps the address the app was given", ran === started.address, { ran, started: started.address });
  check("a running terminal can't be removed", (await kindOf(() => phone.call("terminal.rm", { terminal: ran }))) === "live");
  const killed = await phone.call("terminal.kill", { terminal: ran });
  const removed = await phone.call("terminal.rm", { terminal: ran });
  check("Close in the public app works: kill, then rm", killed.state === "finished" && removed.removed === ran, { killed, removed });
  check("removing one that never was gives not_found", (await kindOf(() => phone.call("terminal.rm", { terminal: "t9" }))) === "not_found");
  check("closing it on the phone closes it in Handler", (await until(() => feed.of("removed", ran).length, (count) => count === 1)) === 1 && !(await t.call("workspace.list")).workspaces.some(({ label }) => label === "폰이 만든 팀"));
  const spaceId = "sp00000000000000000000000000000001";
  const tabId = "tb00000000000000000000000000000001";
  const here = await phone.call("terminal.run", { cwd, labels: { "herdr.space": spaceId, "herdr.tab": tabId }, no_parent: true });
  const edit = async (given, change) => {
    const { value, version } = await given.call("doc.get", { name: "herdr-app" });
    change(value);
    return (await given.call("doc.set", { name: "herdr-app", version, value })).version;
  };
  const tabOf = (id, name, address) => ({ id, name, root: { id, type: "row", children: [{ id: `p${id}`, type: "block", content: { terminal: address } }] } });
  await edit(phone, ({ spaces }) => spaces.push({ id: spaceId, name: "", folder: cwd, tabs: [tabOf(tabId, "첫 탭", here.address)] }));
  const opened = await phone.attach(here.address, 45, 30);
  await opened.wait(/\$/);
  await opened.type("echo here-$((5+5))\r");
  await opened.wait(/here-10/);
  const madeSpace = (await phone.call("doc.get", { name: "herdr-app" })).value.spaces.find(({ id }) => id === spaceId);
  const labels = (await phone.call("terminal.get", { terminal: here.address })).labels;
  check("New space here in the public app opens the terminal it was given", madeSpace?.tabs.length === 1 && madeSpace.tabs[0].id === tabId && labels["herdr.space"] === spaceId && labels["herdr.tab"] === tabId, { madeSpace, labels });
  check("the first tab keeps the name given on the phone", madeSpace?.tabs[0].name === "첫 탭", madeSpace);
  const nextTab = "tb00000000000000000000000000000002";
  const tabRun = await phone.call("terminal.run", { cwd, labels: { "herdr.space": spaceId, "herdr.tab": nextTab }, no_parent: true });
  await edit(phone, ({ spaces }) => spaces.find(({ id }) => id === spaceId).tabs.push(tabOf(nextTab, "둘째 탭", tabRun.address)));
  const two = (await phone.call("doc.get", { name: "herdr-app" })).value.spaces.find(({ id }) => id === spaceId);
  check("a new tab keeps its name and shows once", JSON.stringify(two.tabs.map(({ id, name }) => [id, name])) === JSON.stringify([[tabId, "첫 탭"], [nextTab, "둘째 탭"]]), two);
  await edit(phone, ({ spaces }) => (spaces.find(({ id }) => id === spaceId).tabs[1].name = ""));
  check("an empty name on the phone takes the name off", (await phone.call("doc.get", { name: "herdr-app" })).value.spaces.find(({ id }) => id === spaceId).tabs[1].name !== "둘째 탭");

  const beside = await open();
  const [mineDoc, theirDoc] = [await phone.call("doc.get", { name: "herdr-app" }), await beside.call("doc.get", { name: "herdr-app" })];
  check("two connections read the same version and the same ids", mineDoc.version === theirDoc.version && JSON.stringify(mineDoc.value) === JSON.stringify(theirDoc.value), { mine: mineDoc.version, their: theirDoc.version });
  await phone.call("terminal.label", { terminal: here.address, labels: { "herdr.pinned": "1" } });
  const photo = await phone.call("terminal.put", { terminal: here.address, name: "a.png", data: Buffer.from("kept").toString("base64") });
  const carriedOver = structuredClone(mineDoc.value);
  const leaving = carriedOver.spaces.find(({ id }) => id === spaceId);
  carriedOver.spaces[0].tabs.push(leaving.tabs.shift());
  await beside.call("doc.set", { name: "herdr-app", version: mineDoc.version, value: carriedOver });
  await until(async () => (await phone.call("terminal.get", { terminal: here.address })).labels["herdr.space"] !== spaceId);
  await sleep(300);
  await opened.type("echo moved-$((6+6))\r");
  await opened.wait(/moved-12/);
  const after2 = await phone.call("terminal.get", { terminal: here.address });
  check("a pane moved while the phone shows it stays open, with its pin and its photo", opened.closed === null && after2.labels["herdr.pinned"] === "1" && after2.labels["herdr.space"] !== spaceId && readFileSync(photo.path, "utf8") === "kept", after2.labels);
  await opened.leave();
  await beside.leave();

  const paneOf = async (address) => (await t.call("session.snapshot")).snapshot.panes.find(({ pane_id: id }) => id === JSON.parse(readFileSync(join(t.configDir, "phone", "book.json"), "utf8")).terminals[address].pane);
  const sharedPane = (await paneOf(here.address)).pane_id;
  const firstView = await phone.attach(here.address, 45, 30);
  await until(() => sizeOf(sharedPane), ({ cols }) => cols === 45);
  const secondView = await phone.attach(here.address, 50, 28);
  await until(() => sizeOf(sharedPane), ({ cols }) => cols === 50);
  await firstView.leave();
  await sleep(300);
  check("closing one of two views keeps the size of the other", JSON.stringify(await sizeOf(sharedPane)) === JSON.stringify({ cols: 50, rows: 28 }), await sizeOf(sharedPane));
  await secondView.leave();
  for (const address of [here.address, tabRun.address]) await phone.call("terminal.kill", { terminal: address });

  const addSpace = async (id, name, address) => {
    const { value, version } = await phone.call("doc.get", { name: "herdr-app" });
    const spaces = value.spaces.map((space) => ({ ...space, tabs: space.tabs.filter((each) => !JSON.stringify(each).includes(`"${address}"`)) })).filter(({ tabs }) => tabs.length > 0);
    spaces.push({ id, name, folder: cwd, tabs: [{ id: `tb${id}`, name: "", root: { id: `tb${id}`, type: "row", children: [{ id: "p", type: "block", content: { terminal: address } }] } }] });
    await phone.call("doc.set", { name: "herdr-app", version, value: { ...value, spaces } });
    return (await phone.call("doc.get", { name: "herdr-app" })).value.spaces.find((space) => space.id === id);
  };
  const bare = await phone.call("terminal.run", { cwd, labels: { where: "시험 팀 / tab 3", mine: "1" } });
  check("labels given at the start are kept", bare.labels.mine === "1", bare.labels);
  const nameless = await addSpace("spnoname", "", bare.address);
  check("a space made without a name gets the name Handler gives on its own", nameless?.name === basename(root), nameless);
  const now2 = await phone.call("doc.get", { name: "herdr-app" });
  const swapped = structuredClone(now2.value);
  const from = swapped.spaces.findIndex(({ tabs }) => tabs.some(({ name }) => name === "폰이 고친 이름"));
  const carried = swapped.spaces[from].tabs.find(({ name }) => name === "폰이 고친 이름");
  swapped.spaces[from].tabs = swapped.spaces[from].tabs.filter((each) => each !== carried);
  swapped.spaces.find(({ id }) => id === "spnoname").tabs.unshift(carried);
  swapped.spaces = swapped.spaces.filter(({ tabs }) => tabs.length > 0);
  await phone.call("doc.set", { name: "herdr-app", version: now2.version, value: swapped });
  const landed = (await phone.call("doc.get", { name: "herdr-app" })).value.spaces;
  check("a tab moved to another space on the phone moves in Handler, in that order", landed.length === 2 && landed.find(({ id }) => id === "spnoname").tabs.map(({ name }) => name)[0] === "폰이 고친 이름" && landed.find(({ id }) => id === "spnoname").tabs.length === 2, landed);
  const pinned = await phone.call("terminal.label", { terminal: talkAt, labels: { "herdr.pinned": "1" } });
  const other = await open();
  const shared = await other.call("terminal.get", { terminal: talkAt });
  const cleared = await other.call("terminal.label", { terminal: talkAt, labels: { "herdr.pinned": "" } });
  check("a label stays over connections, and a removed one is gone at once", pinned.labels["herdr.pinned"] === "1" && shared.labels["herdr.pinned"] === "1" && !("herdr.pinned" in cleared.labels), { pinned: pinned.labels, shared: shared.labels, cleared: cleared.labels });
  check("another phone hears about the label", !("herdr.pinned" in (await until(() => phone.call("terminal.get", { terminal: talkAt }), ({ labels }) => !("herdr.pinned" in labels))).labels));
  await other.leave();
  check("another document is kept as it was written", (await phone.call("doc.set", { name: "mine", version: 0, value: { a: 1 } })).version === 1 && (await phone.call("doc.get", { name: "mine" })).value.a === 1);

  const turned = (await phone.call("terminal.run", { cwd, labels: { where: "시험 팀 / tab 4" }, size: { cols: 45, rows: 30 } })).address;
  const both = await phone.attach(turned, 45, 30);
  await both.wait(/\$/);
  await phone.call("terminal.send", { terminal: turned, text: "claude" });
  await both.wait(/할 일을 입력해/);
  check("a terminal that becomes a conversation goes on in the same view", both.closed === null && !/^\$/.test(await both.text()));
  await phone.call("terminal.kill", { terminal: turned });
  check("the view ends when its pane closes", (await until(() => both.closed))?.reason === "exited", both.closed);

  const floodAt = where((await phone.call("terminal.list", {})).terminals, `${basename(root)} / 폰이 고친 이름`).address;
  const flood = await phone.attach(floodAt, 45, 30);
  await flood.wait(/\$/);
  await flood.type("seq 1 200000; echo flood-end\r");
  await flood.wait(/\nflood-end/, 40_000);
  check("a flood of output ends on the right screen", (await flood.text()).includes("200000"));
  await flood.leave();

  const plain = await dial();
  const plainHello = await plain.call("hello", {});
  const ids = (await plain.call("terminal.list", {})).terminals.map(({ address }) => address);
  check("plain mode answers one line at a time", plainHello.framed === false && ids.includes(shellAt) && (await kindOf(() => plain.call("terminal.attach", { terminal: shellAt, cols: 45, rows: 30 }))) === "needs_framed");
  check("addresses and the computer's id stay the same over connections", plainHello.core.id === phone.hello.core.id);
  const own = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).split("\n").filter((line) => /main\.js['"]? phone connect/.test(line)).map((line) => Number(line.trim().split(" ")[0]));
  const ports = own.map((pid) => {
    try {
      return execFileSync("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch (error) {
      return error.stdout ?? "";
    }
  });
  check("the phone's process opens no network port", own.length > 0 && ports.every((text) => text.trim() === ""), ports);
  const all = phones.flatMap(({ problems }) => problems);
  check("every request and answer fits the API's own schema", all.length === 0, all);
  check("the phone's process reported no errors", phones.every(({ stderr }, index) => index === 0 || stderr === ""), phones.map(({ stderr }) => stderr).join(""));
  if (page) check("no errors in the window", errors.length === 0, errors);
} catch (error) {
  failed += 1;
  console.log(`✗ the test stopped — ${error.stack}\n${phones.at(-1)?.stderr}`);
  if (page) await windowShot("stopped.png").catch(() => undefined);
} finally {
  for (const phone of phones) await phone.leave();
  const off = handler(["phone", "off"]);
  check("off at the end", off.code === 0 && !existsSync(core), off);
  if (far) await far.stop();
  const stayed = environments().filter(([, line]) => line.includes(t.configDir) && / phone connect /.test(line));
  check("no phone connection is left", stayed.length === 0, stayed.map(([, line]) => line.slice(0, 200)));
  await t.done();
  console.log(`· ${Math.round(performance.now() / 1000)} seconds`);
}
process.exit(failed > 0 ? 1 : 0);
