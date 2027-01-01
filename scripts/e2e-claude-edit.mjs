import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("dev-agent-edit");
const cwd = realpathSync(env.work("work"));
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
writeFileSync(join(env.configDir, "config.toml"), "onboarding = false\n");
const { startMockAnthropic } = await import("./mock-anthropic.mjs");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
mkdirSync(shotRoot, { recursive: true });

let failed = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}: ${JSON.stringify(actual)}${ok ? "" : ` expected ${JSON.stringify(expected)}`}`);
};
const until = async (label, test, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await test()) return;
  throw new Error(`timed out: ${label}`);
};
const call = env.requestOnce;
const seen = (marker) => mock.requests.filter((r) => r.main && r.tail.some((t) => t.includes(marker)));

const app = await env.launch();
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => check("window errors", error.message, null));
  await page.waitForSelector("#panes", { timeout: 20000 });
  await call("workspace.create", { cwd, label: "시험 팀", focus: true });
  const pane = (await call("agent.ui.open", { placement: "tab", cwd, focus: true, model: "haiku", permission_mode: "acceptEdits", label: "원본" })).pane.pane_id;
  const status = async () => (await call("agent.ui.history", { pane_id: pane })).state.status;
  await until("ready", async () => (await status()) === "idle");
  const root = `.pane-agent[data-pane-id="${pane}"]`;
  const input = `${root} .ag-input`;
  const field = `${root} .ag-edit-input`;
  const said = () => page.$$eval(`${root} .ag-user-text`, (els) => els.map((e) => e.textContent));
  const answered = (text) => until(`answer to ${text}`, async () => seen(text).length > 0 && (await status()) === "idle");
  const openEditor = async (text) => {
    const message = page.locator(`${root} .ag-user`, { hasText: text });
    await message.hover();
    await message.locator(".ag-edit-open").click();
    await page.waitForSelector(field);
    await sleep(100);
  };
  const focused = () => page.evaluate(() => document.activeElement?.className ?? null);
  const shot = (name) => page.screenshot({ path: join(shotRoot, `handler-agent-edit-${name}.png`) });

  for (const text of ["하나 사과", "둘 바나나", "셋 포도"]) {
    await page.click(input);
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
    await answered(text);
  }
  await page.locator(`${root} .ag-user`, { hasText: "둘 바나나" }).hover();
  await sleep(200);
  await shot("hover");
  await page.click(input);
  await page.keyboard.type("쓰던 글");

  await openEditor("둘 바나나");
  check("an edit box with the original text opens in place and gets the focus", [await page.inputValue(field), await focused()], ["둘 바나나", "ag-edit-input"]);
  await page.keyboard.type(" 버릴 글");
  await page.keyboard.press("Escape");
  await until("closed", async () => (await page.$(field)) === null);
  check("Esc cancels the edit", [await said(), await focused(), seen("버릴 글").length], [["하나 사과", "둘 바나나", "셋 포도"], "ag-input", 0]);

  await openEditor("둘 바나나");
  await page.keyboard.press("Meta+A");
  await page.keyboard.type("고친 둘");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("수박");
  await call("agent.ui.send", { pane_id: pane, text: "넷 참외" });
  await answered("넷 참외");
  await until("four marks", async () => JSON.stringify(await page.locator(root).textContent()).includes("넷 참외"));
  check("the edit box stays while new text arrives", [await page.inputValue(field), await focused()], ["고친 둘\n수박", "ag-edit-input"]);
  await shot("editing");
  await page.keyboard.press("Enter");
  await until("answer to the edited text", async () => seen("고친 둘").length > 0 && (await status()) === "idle");
  await until("redrawn", async () => (await said()).length === 2 && (await page.$(field)) === null);
  check("later messages leave the screen and the edited text continues", await said(), ["하나 사과", "고친 둘\n수박"]);
  check("later messages also leave the request sent to Claude", ["사과", "바나나", "포도", "참외"].filter((word) => seen("고친 둘")[0].raw.includes(word)), ["사과"]);
  check("the draft in the input box stays", await page.inputValue(input), "쓰던 글");
  await sleep(300);
  await shot("sent");

  await openEditor("하나 사과");
  await page.keyboard.press("Meta+A");
  await page.keyboard.type("ENDLESS 처음");
  await page.click(`${root} .ag-edit-send`);
  await until("writing an answer", async () => seen("ENDLESS 처음").length > 0 && (await status()) === "working");
  await until("redrawn", async () => (await said()).length === 1);
  await sleep(700);
  await openEditor("ENDLESS 처음");
  await sleep(1000);
  check("the edit box keeps the focus while an answer is written", await focused(), "ag-edit-input");
  await page.keyboard.press("Meta+A");
  await page.keyboard.type("다시 처음");
  await page.keyboard.press("Enter");
  await answered("다시 처음");
  await until("redrawn", async () => JSON.stringify(await said()) === '["다시 처음"]');
  check("editing the first message while an answer is written", ["ENDLESS", "수박"].filter((word) => seen("다시 처음")[0].raw.includes(word)), []);
} catch (error) {
  check("ran to the end", error.message, null);
} finally {
  await env.stop();
  mock.close();
}
console.log(failed === 0 ? "all passed" : `failed ${failed}`);
process.exit(failed === 0 ? 0 : 1);
