import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("dev-clone-ui");
const cwd = realpathSync(env.work("work"));
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
writeFileSync(join(env.configDir, "config.toml"), "onboarding = false\n");
const { startMockAnthropic } = await import("./mock-anthropic.mjs");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
const shots = shotRoot;
mkdirSync(shots, { recursive: true });

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};
const until = async (label, test, ms = 30000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const value = await test();
    if (value) return value;
  }
  throw new Error(`timed out: ${label}`);
};
const call = env.requestOnce;
const { clientSocketPath } = await import("../packages/shared/dist/index.js");
const history = (pane) => call("agent.ui.history", { pane_id: pane });
const status = async (pane) => (await history(pane)).state.status;
const agents = async () => (await call("pane.list", {})).panes.filter((p) => p.kind === "agent");

const app = await env.launch();
try {
  const page = await app.firstWindow();
  page.on("pageerror", (error) => check("window errors", false, error.message));
  await page.waitForSelector("#panes", { timeout: 20000 });
  const shot = async (name) => {
    for (const scheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: scheme });
      await sleep(400);
      await page.screenshot({ path: join(shots, `handler-dev-clone-${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: "light" });
  };
  await call("workspace.create", { cwd, label: "시험 팀", focus: true });
  const source = (await call("agent.ui.open", { placement: "tab", cwd, focus: true, model: "haiku", permission_mode: "acceptEdits", label: "원본" })).pane.pane_id;
  await until("ready", async () => (await status(source)) === "idle");
  for (const text of ["첫 요청 e1", "둘째 요청 e2"]) {
    await call("agent.ui.send", { pane_id: source, text, typed: true }, clientSocketPath());
    await until(text, async () => (await status(source)) === "idle" && JSON.stringify((await history(source)).messages).includes(`답: ${text}`));
  }
  const sourceSelector = `.pane-agent[data-pane-id="${source}"]`;
  await page.click(`${sourceSelector} .ag-input`);
  await page.keyboard.press("Meta+Shift+C");
  await page.waitForSelector(".clone-place:not(:disabled)");
  await shot("dialog");
  check("number of requests in the window", (await page.textContent(".clone-count")) === "요청 2개", await page.textContent(".clone-count"));
  await page.keyboard.press("Escape");
  check("Esc closes it", (await page.$(".clone-dialog")) === null);

  await page.click(`${sourceSelector} .ag-input`);
  await page.keyboard.press("Meta+Shift+C");
  await page.waitForSelector(".clone-place:not(:disabled)");
  await page.keyboard.press("1");
  const right = await until("duplicated to the right", async () => (await agents()).find((p) => p.label === "원본 (복제)"));
  await until("copy ready", async () => (await status(right.pane_id)) === "idle");
  await page.waitForSelector(`.pane-agent[data-pane-id="${right.pane_id}"] .ag-user`);
  await shot("right");

  const bubble = page.locator(`${sourceSelector} .ag-user[data-fork-uuid]`).nth(1);
  await bubble.hover();
  await shot("point-button");
  await bubble.locator(".ag-fork-point").click();
  await page.waitForSelector(".clone-place:not(:disabled)");
  await shot("point-dialog");
  await page.click(".clone-place >> nth=2");
  const tab = await until("duplicated to a new tab", async () => (await agents()).find((p) => p.label === "원본 (복제 2)"));
  const input = `.pane-agent[data-pane-id="${tab.pane_id}"] .ag-input`;
  await page.waitForSelector(input);
  await until("input box text", async () => JSON.stringify(await page.inputValue(input).catch(() => page.textContent(input))).includes("둘째 요청 e2"));
  check("the chosen request goes into the input box", true);
  await shot("point-tab");

  await call("pane.focus", { pane_id: source });
  await call("agent.ui.send", { pane_id: source, text: "ENDLESS e3" });
  await until("working", async () => (await status(source)) === "working");
  await sleep(1500);
  await page.click(`${sourceSelector} .ag-input`);
  await page.keyboard.press("Meta+Shift+C");
  await page.waitForSelector(".clone-left.busy");
  await shot("busy");
  await page.keyboard.press("2");
  const down = await until("duplicated below", async () => (await agents()).find((p) => p.label === "원본 (복제 3)"));
  await until("copy ready", async () => (await status(down.pane_id)) === "idle");
  await shot("busy-cloned");
  check("the original keeps working", (await status(source)) === "working");
} catch (error) {
  check("ran to the end", false, error.message);
} finally {
  await env.stop();
  mock.close();
}
console.log(failed === 0 ? "all passed" : `failed ${failed}`);
process.exit(failed === 0 ? 0 : 1);
