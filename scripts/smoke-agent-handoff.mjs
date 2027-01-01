import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { guardedShared } from "./test-env.mjs";
import { ownHome } from "./own-home.mjs";

for (const key of Object.keys(process.env)) if (/^(HANDLER?_|HERDR_|CLAUDE)/.test(key)) delete process.env[key];
const root = join(import.meta.dirname, "..", ".tmp", "dae11");
const config = join(root, "runh");
const home = join(root, "homeh");
rmSync(config, { recursive: true, force: true });
rmSync(home, { recursive: true, force: true });
const work = join(root, "runh", "work");
mkdirSync(work, { recursive: true });
const cwd = realpathSync(work);
const projects = join(home, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(projects, { recursive: true });
writeFileSync(join(home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
const { startMockAnthropic } = await import("./mock-anthropic.mjs");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
process.env.HANDLER_CONFIG_DIR = config;
ownHome(home);
const { apiSocketPath, requestOnce } = await guardedShared();
if (!apiSocketPath().startsWith(root)) throw new Error(`refusing socket ${apiSocketPath()}`);

let daemon;
async function startDaemon() {
  const log = openSync(join(root, "daemonh.log"), "a");
  daemon = spawn(process.execPath, [join(import.meta.dirname, "..", "packages/daemon/dist/main.js")], { env: process.env, stdio: ["ignore", log, log] });
  for (let i = 0; i < 100; i += 1) {
    try {
      await requestOnce("ping", {});
      return;
    } catch {
      await sleep(200);
    }
  }
  throw new Error("daemon did not start");
}
const daemonPid = () => {
  try {
    return Number(readFileSync(join(config, "daemon.pid"), "utf8"));
  } catch {
    return null;
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function stopDaemon() {
  const pid = daemonPid();
  await requestOnce("server.stop", {});
  while (alive(pid)) await sleep(100);
}

let failed = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}: ${JSON.stringify(actual)}${ok ? "" : ` expected ${JSON.stringify(expected)}`}`);
};
const call = (method, params) => requestOnce(method, params);
const seen = (marker) => mock.requests.filter((r) => r.main && r.tail.some((t) => t.includes(marker)));
const png = { media_type: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC" };
const AUTO = "[Handler 자동 메시지]";
const panes = {};
const history = (name) => call("agent.ui.history", { pane_id: panes[name] });
const until = async (label, test, ms = 45000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await test()) return;
  failed += 1;
  console.log(`FAIL ${label}: timed out`);
};
const texts = (h, test) => h.messages.map((m) => m.message).filter(test);
const marks = async (name) => texts(await history(name), (m) => m.tag === "handler_interrupted").map((m) => m.content);
const autos = async (name) => texts(await history(name), (m) => m.type === "user" && typeof m.message.content === "string" && m.message.content.startsWith(AUTO)).map((m) => m.message.content);
const status = async (name) => (await history(name)).state.status;
const open = async (name, mode = "acceptEdits") => {
  panes[name] = (await call("agent.ui.open", { placement: "tab", cwd, focus: false, model: "haiku", permission_mode: mode })).pane.pane_id;
  await until(`${name} ready`, async () => (await status(name)) === "idle");
};
const send = (name, text) => call("agent.ui.send", { pane_id: panes[name], text });
const allow = async (name) => {
  for (const card of (await history(name)).requests) await call("agent.ui.respond", { pane_id: panes[name], request_id: card.id, result: { behavior: "allow", updatedInput: card.input } });
};

const claudePid = async (name) => (await call("pane.process_info", { pane_id: panes[name] })).process_info.foreground_processes?.[0]?.pid;
const seqStart = async (name) => texts(await history(name), (m) => m.type === "user" && typeof m.message.content === "string").map((m) => m.message.content);
const requestIds = async (name) => (await history(name)).requests.map((r) => r.id);

async function round(tag, swap) {
  await Promise.all([send("도구", `LONG ${tag}a`), send("글쓰기", `SLOW ${tag}b`), send("승인", `ASK ${tag}c`), send("대기 줄", `LONG ${tag}d`)]);
  await until(`${tag} turn started`, async () => ["a", "b", "c", "d"].every((k) => seen(`${tag}${k}`).length > 0) && (await history("승인")).requests.length > 0);
  await allow("도구");
  await allow("대기 줄");
  await call("agent.ui.send", { pane_id: panes["대기 줄"], text: `줄선 말 ${tag}e`, images: [png] });
  await sleep(1000);
  const before = { cards: await requestIds("승인"), pid: daemonPid(), sent: await seqStart("도구") };
  await swap();
  await until(`${tag} new daemon`, async () => ![null, before.pid].includes(daemonPid()) && (await call("ping", {}).then(() => true, () => false)));
  await until(`${tag} reconnected`, async () => (await history("승인")).requests.length > 0);
  check(`${tag} the approval card stays with the same request`, await requestIds("승인"), before.cards);
  check(`${tag} the tool pane is still working`, await status("도구"), "working");
  check(`${tag} the sent text stays`, await seqStart("도구"), before.sent);
  await allow("승인");
  await until(`${tag} all ended`, async () => (await Promise.all(["도구", "글쓰기", "승인", "대기 줄"].map(status))).every((s) => s === "idle"), 60000);
  for (const name of ["도구", "글쓰기", "승인", "대기 줄"]) check(`${tag} ${name}: no interruption mark or automatic message`, [(await marks(name)).length, (await autos(name)).length], [0, 0]);
  check(`${tag} one request to write`, seen(`SLOW ${tag}b`).length, 1);
  check(`${tag} the written answer is in the transcript once`, texts(await history("글쓰기"), (m) => m.type === "assistant" && JSON.stringify(m.message.content).includes(`SLOW ${tag}b`)).length, 1);
  check(`${tag} the queued message goes once with its picture`, [seen(`줄선 말 ${tag}e`).length, seen(`줄선 말 ${tag}e`)[0]?.tail.some((t) => t.startsWith("[image"))], [1, true]);
  await send("도구", `다음 ${tag}f`);
  await until(`${tag} next message`, async () => seen(`다음 ${tag}f`).length > 0 && (await status("도구")) === "idle");
}

try {
  await startDaemon();
  await call("workspace.create", { cwd, focus: true });
  await Promise.all([open("도구"), open("글쓰기"), open("승인", "default"), open("대기 줄")]);
  await round("h1", () => call("server.live_handoff", {}));
  await round("h2", async () => {
    process.kill(daemonPid(), "SIGKILL");
    await sleep(500);
    await startDaemon();
  });
  const pids = await Promise.all(["도구", "글쓰기"].map(claudePid)).catch((err) => (console.log(`couldn't read the claude PID: ${err.message}`), []));
  await stopDaemon();
  await sleep(3000);
  check("stopping the daemon ends claude too", pids.filter((pid) => pid && alive(pid)), []);
} finally {
  await stopDaemon().catch(() => undefined);
  mock.close();
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
