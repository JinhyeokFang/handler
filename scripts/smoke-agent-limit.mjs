import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { guardedShared, tmpRoot } from "./test-env.mjs";
import { ownHome } from "./own-home.mjs";

for (const key of Object.keys(process.env)) if (/^(HANDLER?_|HERDR_|CLAUDE|ANTHROPIC)/.test(key)) delete process.env[key];
const root = join(tmpRoot, "limit");
const config = join(root, "run");
const home = join(root, "home");
for (const dir of [config, home]) rmSync(dir, { recursive: true, force: true });
mkdirSync(join(config, "work"), { recursive: true });
mkdirSync(home, { recursive: true });
const cwd = realpathSync(join(config, "work"));
writeFileSync(join(home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
writeFileSync(join(config, "config.toml"), "onboarding = false\n[session]\ncontinue_team_after_limit = true\nlimit_continue_gap_seconds = 5\n");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, CLAUDE_CODE_OAUTH_TOKEN: "test-only", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", HANDLER_CONFIG_DIR: config });
ownHome(home);
const { requestOnce: call } = await guardedShared();

const daemonPid = () => {
  try {
    return Number(readFileSync(join(config, "daemon.pid"), "utf8"));
  } catch {
    return null;
  }
};
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
async function startDaemon() {
  const log = openSync(join(root, "daemon.log"), "a");
  spawn(process.execPath, [join(import.meta.dirname, "..", "packages/daemon/dist/main.js")], { env: process.env, stdio: ["ignore", log, log] });
  for (let i = 0; i < 100; i += 1) {
    if (await call("ping", {}).then(() => true, () => false)) return;
    await sleep(200);
  }
  throw new Error("the daemon didn't start");
}
async function stopDaemon() {
  const pid = daemonPid();
  await call("server.stop", {});
  while (alive(pid)) await sleep(100);
}

let failed = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name} — ${JSON.stringify(actual)}${ok ? "" : ` · expected ${JSON.stringify(expected)}`}`);
};
const until = async (label, test, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await test()) return;
  failed += 1;
  console.log(`FAIL: ${label} — timed out`);
};
const AUTO = "[Handler 자동 메시지]";
const panes = {};
const history = (name) => call("agent.ui.history", { pane_id: panes[name] });
const limitOf = async (name) => (await history(name)).state.limit;
const autos = async (name) => (await history(name)).messages.filter(({ message }) => message.type === "user" && typeof message.message.content === "string" && message.message.content.startsWith(AUTO)).length;
const settled = async (name) => (await history(name)).state.status === "idle";
const agent = async (name) => (await call("agent.get", { target: panes[name] })).agent;
const resume = (name, on) => call("agent.ui.limit_resume", { pane_id: panes[name], on }).then(() => "ok", (error) => error.code);
const send = (name, text) => call("agent.ui.send", { pane_id: panes[name], text });
const saved = () => {
  try {
    return (readFileSync(join(config, "session.json"), "utf8").match(/"handler_agent_limit"/g) ?? []).length;
  } catch {
    return 0;
  }
};
const all = { 하나: "LIMIT5", 둘: "LIMIT5", "안 누름": "LIMIT5", 취소: "LIMITWEEK", 또걸림: "LIMITOVER", 일시제한: "LIMIT429", 풀림: "LIMIT5" };

try {
  await startDaemon();
  await call("workspace.create", { cwd, focus: true });
  await Promise.all(Object.keys(all).map(async (name) => {
    panes[name] = (await call("agent.ui.open", { placement: "tab", cwd, focus: false, model: "haiku", permission_mode: "acceptEdits" })).pane.pane_id;
    await until(`${name} ready`, () => settled(name));
  }));
  const reset = Math.floor(Date.now() / 1000) - 8;
  for (const word of Object.values(all)) mock.limits.set(word, reset);
  await Promise.all(Object.entries(all).map(([name, word]) => send(name, `${word} ${name}`)));
  await until("all stopped", async () => mock.requests.filter((r) => r.limited).length >= 7 && (await Promise.all(Object.keys(all).map(settled))).every(Boolean));
  check("kind and reset time of each limit", await Promise.all(["하나", "취소", "또걸림", "일시제한"].map(limitOf)), [...["five_hour", "seven_day", "overage"].map((kind) => ({ kind, resets_at: reset, resume: false, unfinished: true })), null]);
  const [stopped, passing] = [await agent("하나"), await agent("일시제한")];
  check("agent get: the state stays and the limit is added", [["done", "idle"].includes(stopped.agent_status), stopped.agent_limit?.kind, passing.agent_limit ?? null], [true, "five_hour", null]);
  check("a pane not stopped by a limit can't be planned", await resume("일시제한", true), "agent_not_limited");
  check("planned", await Promise.all(["하나", "둘", "취소", "또걸림"].map((name) => resume(name, true))), ["ok", "ok", "ok", "ok"]);
  await resume("취소", false);

  mock.limits.delete("LIMIT5");
  await send("풀림", "다시 QUICK");
  await until("finishing work with a message clears the limit mark", async () => (await settled("풀림")) && (await limitOf("풀림")) === null);
  mock.limits.delete("LIMITWEEK");
  await until("saved", () => saved() === 5);
  process.kill(daemonPid(), "SIGKILL");
  await sleep(300);
  await startDaemon();
  await until("the plan stays after a sudden exit", async () => (await limitOf("하나"))?.resume === true && (await limitOf("안 누름"))?.resume === false);
  const before = daemonPid();
  await call("server.live_handoff", {});
  await until("new version of the daemon", async () => ![null, before].includes(daemonPid()) && (await call("ping", {}).then(() => true, () => false)));
  check("the plan stays after changing to the new version", (await Promise.all(["하나", "둘", "안 누름", "취소", "또걸림"].map(limitOf))).map((limit) => limit?.resume), [true, true, false, false, true]);
  check("nothing is sent until then", await Promise.all(["하나", "둘", "안 누름", "취소", "또걸림"].map(autos)), [0, 0, 0, 0, 0]);

  await until("the three planned panes continue", async () => (await Promise.all(["하나", "둘", "또걸림"].map(autos))).every((n) => n === 1), 45_000);
  await until("ended after continuing", async () => (await limitOf("하나")) === null && (await limitOf("둘")) === null && (await limitOf("또걸림")) !== null);
  const sent = mock.requests.filter((r) => r.main && r.tail.some((line) => line.includes(AUTO))).map((r) => r.at);
  check("starts are a few seconds apart", sent.slice(1).every((at, i) => at - sent[i] > 4000), true);
  console.log("  gaps (ms)", sent.slice(1).map((at, i) => at - sent[i]), "since the reset (s)", Math.round(sent[0] / 1000 - reset));
  check("limited again, it stops without a plan", await limitOf("또걸림"), { kind: "overage", resets_at: reset, resume: false, unfinished: true });
  await stopDaemon();
  await startDaemon();
  await sleep(11_000);
  check("only once even after another restart, and panes not chosen stay", await Promise.all(["하나", "둘", "또걸림", "안 누름", "취소", "일시제한"].map(autos)), [1, 1, 1, 0, 0, 0]);
  check("the model got three automatic messages too", mock.requests.filter((r) => r.main && r.tail.some((line) => line.includes(AUTO))).length, 3);
  const line = (await history("안 누름")).messages.map(({ message }) => message).find((message) => message.api_error);
  check("the transcript read again has the limit too", [line?.api_error, line?.api_error_params?.rate_limit_info?.resetsAt], ["usage_limit_reached", reset]);
} finally {
  await stopDaemon().catch(() => undefined);
  mock.close();
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
