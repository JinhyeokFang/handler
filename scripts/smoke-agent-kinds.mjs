import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import net from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { DAEMON_STRIPPED_ENV_KEYS } from "@handler/shared";
import { root, testEnv } from "./test-env.mjs";
import { ownHome } from "./own-home.mjs";

const { home, configDir } = await testEnv("smoke-agent-kinds");
const sock = join(configDir, "handler.sock");
const bin = join(home, "fake-bin");
const work = join(home, "work");
for (const dir of [bin, work, configDir]) mkdirSync(dir, { recursive: true });
const folder = realpathSync(work);
const note = join(folder, "note.txt");
const fakes = join(root, "packages/daemon/dist/agent/providers/fake");

function install(name, fake, options = "") {
  const run = fake ? `exec env ${options} '${process.execPath}' '${join(fakes, `${fake}.js`)}' "$@"` : `echo "${name} screen"; exec cat`;
  writeFileSync(join(bin, name), `#!/bin/sh\nenv > '${join(home, `${name}.env`)}'\necho >> '${join(home, `${name}.runs`)}'\n${run}\n`, { mode: 0o755 });
}
install("codex", "codex");
install("gemini", "acp");
install("mastracode", "acp", "FAKE_ACP=no-load");
install("pi", "pi");
install("amp", null);
install("droid", "acp", "FAKE_ACP=login,terminal-login");

let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail && !ok ? ` — ${detail}` : ""}`);
}

const env = ownHome(home, { HANDLER_CONFIG_DIR: configDir, HANDLER_SOCKET_PATH: sock, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`, SHELL: existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/bash", TERM: "xterm-256color", USER: process.env.USER, TMPDIR: process.env.TMPDIR });
for (const key of DAEMON_STRIPPED_ENV_KEYS) delete env[key];
writeFileSync(join(home, ".zshrc"), `PATH='${env.PATH}'\nPROMPT='ready> '\n`);
writeFileSync(join(home, ".bashrc"), `PATH='${env.PATH}'\nPS1='ready> '\n`);
let daemon;

async function call(method, params = {}) {
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection(sock, () => socket.write(`${JSON.stringify({ id: "smoke", method, params })}\n`));
    let text = "";
    socket.on("data", (data) => {
      text += data;
      if (!text.includes("\n")) return;
      socket.end();
      resolve(JSON.parse(text.slice(0, text.indexOf("\n"))));
    });
    socket.on("error", reject);
  });
}

async function ask(method, params) {
  const { result, error } = await call(method, params);
  if (error) throw new Error(`${method}: ${error.code} ${error.message}`);
  return result;
}

async function until(what, look, ms = 15000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`didn't happen: ${what}`);
    await sleep(50);
  }
}

async function startDaemon() {
  daemon = spawn(process.execPath, [join(root, "packages/daemon/dist/main.js")], { env, stdio: "ignore" });
  await until("daemon", async () => existsSync(sock) && (await call("ping").catch(() => null)));
}

async function stopDaemon() {
  const gone = new Promise((resolve) => daemon.once("exit", resolve));
  daemon.kill("SIGTERM");
  await gone;
}

const history = (pane_id) => ask("agent.ui.history", { pane_id });
const answers = ({ messages }) => messages.filter(({ message }) => message.type === "assistant").flatMap(({ message }) => message.message.content.filter((block) => block.type === "text").map((block) => block.text)).join("\n");
const paneOf = async (pane_id) => (await ask("pane.get", { pane_id })).pane;
const idle = (pane_id) => until("idle state", async () => (await history(pane_id)).state.status === "idle");
const card = (pane_id) => until("approval card", async () => (await history(pane_id)).requests[0]);
const lines = ({ messages }) => messages.flatMap(({ message }) => message.tool_use_result?.structuredPatch ?? []).flatMap((hunk) => hunk.lines);

async function say(pane_id, text) {
  const before = (await history(pane_id)).messages.length;
  await ask("agent.ui.send", { pane_id, text });
  await until("sent", async () => (await history(pane_id)).messages.length > before);
}

