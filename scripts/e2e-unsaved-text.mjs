import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { testEnv } from "./test-env.mjs";

const env = await testEnv("dev-keep");
const { requestOnce } = env;
const work = env.work("work");
const lines = (count) => Array.from({ length: count }, (_, i) => `줄 ${i + 1}`).join("\n") + "\n";
for (const name of ["one.txt", "two.txt", "three.txt"]) writeFileSync(join(work, name), lines(12));
execFileSync("git", ["init", "-q", work]);
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${!ok && detail ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
};
const until = async (test, ms = 6000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const value = await test();
    if (value) return value;
  }
  return null;
};

const app = await env.launch();
await app.evaluate(({ app: electronApp, BrowserWindow }) => {
  electronApp.setActivationPolicy("accessory");
  for (const window of BrowserWindow.getAllWindows()) window.blur();
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForSelector(".sidebar-dashboard", { timeout: 20_000 });
  const pref = (key) => page.evaluate((key) => window.handler.readPref(key), key);
  const textIn = (box) => page.evaluate((box) => [...document.querySelectorAll(`${box} .hx-editor-line`)].filter((row) => row.offsetParent !== null).map((row) => row.textContent).join("\n"), box);
  const openSide = async () => {
    const paneId = (await requestOnce("session.snapshot")).snapshot.focused_pane_id;
    await requestOnce("side.open", { pane_id: paneId, view: "folder", focus: true });
  };
  const openFile = async (name) => {
    await page.locator(".hx-row:visible", { hasText: name }).first().click();
    await page.waitForSelector(`.hx-editor-area[aria-label$="${name}"]:visible`);
  };
  const typeAtEnd = async (box, line, text) => {
    await page.locator(`${box} .hx-editor-line:visible`).nth(line).click();
    await page.keyboard.press("Meta+ArrowRight");
    await page.keyboard.type(text);
  };

  await requestOnce("workspace.create", { cwd: work, label: "하나", focus: true });
  const firstTab = (await requestOnce("session.snapshot")).snapshot.focused_tab_id;
  await openSide();

  await openFile("one.txt");
  await typeAtEnd("#panes", 0, " 먼저 쓴 글");
  writeFileSync(join(work, "one.txt"), lines(12).replace("줄 12\n", "줄 12 남이 고침\n"));
  await page.keyboard.press("Meta+s");
  const merge = page.locator("#panes button:visible", { hasText: "둘을 합치기" });
  await merge.waitFor();
  await typeAtEnd("#panes", 4, " 나중에 쓴 글");
  await merge.click();
  await until(async () => (await textIn("#panes")).includes("남이 고침"));
  const merged = await textIn("#panes");
  check("file: text written after the conflict notice stays in the merge", ["먼저 쓴 글", "나중에 쓴 글", "남이 고침"].every((part) => merged.includes(part)), merged);
  await page.keyboard.press("Meta+s");
  check("file: the merged text is saved", !!(await until(() => ["먼저 쓴 글", "나중에 쓴 글", "남이 고침"].every((part) => readFileSync(join(work, "one.txt"), "utf8").includes(part)))), readFileSync(join(work, "one.txt"), "utf8"));

  const draftKey = `handler.fileDraft ${join(work, "two.txt")}`;
  await openFile("two.txt");
  await requestOnce("workspace.create", { cwd: work, label: "둘", focus: true });
  await openSide();
  await openFile("two.txt");
  await typeAtEnd("#panes", 2, " 둘째 탭에서 쓰는 글");
  check("file: the draft is kept", !!(await until(async () => (await pref(draftKey))?.includes("둘째 탭에서 쓰는 글"))), await pref(draftKey));
  await requestOnce("tab.focus", { tab_id: firstTab });
  await page.waitForFunction(() => [...document.querySelectorAll('.hx-editor-area[aria-label$="two.txt"]')].some((area) => area.offsetParent !== null && !area.textContent.includes("둘째 탭에서")));
  await openFile("three.txt");
  await sleep(500);
  check("file: another tab without edits doesn't delete the draft", !!(await pref(draftKey))?.includes("둘째 탭에서 쓰는 글"), await pref(draftKey));

  await openFile("three.txt");
  await typeAtEnd("#panes", 1, " 잠기기 전에 쓴 글");
  const lockedKey = `handler.fileDraft ${join(work, "three.txt")}`;
  await until(async () => (await pref(lockedKey))?.includes("잠기기 전에"));
  await openFile("one.txt");
  writeFileSync(join(work, "three.txt"), "가\r\n나\n");
  await openFile("three.txt");
  await sleep(500);
  check("file: the draft stays when the file becomes read-only", !!(await pref(lockedKey))?.includes("잠기기 전에 쓴 글"), await pref(lockedKey));
  check("no window errors", errors.length === 0, errors.slice(0, 3));
} catch (error) {
  failed += 1;
  console.log(String(error).slice(0, 600));
  await (await app.firstWindow()).screenshot({ path: join(env.configDir, "fail.png") }).catch(() => undefined);
} finally {
  const left = await env.stop();
  if (left.length > 0) console.log(`ended leftover PID ${left.join(", ")}`);
}
console.log(failed === 0 ? "ok" : `failed ${failed}`);
process.exit(failed === 0 ? 0 : 1);
