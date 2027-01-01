import { spawn } from "node:child_process";
import { mkdirSync, openSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { testEnv } from "./test-env.mjs";

const env = await testEnv("dev-agent-typed");
const cwd = realpathSync(env.work("work"));
mkdirSync(env.configDir, { recursive: true });
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
const { startMockAnthropic } = await import("./mock-anthropic.mjs");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
const { clientSocketPath, speakerOf } = await import("../packages/shared/dist/index.js");

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};
const until = async (label, test, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const value = await test().catch(() => null);
    if (value) return value;
  }
  throw new Error(`timed out: ${label}`);
};
const api = (method, params) => env.requestOnce(method, params);
const app = (method, params) => env.requestOnce(method, params, clientSocketPath());

const log = openSync(join(env.configDir, "daemon-test.log"), "a");
spawn(process.execPath, [join(import.meta.dirname, "..", "packages/daemon/dist/main.js")], { env: process.env, stdio: ["ignore", log, log] });
try {
  await until("daemon", () => api("ping", {}));
  await api("workspace.create", { cwd, label: "시험" });
  const pane = (await api("agent.ui.open", { placement: "tab", cwd, model: "haiku", permission_mode: "acceptEdits" })).pane.pane_id;
  const history = () => api("agent.ui.history", { pane_id: pane });
  await until("ready", async () => (await history()).state.status === "idle");
  const textOf = (message) => (typeof message.message?.content === "string" ? message.message.content : (message.message?.content ?? []).map((block) => block.text ?? "").join(""));
  const cases = [
    ["앱 입력칸에서 보낸 글", app, { text: "가 t1", typed: true }, "user"],
    ["앱이 typed 없이 보낸 글", app, { text: "나 t2" }, "sent"],
    ["앱 밖에서 typed 를 붙여 보낸 글", api, { text: "다 t3", typed: true }, "sent"],
  ];
  for (const [name, send, params, expected] of cases) {
    await send("agent.ui.send", { pane_id: pane, ...params });
    const message = await until(name, async () => {
      const now = await history();
      return now.state.status === "idle" && JSON.stringify(now.messages).includes(`답: ${params.text}`) && now.messages.map((item) => item.message).find((item) => item.type === "user" && textOf(item) === params.text);
    });
    const speaker = speakerOf({ text: textOf(message), origin: message.origin });
    check(name, speaker === expected && (message.origin?.kind === "human") === (expected === "user"), JSON.stringify(message.origin ?? null));
  }
  const inputs = JSON.stringify(await api("agent.ui.input_history", { pane_id: pane, limit: 10 }));
  check("the input history keeps only text typed by hand", inputs.includes("가 t1") && !inputs.includes("t2") && !inputs.includes("t3"));
} catch (error) {
  check("ran to the end", false, error.message);
} finally {
  await env.stop();
  mock.close();
}
console.log(failed === 0 ? "all passed" : `failed ${failed}`);
process.exit(failed === 0 ? 0 : 1);