async function open(agent, extra = {}) {
  const { pane } = await ask("agent.ui.open", { agent, placement: "tab", cwd: folder, focus: true, ...extra });
  return pane.pane_id;
}

try {
  await startDaemon();
  await ask("workspace.create", { cwd: folder, focus: true });

  const { providers } = await ask("agent.ui.providers", {});
  const view = Object.fromEntries(providers.map((item) => [item.agent, item.view]));
  check("what is installed decides between a conversation, a terminal, and a guide", view.codex === "chat" && view.pi === "chat" && view.amp === "terminal" && view.kimi === "missing", JSON.stringify(view));
  check("all 24 kinds can be chosen", providers.length === 24 && providers.every((item) => item.install.startsWith("https://")));

  const panes = {};
  for (const agent of ["codex", "gemini", "pi", "mastracode"]) {
    const pane = (panes[agent] = await open(agent));
    await idle(pane);
    await say(pane, "hello there");
    await idle(pane);
    const now = await history(pane);
    check(`${agent}: answers in a conversation pane`, /hello there/.test(answers(now)) && now.state.agent === agent, answers(now));
    const info = await paneOf(pane);
    check(`${agent}: the pane shows the agent and a title`, info.agent === agent && info.kind === "agent" && /hello there/.test(info.terminal_title), JSON.stringify(info));
    const given = readFileSync(join(home, `${agent}.env`), "utf8");
    check(`${agent}: its environment has no herdr values and has the pane ID`, !/^HERDR_/m.test(given) && given.includes(`HANDLER_PANE_ID=${pane}`) && !/^PATH=.*shell\/(bin|herdr)/m.test(given));
  }

  const statuses = [];
  const events = net.createConnection(sock, () => events.write(`${JSON.stringify({ id: "sub", method: "events.subscribe", params: { subscriptions: [{ type: "pane.agent_status_changed", pane_id: panes.codex }] } })}\n`));
  events.on("data", (data) => {
    for (const [, status] of String(data).matchAll(/"agent_status":"(\w+)"/g)) if (statuses.at(-1) !== status) statuses.push(status);
  });
  await sleep(200);
  await ask("tab.focus", { tab_id: (await paneOf(panes.pi)).tab_id });
  writeFileSync(note, "first\nsecond\n");
  await say(panes.codex, "edit it");
  const change = await card(panes.codex);
  check("codex: asks before editing a file", change.input.changes[0].path === note && readFileSync(note, "utf8").includes("second") && change.choices.length === 4);
  await ask("agent.ui.respond", { pane_id: panes.codex, request_id: change.id, result: { behavior: "deny", choice: "decline" } });
  await idle(panes.codex);
  check("codex: refusing leaves the file unchanged", readFileSync(note, "utf8").includes("second"));
  await say(panes.codex, "edit it");
  await ask("agent.ui.respond", { pane_id: panes.codex, request_id: (await card(panes.codex)).id, result: { behavior: "allow", choice: "accept" } });
  await idle(panes.codex);
  check("codex: allowing edits the file and shows the lines", readFileSync(note, "utf8") === "first\nchanged\n" && lines(await history(panes.codex)).includes("+changed"));
  await sleep(200);
  check("codex: working, waiting for approval, and finished are reported in order", ["working", "blocked", "done"].every((status) => statuses.includes(status)) && statuses.at(-1) === "done", statuses.join(" "));
  events.destroy();

  const prompted = await ask("agent.prompt", { target: panes.gemini, text: "from the socket", wait: { until: ["idle", "done"], timeout_ms: 10000 } });
  check("agent.prompt works on a conversation pane", ["idle", "done"].includes(prompted.agent.agent_status) && /from the socket/.test(answers(await history(panes.gemini))));
  const read = await ask("pane.read", { pane_id: panes.gemini, source: "recent" });
  check("pane.read reads the conversation", /from the socket/.test(read.read.text));
  const refused = await call("agent.ui.rewind", { pane_id: panes.codex, user_message_uuid: "x" });
  check("features it lacks are answered as unsupported", refused.error?.code === "unsupported", JSON.stringify(refused));
  const forked = await ask("agent.ui.fork", { pane_id: panes.codex, placement: "tab" });
  await idle(forked.pane.pane_id);
  check("codex: the conversation is duplicated", /hello there/.test(answers(await history(forked.pane.pane_id))) && forked.session_id !== forked.source_session_id);
  await ask("pane.close", { pane_id: forked.pane.pane_id });

  await ask("tab.close", { tab_id: (await paneOf(panes.codex)).tab_id });
  const { pane: back } = await ask("tab.reopen", {});
  const again = back.pane_id;
  await idle(again);
  check("codex: reopening a closed tab shows the earlier conversation", /hello there/.test(answers(await history(again))) && (await paneOf(again)).agent === "codex");
  await say(again, "still here");
  await idle(again);
  check("codex: it continues answering", /still here/.test(answers(await history(again))));

  const missing = await call("agent.ui.open", { agent: "kimi", placement: "tab" });
  check("an agent that isn't installed gives the address of its guide", missing.error?.code === "agent_not_installed" && /moonshotai/.test(missing.error.message), JSON.stringify(missing));
  const signedOut = await open("droid");
  await until("sign-in guide", async () => (await history(signedOut)).state.status === "exited");
  for (let i = 0; i < 3; i += 1) await call("agent.ui.commands", { pane_id: signedOut });
  await sleep(300);
  const { state } = await history(signedOut);
  check("when signed out it says what to do and doesn't start again and again", /--login/.test(state.error) && readFileSync(join(home, "droid.runs"), "utf8").length === 1, state.error);

  const terminal = await open("amp");
  await until("terminal pane", async () => /amp screen/.test((await ask("pane.read", { pane_id: terminal, source: "visible" })).read.text));
  check("without the connecting program it opens as a terminal pane", (await paneOf(terminal)).kind === "terminal");

  const cli = (...args) => promisify(execFile)(process.execPath, [join(root, "packages/cli/dist/main.js"), ...args], { env });
  const shell = async () => {
    const { root_pane } = await ask("tab.create", { cwd: folder, focus: true });
    await until("shell", async () => (await ask("pane.read", { pane_id: root_pane.pane_id, source: "visible" })).read.text.includes("ready>"));
    await sleep(500);
    return root_pane.pane_id;
  };
  const chat = await shell();
  const started = JSON.parse((await cli("agent", "start", "helper", "--kind", "codex", "--pane", chat, "--view", "chat")).stdout);
  check("agent start --view chat opens a conversation pane", (await paneOf(chat)).kind === "agent" && started.result.agent.name === "helper", JSON.stringify(started));
  const plain = await shell();
  install("codex", null);
  await cli("agent", "start", "plain", "--kind", "codex", "--pane", plain, "--timeout", "6000").catch((err) => err);
  check("agent start opens a terminal pane like herdr", (await paneOf(plain)).kind === "terminal" && /codex screen/.test((await ask("pane.read", { pane_id: plain, source: "visible" })).read.text));
  install("codex", "codex");

  await say(again, "slow one");
  await ask("agent.ui.send", { pane_id: again, text: "keep this", priority: "later" });
  await sleep(1500);
  await stopDaemon();
  await startDaemon();
  await idle(again);
  const restored = await history(again);
  check("the earlier conversation shows after the daemon restarts", /still here/.test(answers(restored)));
  check("an interrupted answer is reported and unsent text goes back to the input box", restored.messages.some(({ message }) => message.subtype === "informational") && (await ask("pane.read", { pane_id: again, source: "visible" })).read.text.includes("keep this"));
  await idle(panes.mastracode);
  const fresh = await history(panes.mastracode);
  check("an agent that can't resume opens a new conversation", fresh.state.status === "idle" && fresh.state.agent === "mastracode" && answers(fresh) === "", JSON.stringify([fresh.state, answers(fresh)]));
} catch (err) {
  check(err.message, false, err.stack);
} finally {
  if (daemon?.exitCode === null) await stopDaemon();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
