import { spawn } from "node:child_process";
import { openSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { root, testEnv } from "./test-env.mjs";

const env = await testEnv("dev-rewind");
const cwd = realpathSync(env.work("work"));
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
const { startMockAnthropic } = await import("./mock-anthropic.mjs");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });

const log = openSync(join(env.configDir, "daemon.log"), "a");
const daemon = spawn(process.execPath, [join(root, "packages/daemon/dist/main.js")], { env: process.env, stdio: ["ignore", log, log] });

let failed = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}: ${JSON.stringify(actual)}${ok ? "" : ` expected ${JSON.stringify(expected)}`}`);
};
const until = async (label, test, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await test()) return;
  failed += 1;
  console.log(`FAIL ${label}: timed out`);
};
const call = env.requestOnce;
const history = (pane) => call("agent.ui.history", { pane_id: pane });
const status = async (pane) => (await history(pane)).state.status;
const seen = (marker) => mock.requests.filter((r) => r.main && r.tail.some((t) => t.includes(marker)));
const idle = (pane) => until(`${pane} idle`, async () => (await status(pane)) === "idle");
const send = (pane, text, images = []) => call("agent.ui.send", { pane_id: pane, text, images });
const answered = (pane, text) => until(`answer to ${text}`, async () => seen(text).length > 0 && (await status(pane)) === "idle");
const ask = async (pane, text, images) => {
  await send(pane, text, images);
  await answered(pane, text);
};
const users = async (pane) => (await history(pane)).messages.map((m) => m.message).filter((m) => m.type === "user" && !JSON.stringify(m.message.content).includes("tool_result"));
const textOf = ({ message }) => (typeof message.content === "string" ? message.content : message.content.map((b) => b.text ?? "").join(""));
const spoken = async (pane) => (await users(pane)).map(textOf);
const uuidOf = async (pane, marker) => (await users(pane)).find((m) => textOf(m).includes(marker)).uuid;
const edit = async (pane, uuid, text) => {
  await call("agent.ui.rewind", { pane_id: pane, user_message_uuid: uuid, mode: "conversation", text });
  await answered(pane, text);
};
const known = (marker, words) => words.filter((word) => seen(marker)[0]?.raw.includes(word));
const open = async (label) => {
  const pane = (await call("agent.ui.open", { placement: "tab", cwd, focus: false, model: "haiku", permission_mode: "acceptEdits", label })).pane.pane_id;
  await idle(pane);
  return pane;
};
const picture = { media_type: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC" };

async function middle() {
  const pane = await open("가운데");
  await ask(pane, "하나 사과");
  await ask(pane, "둘 바나나", [picture]);
  await ask(pane, "셋 포도");
  await call("agent.ui.draft", { pane_id: pane, text: "쓰던 글" });
  await edit(pane, await uuidOf(pane, "바나나"), "고친 둘 수박");
  check("editing a message in the middle removes later ones from the screen", await spoken(pane), ["하나 사과", "고친 둘 수박"]);
  check("editing a message in the middle removes later ones from the request too", known("고친 둘 수박", ["사과", "바나나", "포도"]), ["사과"]);
  check("attached pictures are sent again", seen("고친 둘 수박")[0].tail.filter((t) => t.startsWith("[image")).length, 1);
  await edit(pane, await uuidOf(pane, "사과"), "고친 하나 참외");
  check("first message edited", [await spoken(pane), known("고친 하나 참외", ["사과", "바나나", "포도", "수박"])], [["고친 하나 참외"], []]);
  check("missing message", await call("agent.ui.rewind", { pane_id: pane, user_message_uuid: "none", mode: "conversation", text: "x" }).then(() => "됨", (e) => e.code), "invalid_request");
  check("a failure leaves the conversation as it is", [await spoken(pane), await status(pane)], [["고친 하나 참외"], "idle"]);
}

async function working() {
  const pane = await open("일하는 중");
  await ask(pane, "하나 기차");
  await send(pane, "ENDLESS 버스");
  await until("writing an answer", async () => seen("ENDLESS 버스").length > 0 && (await status(pane)) === "working");
  await until("recorded", async () => (await users(pane)).length === 2);
  await sleep(500);
  await edit(pane, await uuidOf(pane, "버스"), "고친 배편");
  check("edited while an answer is written", [await spoken(pane), known("고친 배편", ["기차", "버스"])], [["하나 기차", "고친 배편"], ["기차"]]);
}

async function queued() {
  const pane = await open("중간에 보낸 말");
  await send(pane, "TOOL 연필");
  await until("tool running", async () => seen("TOOL 연필").length > 0 && (await status(pane)) === "working");
  await send(pane, "중간 지우개");
  await send(pane, "중간 공책");
  await until("answer to a message sent midway", async () => seen("공책").length > 0 && (await status(pane)) === "idle");
  await edit(pane, await uuidOf(pane, "공책"), "고친 가위");
  check("edited a message sent while working", [await spoken(pane), known("고친 가위", ["연필", "tool-done", "지우개", "공책"])], [["TOOL 연필", "중간 지우개", "고친 가위"], ["연필", "tool-done", "지우개"]]);
}

async function compacted() {
  const pane = await open("압축 전");
  await ask(pane, "하나 호랑이");
  await ask(pane, "둘 토끼");
  await ask(pane, "셋 거북이");
  const old = await uuidOf(pane, "토끼");
  await send(pane, "/compact");
  await until("summary", async () => (await history(pane)).messages.some((m) => m.message.subtype === "compact_boundary") && (await status(pane)) === "idle");
  await ask(pane, "넷 고래");
  await edit(pane, old, "고친 둘 여우");
  check("edited a message from before the summary", [await spoken(pane), known("고친 둘 여우", ["호랑이", "토끼", "거북이", "고래", "being continued"])], [["하나 호랑이", "고친 둘 여우"], ["호랑이"]]);
}

try {
  for (let i = 0; i < 100; i += 1) {
    if (await call("ping", {}).then(() => true, () => false)) break;
    await sleep(200);
  }
  await call("workspace.create", { cwd, focus: true });
  await Promise.all([middle(), working(), queued(), compacted()]);
} finally {
  const exited = new Promise((done) => daemon.once("exit", done));
  await call("server.stop", {}).catch(() => undefined);
  await Promise.race([exited, sleep(5000)]);
  await env.stop();
  mock.close();
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
