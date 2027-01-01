import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, openSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { guardedShared } from "./test-env.mjs";
import { ownHome } from "./own-home.mjs";

for (const key of Object.keys(process.env)) if (/^(HANDLER?_|HERDR_|CLAUDE)/.test(key)) delete process.env[key];
const root = join(import.meta.dirname, "..", ".tmp", "dae11");
const config = join(root, "run");
const home = join(root, "home");
rmSync(config, { recursive: true, force: true });
rmSync(home, { recursive: true, force: true });
const work = join(root, "run", "work");
mkdirSync(work, { recursive: true });
const cwd = realpathSync(work);
const projects = join(home, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(projects, { recursive: true });
writeFileSync(join(home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
process.env.HANDLER_CONFIG_DIR = config;
ownHome(home);
const { apiSocketPath, requestOnce } = await guardedShared();
if (!apiSocketPath().startsWith(root)) throw new Error(`refusing socket ${apiSocketPath()}`);

let daemon;
async function startDaemon() {
  const log = openSync(join(root, "daemon.log"), "a");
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
const pane = async (id) => (await requestOnce("pane.get", { pane_id: id })).pane;
const titles = async (id) => {
  const p = await pane(id);
  return [p.terminal_title ?? null, p.terminal_title_stripped ?? null];
};
async function waitTitle(id, want) {
  for (let i = 0; i < 30; i += 1) {
    if ((await titles(id))[1] === want) break;
    await sleep(200);
  }
  return titles(id);
}
const updates = [];
function subscribe() {
  const socket = createConnection(apiSocketPath());
  socket.write(`${JSON.stringify({ id: "s", method: "events.subscribe", params: { subscriptions: [{ type: "pane.updated" }] } })}\n`);
  let rest = "";
  socket.setEncoding("utf8");
  socket.on("data", (data) => {
    const lines = (rest + data).split("\n");
    rest = lines.pop();
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.event === "pane_updated") updates.push([event.data.pane.pane_id, event.data.pane.terminal_title_stripped ?? null]);
    }
  });
  socket.on("error", () => {});
  return socket;
}
function transcript(id, extra) {
  const user = randomUUID();
  const base = { isSidechain: false, userType: "external", entrypoint: "cli", cwd, sessionId: id, version: "2.1.355", timestamp: new Date().toISOString() };
  const lines = [
    { ...base, parentUuid: null, type: "user", message: { role: "user", content: "시험 말" }, uuid: user },
    { ...base, parentUuid: user, type: "assistant", uuid: randomUUID(), message: { id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "시험 답" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } },
    ...extra.map((e) => ({ ...e, sessionId: id })),
  ];
  writeFileSync(join(projects, `${id}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
}

try {
  await startDaemon();
  const socket = subscribe();
  const open = async (params) => (await requestOnce("agent.ui.open", { placement: "tab", cwd, focus: false, model: "haiku", ...params })).pane.pane_id;
  await requestOnce("workspace.create", { cwd, focus: true });

  const fresh = await open({});
  check("new session", await waitTitle(fresh, "Claude Code"), ["✳ Claude Code", "Claude Code"]);

  const id = randomUUID();
  transcript(id, [{ type: "ai-title", aiTitle: "ABC-12 시험 제목" }]);
  const resumed = await open({ resume: id });
  check("resumed session", await waitTitle(resumed, "ABC-12 시험 제목"), ["✳ ABC-12 시험 제목", "ABC-12 시험 제목"]);
  check("agent.list", (await requestOnce("agent.list", {})).agents.find((a) => a.pane_id === resumed)?.terminal_title_stripped, "ABC-12 시험 제목");

  const forked = await open({ resume: id, fork_session: true });
  check("forked session", (await waitTitle(forked, "ABC-12 시험 제목"))[1], "ABC-12 시험 제목");

  for (let i = 0; i < 100 && (await requestOnce("agent.ui.history", { pane_id: resumed })).state.status !== "idle"; i += 1) await sleep(200);
  updates.length = 0;
  appendFileSync(join(projects, `${id}.jsonl`), `${JSON.stringify({ type: "ai-title", aiTitle: "바뀐 제목", sessionId: id })}\n`);
  check("title changed", (await waitTitle(resumed, "바뀐 제목"))[1], "바뀐 제목");
  await sleep(2500);
  check("one pane_updated", updates.filter(([p]) => p === resumed), [[resumed, "바뀐 제목"]]);

  const clear = async () => {
    const before = (await pane(resumed)).agent_session.value;
    await requestOnce("agent.ui.send", { pane_id: resumed, text: "/clear" });
    for (let i = 0; i < 50 && (await pane(resumed)).agent_session.value === before; i += 1) await sleep(200);
    await sleep(1500);
  };
  await clear();
  check("an automatic title goes away after /clear", (await titles(resumed))[1], "Claude Code");
  await requestOnce("agent.ui.send", { pane_id: resumed, text: "/rename 새 이름" });
  check("/rename", (await waitTitle(resumed, "새 이름"))[1], "새 이름");
  await clear();
  check("a given name stays after /clear", (await titles(resumed))[1], "새 이름");

  const other = randomUUID();
  transcript(other, [{ type: "ai-title", aiTitle: "자동" }, { type: "custom-title", customTitle: "직접 지은 이름" }]);
  await requestOnce("agent.ui.resume", { pane_id: fresh, session_id: other });
  check("changing the session of a pane", (await waitTitle(fresh, "직접 지은 이름"))[1], "직접 지은 이름");
  await sleep(1500);
  socket.destroy();
  await stopDaemon();
  await startDaemon();
  check("after the restart", (await waitTitle(fresh, "직접 지은 이름"))[1], "직접 지은 이름");
} finally {
  await stopDaemon().catch(() => daemon.kill());
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
