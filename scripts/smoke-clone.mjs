import { spawn } from "node:child_process";
import { existsSync, openSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { root, testEnv } from "./test-env.mjs";

const env = await testEnv("dev-clone");
const cwd = realpathSync(env.work("work"));
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
const { startMockAnthropic } = await import("./mock-anthropic.mjs");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });

let daemon;
async function startDaemon() {
  const log = openSync(join(env.configDir, "daemon.log"), "a");
  daemon = spawn(process.execPath, [join(root, "packages/daemon/dist/main.js")], { env: process.env, stdio: ["ignore", log, log] });
  for (let i = 0; i < 100; i += 1) {
    if (await env.requestOnce("ping", {}).then(() => true, () => false)) return;
    await sleep(200);
  }
  throw new Error("daemon did not start");
}
async function stopDaemon() {
  const exited = new Promise((done) => daemon.once("exit", done));
  await env.requestOnce("server.stop", {});
  await exited;
}

let failed = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}: ${JSON.stringify(actual)}${ok ? "" : ` expected ${JSON.stringify(expected)}`}`);
};
const until = async (label, test, ms = 30000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await test()) return;
  failed += 1;
  console.log(`FAIL ${label}: timed out`);
};
const call = env.requestOnce;
const history = (pane) => call("agent.ui.history", { pane_id: pane });
const status = async (pane) => (await history(pane)).state.status;
const send = (pane, text) => call("agent.ui.send", { pane_id: pane, text });
const idle = (pane) => until(`${pane} idle`, async () => (await status(pane)) === "idle");
const seen = (marker) => mock.requests.filter((r) => r.main && r.tail.some((t) => t.includes(marker)));
const spoken = (h) => h.messages.map((m) => m.message).filter((m) => m.type === "user" && !m.tool_use_result).map((m) => (typeof m.message.content === "string" ? m.message.content : m.message.content.map((b) => b.text ?? "").join(""))).filter(Boolean);
const images = (h) => h.messages.filter((m) => m.message.type === "handler_image").length;
const mark = (h) => h.messages.map((m) => m.message).find((m) => m.tag === "handler_forked")?.content ?? null;
const open = async () => {
  const pane = (await call("agent.ui.open", { placement: "tab", cwd, focus: false, model: "haiku", effort: "low", permission_mode: "acceptEdits", label: "원본" })).pane.pane_id;
  await idle(pane);
  return pane;
};
const ask = async (pane, text) => {
  await send(pane, text);
  await until(`answer to ${text}`, async () => seen(text).length > 0 && (await status(pane)) === "idle");
};
const fork = (pane, params) => call("agent.ui.fork", { pane_id: pane, focus: false, ...params });
const projectFiles = () => readdirSync(join(env.home, ".claude", "projects"), { recursive: true }).filter((f) => f.endsWith(".jsonl"));

try {
  await startDaemon();
  await call("workspace.create", { cwd, focus: true });
  const source = await open();
  await ask(source, "하나 k1");
  await ask(source, "둘 k2");
  await ask(source, "셋 k3");
  writeFileSync(join(cwd, "p.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC", "base64"));
  await call("agent.ui.attach_image", { pane_id: source, path: join(cwd, "p.png"), caption: "셋 뒤 그림" });
  const before = await history(source);
  const sourceFile = before.state.transcript_path;
  const sourceRaw = readFileSync(sourceFile, "utf8");

  const forks = {};
  for (const placement of ["right", "down", "tab"]) forks[placement] = await fork(source, { placement });
  check("name", Object.values(forks).map((f) => f.pane.label), ["원본 (복제)", "원본 (복제 2)", "원본 (복제 3)"]);
  check("split in the same tab", forks.down.pane.tab_id === forks.right.pane.tab_id, true);
  check("new tab", forks.tab.pane.tab_id === forks.right.pane.tab_id, false);
  const clone = forks.right.pane.pane_id;
  await idle(clone);
  const cloned = await history(clone);
  check("the whole conversation", spoken(cloned), spoken(before));
  check("pictures in the conversation come along", images(cloned), 1);
  check("folder, model, thinking effort, permission", [cloned.state.cwd, cloned.state.effort, cloned.state.permission_mode], [cwd, "low", "acceptEdits"]);
  check("new session ID", cloned.state.session_id !== before.state.session_id && cloned.state.session_id === forks.right.session_id, true);
  console.log("  ", mark(cloned));
  await ask(clone, "복제본에서 k4");
  check("the copy's request includes the earlier conversation", ["하나 k1", "셋 k3"].every((t) => seen("복제본에서 k4")[0].raw.includes(t)), true);
  check("the original transcript stays", readFileSync(sourceFile, "utf8").startsWith(sourceRaw) && !readFileSync(sourceFile, "utf8").includes("k4"), true);

  const users = before.messages.map((m) => m.message).filter((m) => m.type === "user" && JSON.stringify(m.message.content).includes("둘 k2"));
  const point = await fork(source, { placement: "right", message_uuid: users[0].uuid });
  await idle(point.pane.pane_id);
  const pointed = await history(point.pane.pane_id);
  check("duplicated from a request: up to before it", spoken(pointed), ["하나 k1"]);
  check("duplicated from a request: without later pictures", images(pointed), 0);
  check("duplicated from a request: text for the input box", pointed.opening_draft, "둘 k2");
  await ask(point.pane.pane_id, "갈래 k5");
  check("the branch's request has no later conversation", [seen("갈래 k5")[0].raw.includes("하나 k1"), seen("갈래 k5")[0].raw.includes("셋 k3")], [true, false]);
  check("the input box is empty after sending", (await history(point.pane.pane_id)).opening_draft, null);
  const answers = before.messages.map((m) => m.message).filter((m) => m.type === "assistant" && JSON.stringify(m.message.content).includes("둘 k2"));
  const answered = await fork(source, { placement: "tab", message_uuid: answers[0].uuid });
  await idle(answered.pane.pane_id);
  check("duplicated from an answer: up to that answer", spoken(await history(answered.pane.pane_id)), ["하나 k1", "둘 k2"]);
  const first = before.messages.map((m) => m.message).find((m) => m.type === "user");
  const empty = await fork(source, { placement: "tab", message_uuid: first.uuid });
  await idle(empty.pane.pane_id);
  check("duplicated from the first request: an empty conversation", [spoken(await history(empty.pane.pane_id)), (await history(empty.pane.pane_id)).opening_draft], [[], "하나 k1"]);
  check("missing message", await fork(source, { message_uuid: "none" }).then(() => "열림", (e) => e.code), "invalid_request");

  await send(source, "ENDLESS k6");
  await until("writing an answer", async () => seen("ENDLESS k6").length > 0 && (await status(source)) === "working");
  await send(source, "줄선 말 k7");
  await sleep(1500);
  const info = (await call("agent.ui.fork_info", { pane_id: source })).info;
  check("notice while working", [info.busy, info.left_text], [true, ["지금 쓰고 있는 답", "대기 줄에 있는 글 1개"]]);
  const live = await fork(source, { placement: "tab" });
  await idle(live.pane.pane_id);
  check("duplicated while working: up to the request", spoken(await history(live.pane.pane_id)).at(-1), "ENDLESS k6");
  console.log("  ", mark(await history(live.pane.pane_id)));
  check("the original keeps working", await status(source), "working");
  await call("agent.ui.unqueue", { pane_id: source });
  await call("agent.ui.interrupt", { pane_id: source });
  await idle(source);
  await ask(source, "원본의 뒤 대화 k8");

  const legacy = (await call("agent.ui.open", { placement: "tab", cwd, focus: false, model: "haiku", resume: before.state.session_id, fork_session: true })).pane.pane_id;
  await idle(legacy);
  check("duplicated the old way (resume + fork_session)", [spoken(await history(legacy)).slice(0, 3), (await history(legacy)).state.session_id !== before.state.session_id], [["하나 k1", "둘 k2", "셋 k3"], true]);

  const last = (await history(clone)).messages.map((m) => m.message).filter((m) => m.type === "user" && JSON.stringify(m.message.content).includes("k4"))[0];
  await call("agent.ui.rewind", { pane_id: clone, user_message_uuid: last.uuid, mode: "conversation" });
  await idle(clone);
  check("rewind: up to before it stays", spoken(await history(clone)), ["하나 k1", "둘 k2", "셋 k3"]);

  await stopDaemon();
  await startDaemon();
  await idle(clone);
  check("restart after a rewind: removed messages don't return and pictures stay", [spoken(await history(clone)), images(await history(clone))], [["하나 k1", "둘 k2", "셋 k3"], 1]);
  await ask(clone, "되감은 뒤 k10");
  check("the request after a rewind has no removed messages", seen("되감은 뒤 k10")[0].raw.includes("k4"), false);
  await idle(live.pane.pane_id);
  const restored = await history(live.pane.pane_id);
  check("a copy that sent nothing, after the restart", [spoken(restored).at(-1), JSON.stringify(restored.messages).includes("k8"), mark(restored) !== null], ["ENDLESS k6", false, true]);
  await ask(live.pane.pane_id, "재시작 뒤 k9 QUICK");
  check("the request after the restart has no later messages of the original", seen("재시작 뒤 k9")[0].raw.includes("k8"), false);
  check("transcripts are made only in the test HOME", projectFiles().length > 0 && existsSync(sourceFile) && sourceFile.startsWith(env.home), true);
} finally {
  await env.stop();
  mock.close();
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
