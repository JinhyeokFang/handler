import { spawn } from "node:child_process";
import { mkdirSync, openSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { guardedShared } from "./test-env.mjs";
import { ownHome } from "./own-home.mjs";

for (const key of Object.keys(process.env)) if (/^(HANDLER?_|HERDR_|CLAUDE)/.test(key)) delete process.env[key];
const root = join(import.meta.dirname, "..", ".tmp", "dae11");
const config = join(root, "runq");
const home = join(root, "homeq");
rmSync(config, { recursive: true, force: true });
rmSync(home, { recursive: true, force: true });
const work = join(root, "runq", "work");
mkdirSync(work, { recursive: true });
const cwd = realpathSync(work);
const projects = join(home, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(projects, { recursive: true });
writeFileSync(join(cwd, "note.md"), "첨부 메모 본문\n");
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
  const log = openSync(join(root, "daemonq.log"), "a");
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
const png = { media_type: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC" };
const call = (method, params) => requestOnce(method, params);
const mainRequests = () => mock.requests.filter((r) => r.main);

async function scenario(name, act) {
  const pane = (await call("agent.ui.open", { placement: "tab", cwd, focus: false, model: "haiku", permission_mode: "acceptEdits" })).pane.pane_id;
  const history = async () => call("agent.ui.history", { pane_id: pane });
  const until = async (label, test, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await test(await history())) return;
    failed += 1;
    console.log(`FAIL ${name}: ${label} timed out`);
  };
  const said = (h) => h.messages.map((m) => m.message).filter((m) => m.type === "user" && !m.isSynthetic).map((m) => (typeof m.message.content === "string" ? m.message.content : m.message.content.map((b) => (b.type === "text" ? b.text : `[${b.type}]`)).join("+")));
  const send = (text, extra = {}) => call("agent.ui.send", { pane_id: pane, text, ...extra });
  await until("ready", (h) => h.state.status === "idle");
  await act({ pane, history, until, said, send, name });
}
const seen = (marker) => mainRequests().filter((r) => r.tail.some((t) => t.includes(marker)));

try {
  await startDaemon();
  await call("workspace.create", { cwd, focus: true });
  await Promise.all([
    scenario("도구 도중 보통 보내기", async ({ history, until, said, send, name, pane }) => {
      await send("TOOL a1");
      await until("permission card or tool", (h) => h.requests.length > 0 || said(h).length > 0);
      const card = (await history()).requests[0];
      if (card) await call("agent.ui.respond", { pane_id: pane, request_id: card.id, result: { behavior: "allow", updatedInput: card.input } });
      await until("tool running", async () => seen("TOOL a1").length > 0);
      await sleep(1000);
      const card2 = (await history()).requests[0];
      if (card2) await call("agent.ui.respond", { pane_id: pane, request_id: card2.id, result: { behavior: "allow", updatedInput: card2.input } });
      await sleep(500);
      await send("그림 a2", { images: [png] });
      const queued = (await history()).state.queued;
      check(`${name}: queue`, queued.map((q) => [q.text, q.images]), [["그림 a2", 1]]);
      await until("end", (h) => h.state.status === "idle");
      const request = seen("그림 a2")[0];
      check(`${name}: goes with the tool result`, [request?.tail.some((t) => t.startsWith("[tool_result")), request?.tail.some((t) => t.startsWith("[image image/png"))], [true, true]);
      check(`${name}: queue emptied`, (await history()).state.queued, []);
      check(`${name}: transcript`, said(await history()).filter((t) => !t.includes("tool_result")), ["TOOL a1", "[image]+그림 a2"]);
    }),
    scenario("글 쓰는 도중 now", async ({ history, until, said, send, name }) => {
      await send("SLOW b1");
      await until("start", async () => seen("SLOW b1").length > 0);
      await sleep(1500);
      const at = Date.now();
      await send("지금 b2 @" + join(cwd, "note.md"), { priority: "now", images: [png] });
      await until("end", async (h) => h.state.status === "idle" && seen("지금 b2").length > 0);
      const request = seen("지금 b2")[0];
      check(`${name}: cut right away`, [seen("SLOW b1")[0].aborted, request.at - at < 1500], [true, true]);
      check(`${name}: the picture goes along`, request.tail.some((t) => t.startsWith("[image")), true);
      check(`${name}: the attached file is read`, mock.requests.some((r) => r.raw.includes("첨부 메모 본문")), true);
      check(`${name}: transcript`, said(await history()).filter((t) => t.includes("b1") || t.includes("b2")).length, 2);
    }),
    scenario("멈춘 뒤 대기 줄 보내기", async ({ history, until, send, name, pane }) => {
      await send("SLOW c1");
      await until("start", async () => seen("SLOW c1").length > 0);
      await sleep(800);
      await send("대기 c2");
      await call("agent.ui.interrupt", { pane_id: pane });
      await until("end", async (h) => h.state.status === "idle" && seen("대기 c2").length > 0);
      check(`${name}: cut`, seen("SLOW c1")[0].aborted, true);
      check(`${name}: sent`, [seen("대기 c2").length, (await history()).state.queued.length], [1, 0]);
    }),
    scenario("멈춘 뒤 새로 보내기", async ({ until, send, name, pane }) => {
      await send("SLOW d1");
      await until("start", async () => seen("SLOW d1").length > 0);
      await sleep(800);
      await call("agent.ui.interrupt", { pane_id: pane });
      await until("stopped", (h) => h.state.status === "idle", 3000);
      await send("강제 d2", { images: [png] });
      await until("end", async (h) => h.state.status === "idle" && seen("강제 d2").length > 0);
      check(`${name}: the picture goes along`, seen("강제 d2")[0].tail.some((t) => t.startsWith("[image")), true);
    }),
    scenario("되찾기", async ({ history, until, said, send, name, pane }) => {
      await send("SLOW e1");
      await until("start", async () => seen("SLOW e1").length > 0);
      await sleep(500);
      await send("되찾기 e2", { images: [png] });
      const back = await call("agent.ui.unqueue", { pane_id: pane });
      check(`${name}: text and picture`, [back.texts, back.images.length], [["되찾기 e2"], 1]);
      await until("end", (h) => h.state.status === "idle");
      await sleep(500);
      check(`${name}: not sent`, [seen("되찾기 e2").length, said(await history())], [0, ["SLOW e1"]]);
    }),
    scenario("later", async ({ until, send, name }) => {
      await send("SLOW f1");
      await until("start", async () => seen("SLOW f1").length > 0);
      await send("나중 f2", { priority: "later" });
      await until("end", async (h) => h.state.status === "idle" && seen("나중 f2").length > 0);
      check(`${name}: not cut`, seen("SLOW f1")[0].aborted, false);
      check(`${name}: unknown value refused`, await send("x", { priority: "soon" }).then(() => "됨", (e) => e.message), "unknown priority soon");
    }),
  ]);
  const before = {};
  for (const agent of (await call("agent.list", {})).agents) before[agent.pane_id] = (await call("agent.ui.history", { pane_id: agent.pane_id })).messages.filter((m) => m.message.type === "user").length;
  await sleep(1500);
  await stopDaemon();
  await startDaemon();
  await sleep(4000);
  const after = {};
  for (const agent of (await call("agent.list", {})).agents) after[agent.pane_id] = (await call("agent.ui.history", { pane_id: agent.pane_id })).messages.filter((m) => m.message.type === "user").length;
  check("number of user messages after the restart", after, before);
} finally {
  await stopDaemon().catch(() => daemon.kill());
  mock.close();
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
