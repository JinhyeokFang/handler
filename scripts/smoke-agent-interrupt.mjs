import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { guardedShared } from "./test-env.mjs";
import { ownHome } from "./own-home.mjs";

for (const key of Object.keys(process.env)) if (/^(HANDLER?_|HERDR_|CLAUDE)/.test(key)) delete process.env[key];
const root = join(import.meta.dirname, "..", ".tmp", "dae11");
const config = join(root, "runi");
const home = join(root, "homei");
rmSync(config, { recursive: true, force: true });
rmSync(home, { recursive: true, force: true });
const work = join(root, "runi", "work");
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
  const log = openSync(join(root, "daemoni.log"), "a");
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
async function stopDaemon() {
  const exited = new Promise((resolve) => daemon.once("exit", resolve));
  await requestOnce("server.stop", {});
  await exited;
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
const agent = (name) => call("agent.get", { target: panes[name] }).then((r) => r.agent, (e) => e.code ?? e.message);
const saved = () => JSON.stringify(JSON.parse(readFileSync(join(config, "session.json"), "utf8"))).match(/"handler_agent_run":\{[^}]*\}/g) ?? [];

try {
  await startDaemon();
  await call("workspace.create", { cwd, focus: true });
  await Promise.all([open("도구"), open("글쓰기"), open("백그라운드"), open("쉼"), open("끝냄"), open("빈 끝냄"), open("승인", "default"), open("대기 줄")]);
  await call("agent.rename", { target: panes["끝냄"], name: "h1" });
  await Promise.all(["쉼", "끝냄"].map((name) => send(name, `안녕 ${name}`)));
  await send("백그라운드", "BACK p3");
  await until("background ended", async () => {
    await allow("백그라운드");
    return seen("BACK p3").length > 0 && (await status("백그라운드")) === "idle" && texts(await history("백그라운드"), (m) => m.type === "result").length > 0;
  });
  await until("greeting ended", async () => (await status("쉼")) === "idle" && (await status("끝냄")) === "idle" && seen("안녕").length >= 2);

  check("C-497 name before the end", (await agent("끝냄")).name, "h1");
  await call("agent.ui.close", { pane_id: panes["끝냄"] });
  await call("agent.ui.close", { pane_id: panes["빈 끝냄"] });
  await until("ended", async () => (await status("끝냄")) === "exited");
  await sleep(300);
  check("C-497 agent get after the end", await agent("끝냄"), "agent_not_found");
  check("C-497 found by name", await call("agent.get", { target: "h1" }).then(() => "있음", (e) => e.code), "agent_not_found");
  check("C-497 agent list", (await call("agent.list", {})).agents.some((a) => a.pane_id === panes["끝냄"]), false);

  await Promise.all([send("도구", "LONG p1"), send("글쓰기", "ENDLESS p2"), send("승인", "ASK p6"), send("대기 줄", "ENDLESS p7")]);
  await until("turn started", async () => seen("LONG p1").length && seen("ENDLESS p2").length && seen("ENDLESS p7").length && (await history("승인")).requests.length > 0);
  await call("agent.ui.send", { pane_id: panes["대기 줄"], text: "줄선 말 p7b", images: [png] });
  await sleep(1200);
  await allow("도구");
  await sleep(800);
  const before = Object.fromEntries(await Promise.all(Object.keys(panes).map(async (name) => [name, await status(name)])));
  check("state before stopping", before, { 도구: "working", 글쓰기: "working", 백그라운드: "idle", 쉼: "idle", 끝냄: "exited", "빈 끝냄": "exited", 승인: "blocked", "대기 줄": "working" });
  await stopDaemon();
  console.log("saved:", saved().join(" "));
  const at = Date.now();
  await startDaemon();
  await until("continued", async () => {
    for (const name of ["도구", "글쓰기", "백그라운드", "승인", "대기 줄"]) if ((await autos(name)).length === 0 || (await status(name)) !== "idle") return false;
    return true;
  }, 60000);
  for (const name of ["도구", "글쓰기", "백그라운드", "승인", "대기 줄"]) {
    check(`${name}: when the daemon restarts and continues, only an automatic message and no interruption mark`, [(await marks(name)).length, (await autos(name)).length], [0, 1]);
    console.log("  ", (await autos(name))[0]);
  }
  check("the automatic message reaches the model", mock.requests.filter((r) => r.main && r.at > at && r.tail.some((t) => t.includes(AUTO))).length >= 5, true);
  check("idle: no mark", [(await marks("쉼")).length, (await autos("쉼")).length, await status("쉼")], [0, 0, "idle"]);
  check("ended: stays ended", [(await marks("끝냄")).length, await status("끝냄"), await agent("끝냄")], [0, "exited", "agent_not_found"]);
  await until("queued message", async () => seen("줄선 말 p7b").some((r) => r.at > at));
  check("queue: reaches the model with its picture after the restart", seen("줄선 말 p7b").find((r) => r.at > at)?.tail.some((t) => t.startsWith("[image")), true);
  await call("agent.ui.interrupt", { pane_id: panes["대기 줄"] });
  check("ended empty: stays ended", await status("빈 끝냄"), "exited");
  await send("빈 끝냄", "처음 p8");
  await until("ended empty opened", async () => seen("처음 p8").length > 0 && (await status("빈 끝냄")) === "idle");
  await send("끝냄", "다시 p5");
  await until("ended one opened again", async () => seen("다시 p5").length > 0 && (await status("끝냄")) === "idle");
  check("ended: sending text opens the same conversation", [seen("다시 p5")[0].raw.includes("안녕 끝냄"), (await agent("끝냄")).agent, (await agent("끝냄")).name ?? null], [true, "claude", null]);

  await send("쉼", "LONG p4");
  await until("idle tool", async () => seen("LONG p4").length > 0);
  await sleep(1200);
  await allow("쉼");
  await sleep(800);
  await send("쉼", "줄선 말 p4b");
  await sleep(800);
  await stopDaemon();
  writeFileSync(join(config, "config.toml"), "[session]\ncontinue_interrupted_on_restore = false\n");
  await startDaemon();
  await until("mark", async () => (await marks("쉼")).length > 0 && (await status("쉼")) === "idle");
  await sleep(1500);
  check("setting off: only the mark", [(await marks("쉼")).length, (await autos("쉼")).length, await status("쉼")], [1, 0, "idle"]);
  console.log("  ", (await marks("쉼"))[0]);
  check("text that wasn't sent stays in the mark", (await marks("쉼"))[0].includes("줄선 말 p4b"), true);
  check("a continued pane has no mark after another restart", (await marks("도구")).length, 0);
  const order = texts(await history("도구"), (m) => m.tag === "handler_interrupted" || (m.type === "user" && typeof m.message.content === "string" && (m.message.content.startsWith(AUTO) || m.message.content === "LONG p1"))).map((m) => (m.tag ? "표시" : m.message.content.slice(0, 7)));
  check("order in the transcript", order, ["LONG p1", AUTO.slice(0, 7)]);
  const read = await call("agent.read", { target: panes["쉼"], source: "recent" }).catch((e) => ({ error: e.message }));
  check("mark in agent read", JSON.stringify(read).includes("대기 중이던 글을 보내지 못했습니다"), true);
} finally {
  await stopDaemon().catch(() => daemon.kill());
  mock.close();
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
