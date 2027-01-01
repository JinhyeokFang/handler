import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("dev-handy");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
const { requestOnce } = env;
const work = env.work("work");
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [work]: { hasTrustDialogAccepted: true } } }));
writeFileSync(join(work, "비교 결과.md"), "# 비교 결과\n\n차이 0건\n");
writeFileSync(join(work, "hello.txt"), "hello\n");
const downloads = join(env.home, "Downloads");
mkdirSync(downloads, { recursive: true });
writeFileSync(join(downloads, "날씨 표 스냅샷.xlsx"), "x");
writeFileSync(join(downloads, "받는중.zip.crdownload"), "x");
const shots = join(shotRoot, "outputs");
mkdirSync(shots, { recursive: true });
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${detail ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
};
const until = async (test, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const value = await test();
    if (value) return value;
  }
  return null;
};

const app = await env.launch();
await app.evaluate(({ app: electronApp, BrowserWindow, shell }) => {
  electronApp.setActivationPolicy("accessory");
  globalThis.opened = [];
  shell.openExternal = async (url) => void globalThis.opened.push(url);
  shell.openPath = async (path) => (globalThis.opened.push(path), "");
  for (const window of BrowserWindow.getAllWindows()) window.blur();
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForSelector(".sidebar-dashboard", { timeout: 20_000 });
  const pane = async (id) => (await requestOnce("session.snapshot")).snapshot.panes.find((item) => item.pane_id === id);
  const status = async (id) => (await pane(id))?.agent_status;
  const idle = (id, ms = 20_000) => until(async () => ["idle", "done"].includes(await status(id)), ms);
  const open = async (tab, workspaceId) => {
    const made = await requestOnce("agent.ui.open", { placement: workspaceId ? "tab" : "workspace", workspace_id: workspaceId, cwd: work, model: "haiku", focus: !workspaceId, permission_mode: "default" });
    if (!workspaceId) await requestOnce("workspace.rename", { workspace_id: made.pane.workspace_id, label: "할 일 앱" });
    await requestOnce("tab.rename", { tab_id: made.pane.tab_id, label: tab });
    return made.pane;
  };
  const lead = await open("정리");
  const id = lead.pane_id;
  check("the conversation pane is ready", !!(await idle(id, 40_000)));
  const view = page.locator(`.pane-agent[data-pane-id="${id}"]`);
  const input = view.locator(".ag-input");
  await input.click();

  await input.pressSequentially("HOLD 날씨 ㄱ림 파일");
  await page.keyboard.press("Enter");
  await until(async () => (await status(id)) === "working");
  await until(async () => mock.requests.some((request) => request.main && request.raw.includes("ㄱ림")));
  check("sending empties the input box", (await input.inputValue()) === "");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  check("pressing Esc twice before an answer keeps the sent text in the input box", !!(await until(async () => (await input.inputValue()) === "HOLD 날씨 ㄱ림 파일", 2000)), await input.inputValue());
  await page.screenshot({ path: join(shots, "1-text-returned.png") });
  check("stopped", !!(await idle(id)));
  await input.fill("'고쳐 보낸 글을 받았습니다' 만 말해");
  await page.keyboard.press("Enter");
  check("sending the corrected text gets an answer", !!(await until(async () => (await view.locator(".ag-text").allInnerTexts()).some((text) => text.includes("고쳐 보낸 글을 받았습니다")))));
  await idle(id);
  await input.fill("1부터 400까지 세어 줘");
  await page.keyboard.press("Enter");
  await until(async () => (await view.locator(".ag-text").last().innerText()).includes("3 4"));
  await page.keyboard.press("Escape");
  await sleep(600);
  check("Esc after an answer only stops it", (await input.inputValue()) === "" && !!(await idle(id)), await input.inputValue());

  await input.click();
  await page.keyboard.type("@");
  const first = view.locator(".ag-completion-row").first();
  await first.waitFor();
  await until(async () => (await first.innerText()).includes("스냅샷"));
  check("@ puts the newest downloads on top", /날씨 표 스냅샷\.xlsx[\s\S]*다운로드 · 방금/.test(await first.innerText()) && !(await view.locator(".ag-completion").innerText()).includes("받는중"), await view.locator(".ag-completion").innerText());
  await page.screenshot({ path: join(shots, "2-downloaded-file.png") });
  await page.keyboard.press("Enter");
  check("choosing a name with spaces inserts its whole path", (await input.inputValue()) === `@"${join(downloads, "날씨 표 스냅샷.xlsx")}" `, await input.inputValue());
  await input.fill("");
  await page.keyboard.type("@hell");
  await until(async () => (await view.locator(".ag-completion-row").allInnerTexts()).join().includes("hello.txt"));
  check("files in the working folder show as before", (await view.locator(".ag-completion-row").allInnerTexts()).join().includes("hello.txt"));
  await page.keyboard.press("Escape");
  await input.fill("");

  const pill = view.locator(".ag-pr");
  check("without anything to open there is no place for it", (await pill.count()) === 0);
  await input.fill("'PR 은 https://github.com/example/todo-api/pull/12 입니다. 화면은 http://localhost:3000/list 에서 보고 정리한 글은 `비교 결과.md` 에 있습니다.' 만 말해");
  await page.keyboard.press("Enter");
  await pill.waitFor();
  check("new things gather in one pill at the top", (await pill.innerText()).trim() === "비교 결과.md 외 2", await pill.innerText());
  await idle(id);
  await pill.click();
  const rows = view.locator(".ag-picker .ag-choice");
  await rows.first().waitFor();
  check("three rows, newest first", (await view.locator(".ag-picker .ag-choice-label").allInnerTexts()).join("|") === "비교 결과.md|localhost:3000/list|todo-api PR #12", await rows.allInnerTexts());
  await page.screenshot({ path: join(shots, "3-open-list.png") });
  await page.keyboard.type("pr #");
  await page.keyboard.press("Enter");
  check("found and opened the pull request with Enter", !!(await until(async () => (await app.evaluate(() => globalThis.opened)).includes("https://github.com/example/todo-api/pull/12"), 3000)), await app.evaluate(() => globalThis.opened));
  await input.fill("/open");
  await page.keyboard.press("Enter");
  await rows.first().waitFor();
  await page.keyboard.press("Enter");
  check("/open works too, and documents open in Handler", !!(await until(async () => (await view.innerText()).includes("차이 0건"), 4000)));
  await page.keyboard.press("Escape");

  check("no window errors", errors.length === 0, errors.slice(0, 3));
} catch (error) {
  check("the test ran to its end", false, String(error?.message ?? error).split("\n").slice(0, 3).join(" "));
  await (await app.firstWindow()).screenshot({ path: join(env.configDir, "fail.png") }).catch(() => undefined);
} finally {
  mock.close();
  const left = await env.stop();
  if (left.length > 0) console.log(`ended leftover PID ${left.join(", ")}`);
}
console.log(failed === 0 ? "ok" : `failed ${failed}`);
process.exit(failed === 0 ? 0 : 1);
