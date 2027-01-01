import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { guardedShared } from "./test-env.mjs";
import { ownHome } from "./own-home.mjs";

for (const key of Object.keys(process.env)) if (/^(HANDLER?_|HERDR_|CLAUDE)/.test(key)) delete process.env[key];
const root = join(import.meta.dirname, "..", ".tmp", "dae11");
const config = join(root, "runt");
const home = join(root, "homet");
rmSync(config, { recursive: true, force: true });
rmSync(home, { recursive: true, force: true });
const work = join(root, "runt", "work");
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
  const log = openSync(join(root, "daemont.log"), "a");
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

const info = async (name) => (await call("pane.get", { pane_id: panes[name] })).pane;
const list = async (name) => (await call("agent.ui.todos", { pane_id: panes[name] })).list;
const op = async (name, value) => (await call("agent.ui.todo", { pane_id: panes[name], op: value })).list;
const shape = (l) => l.items.map((t) => `${t.status}:${t.text}`);

try {
  await startDaemon();
  await call("workspace.create", { cwd, focus: true });
  await Promise.all([open("할 일"), open("표식"), open("되풀이"), open("하위", "default"), open("중단")]);

  await op("할 일", { add: "하나 t1" });
  let l = await op("할 일", { add: "둘 t2" });
  l = await op("할 일", { move: { id: l.items[1].id, to: 0 } });
  check("changing the order", shape(l), ["todo:둘 t2", "todo:하나 t1"]);
  l = await op("할 일", { edit: { id: l.items[0].id, text: "둘 고침 t2" } });
  l = await op("할 일", { send_next: true });
  check("send next", shape(l), ["sent:둘 고침 t2", "todo:하나 t1"]);
  await until("first to-do ended", async () => seen("둘 고침 t2").length === 1 && (await status("할 일")) === "idle");
  await sleep(1000);
  check("with auto off the next one isn't sent", [(await list("할 일")).auto, seen("하나 t1").length], [false, 0]);
  await op("할 일", { add: "셋 t3" });
  await op("할 일", { auto: true });
  await until("in order automatically", async () => seen("하나 t1").length === 1 && seen("셋 t3").length === 1 && (await status("할 일")) === "idle");
  check("state after auto", shape(await list("할 일")), ["done:둘 고침 t2", "done:하나 t1", "sent:셋 t3"]);
  await send("할 일", "그냥 말 t4");
  await until("plain message", async () => seen("그냥 말 t4").length > 0 && (await status("할 일")) === "idle");
  check("done when the next user message goes", shape(await list("할 일")).at(-1), "done:셋 t3");
  check("missing to-do", await call("agent.ui.todo", { pane_id: panes["할 일"], op: { done: "x" } }).then(() => "됨", (e) => e.code), "invalid_request");

  await send("중단", "ENDLESS t5");
  await until("interrupted turn", async () => seen("ENDLESS t5").length > 0);
  await op("중단", { add: "뒤 t6" });
  await op("중단", { auto: true });
  l = await op("중단", { send_next: true });
  check("send next while working waits in the queue", [shape(l), (await history("중단")).state.queued.length], [["sent:뒤 t6"], 1]);
  const back = await call("agent.ui.unqueue", { pane_id: panes["중단"] });
  check("taking it out of the queue returns it to the list", [back.texts, shape(await list("중단"))], [[], ["todo:뒤 t6"]]);
  await call("agent.ui.interrupt", { pane_id: panes["중단"] });
  await until("interrupted", async () => (await status("중단")) === "idle");
  await sleep(1000);
  check("interrupting turns auto off and sends nothing", [(await list("중단")).auto, seen("뒤 t6").length], [false, 0]);

  await send("표식", "MARKER t7");
  await until("marker", async () => (await list("표식")).items.length === 2);
  check("a marker in the answer becomes a proposal", shape(await list("표식")), ["proposed:문서 고치기", "proposed:표 나누기"]);
  await until("marker ended", async () => (await status("표식")) === "idle");
  check("opening", (await info("표식")).agent_gist, "끝났습니다. [todo] 문서 고치기 [proposal] 표 나누기");
  const report = await call("agent.ui.report", { pane_id: panes["표식"] });
  check("report", [report.text, readFileSync(report.path, "utf8")], ["# 모의 보고서\n\n한 일\n", "# 모의 보고서\n\n한 일\n"]);
  check("the report doesn't stay in the main conversation", texts(await history("표식"), (m) => m.type === "user").length, 1);

  await send("되풀이", "REPEAT t8");
  let stuck = null;
  await until("repetition", async () => (stuck = (await info("되풀이")).agent_stuck ?? null) !== null);
  check("repetition detected", [stuck?.kind, stuck?.tool], ["repeat", "Bash"]);
  await until("repetition ended", async () => (await status("되풀이")) === "idle");
  await sleep(1200);
  check("no stuck mark after the end", (await info("되풀이")).agent_stuck ?? null, null);

  await send("하위", "HELPER t9");
  await until("subagent approval", async () => (await history("하위")).requests.length > 0);
  const card = (await history("하위")).requests[0];
  if (!card.agent_id) {
    await allow("하위");
    await until("approval inside a subagent", async () => (await history("하위")).requests[0]?.agent_id);
  }
  const helper = (await info("하위")).agent_helpers?.[0];
  check("subagent", [helper?.name, helper?.kind, helper?.status], ["모의 조사", "general-purpose", "blocked"]);
  await allow("하위");
  await until("subagent ended", async () => (await info("하위")).agent_helpers?.[0]?.status !== "working" && (await status("하위")) === "idle");
  check("after the subagent ended", (await info("하위")).agent_helpers?.[0]?.status, "done");
  await send("하위", "다음 t10");
  await until("subagent removed", async () => seen("다음 t10").length > 0 && !(await info("하위")).agent_helpers);

  await stopDaemon();
  await startDaemon();
  await until("opened again", async () => (await status("할 일")) === "idle");
  check("to-dos stay after the restart", shape(await list("할 일")), ["done:둘 고침 t2", "done:하나 t1", "done:셋 t3"]);
} finally {
  await stopDaemon().catch(() => daemon.kill());
  mock.close();
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
