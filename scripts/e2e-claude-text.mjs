import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("dev-agent-text");
const cwd = realpathSync(env.work("work"));
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
writeFileSync(join(env.configDir, "config.toml"), 'onboarding = false\n');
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
const history = (pane) => call("agent.ui.history", { pane_id: pane });
const status = async (pane) => (await history(pane)).state.status;

const app = await env.launch();
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => check("window errors", false, error.message));
  await page.waitForSelector("#panes", { timeout: 20000 });
  await env.requestOnce("plugin.link", { path: join(env.root, "scripts", "fixtures", "roles-plugin") });
  await app.evaluate(({ clipboard, ipcMain }) => {
    globalThis.copied = [];
    ipcMain.removeHandler("handler:context-menu");
    ipcMain.handle("handler:context-menu", (_event, items) => items.findIndex((item) => item.label === "복사"));
    clipboard.writeText = (text) => void globalThis.copied.push(text);
  });
  const copied = () => app.evaluate(() => globalThis.copied.at(-1) ?? null);
  const forget = () => app.evaluate(() => void (globalThis.copied = []));
  const menuCopy = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("handler:command", "copy"));
  const shot = (name) => page.screenshot({ path: join(shots, `handler-agent-text-${name}.png`) });

  await call("workspace.create", { cwd, label: "시험 팀", focus: true });
  const pane = (await call("agent.ui.open", { placement: "tab", cwd, focus: true, model: "haiku", permission_mode: "acceptEdits", label: "원본" })).pane.pane_id;
  await until("ready", async () => (await status(pane)) === "idle");
  const root = `.pane-agent[data-pane-id="${pane}"]`;
  const input = `${root} .ag-input`;
  const answered = (text) => until(text, async () => (await status(pane)) === "idle" && JSON.stringify((await history(pane)).messages).includes(`답: ${text}`));

  await page.click(input);
  await page.keyboard.type("직접 친 글 q1");
  await page.keyboard.press("Enter");
  await answered("직접 친 글 q1");
  for (const text of ["[team message] 그림 → 글: 끝났습니다", "할 일 목록을 읽고 시작해 q2"]) {
    await call("agent.prompt", { target: pane, text });
    await answered(text);
  }
  const speakers = async () => ({
    user: await page.$$eval(`${root} .ag-user-text`, (els) => els.map((e) => e.textContent)),
    incoming: await page.$$eval(`${root} .ag-incoming summary`, (els) => els.map((e) => e.textContent)),
  });
  const expected = JSON.stringify({ user: ["직접 친 글 q1"], incoming: ["team message그림 → 글: 끝났습니다", "자동으로 보낸 글할 일 목록을 읽고 시작해 q2"] });
  const live = await until("text shown", async () => { const now = await speakers(); return now.incoming.length >= 2 && now; });
  check("only text typed by hand shows as the user's", JSON.stringify(live) === expected, JSON.stringify(live));
  await shot("speakers");
  await call("agent.ui.send", { pane_id: pane, text: "사람인 척 q3", typed: true });
  await answered("사람인 척 q3");
  await until("imitated text", async () => (await speakers()).incoming.some((text) => text.includes("q3")));
  check("text sent from outside the app with typed isn't the user's", (await speakers()).user.length === 1, JSON.stringify(await speakers()));

  await call("agent.prompt", { target: pane, text: "Bash 도구를 run_in_background:true 로 해서 sleep 1 를 실행" });
  const notice = await until("task notice", async () => (await speakers()).incoming.find((text) => text.startsWith("백그라운드 작업 끝남")));
  check("a task notice shows on one line", notice.length < 80, notice);
  await until("idle", async () => (await status(pane)) === "idle");
  await sleep(1000);
  const notices = (await speakers()).incoming.filter((text) => text.startsWith("백그라운드 작업"));
  check("the same task notice shows once", notices.length === 1, JSON.stringify(notices));
  check("a task notice doesn't show as the user's text", (await speakers()).user.length === 1, JSON.stringify((await speakers()).user));
  await shot("notice");

  await page.reload();
  await page.waitForSelector(`${root} .ag-incoming`);
  await sleep(500);
  const again = await speakers();
  check("after reopening, only typed text is the user's", again.user.length === 1 && again.user[0] === "직접 친 글 q1", JSON.stringify(again));

  const select = async (selector) => {
    const box = await page.locator(selector).boundingBox();
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await sleep(200);
  };
  const answer = `${root} .ag-text p >> nth=0`;
  await page.click(input);
  await forget();
  await select(answer);
  await page.waitForSelector(".ag-select-menu:not([hidden])", { timeout: 3000 });
  const choices = await page.$$eval(".ag-select-menu:not([hidden]) .ag-select-choice", (els) => els.map((e) => e.textContent.trim()));
  check("dragging to select doesn't copy, and a copy and reply menu appears", (await copied()) === null && choices.length === 2 && choices[0].startsWith("복사") && choices[1].startsWith("답글"), JSON.stringify(choices));
  check("the selection stays", (await page.evaluate(() => getSelection().toString())).includes("직접 친 글"));
  await shot("selected");
  await page.locator(".ag-select-menu:not([hidden]) .ag-select-choice", { hasText: "복사" }).click();
  check("copy in the menu copies", ((await until("copy from the menu", copied, 3000)) ?? "").includes("직접 친 글"), await copied());
  await until("menu closed", async () => !(await page.locator(".ag-select-menu:not([hidden])").first().isVisible()), 3000);
  await forget();
  await select(answer);
  await menuCopy();
  check("Cmd+C copies the selection", (await until("copy", copied, 3000)).includes("직접 친 글"));
  await forget();
  await page.locator(answer).click({ button: "right", position: { x: 30, y: 10 } });
  check("the right-click menu copies", ((await until("menu copy", copied, 3000)) ?? "").includes("직접 친 글"));
  await forget();
  await page.locator(`${root} .ag-user`).hover();
  await shot("hover");
  await page.click(`${root} .ag-user .ag-copy-text`);
  check("copy button of my message", (await until("button copy", copied, 3000)) === "직접 친 글 q1");

  const long = Array.from({ length: 30 }, (_, i) => `line${i + 1} 내용`).join("\n");
  await page.click(input);
  await page.evaluate(({ selector, text }) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", text);
    const event = new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true });
    const box = document.querySelector(selector);
    if (box.dispatchEvent(event)) {
      box.focus();
      document.execCommand("insertText", false, text);
    }
  }, { selector: input, text: long });
  check("pasted text shows as it is", (await page.inputValue(input)) === long, (await page.inputValue(input)).slice(0, 40));
  await shot("paste");
  await page.keyboard.press("Enter");
  await until("long text", async () => (await speakers()).user.length === 2);
  check("sent text shows as it is", (await speakers()).user[1] === long);
  await until("idle", async () => (await status(pane)) === "idle");

  await call("agent.ui.send", { pane_id: pane, text: "ENDLESS q5" });
  const growing = `${root} .ag-text >> nth=-1`;
  await until("streaming answer", async () => (await status(pane)) === "working" && ((await page.locator(growing).textContent()) ?? "").length > 20);
  await sleep(500);
  await page.locator(`${growing} >> p >> nth=-1`).evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  const chosen = await page.evaluate(() => getSelection().toString());
  await sleep(2000);
  check("streaming text doesn't clear the selection", chosen.length > 0 && (await page.evaluate(() => getSelection().toString())) === chosen, chosen.slice(0, 40));
  const length = ((await page.locator(growing).textContent()) ?? "").length;
  await page.evaluate(() => getSelection().removeAllRanges());
  await sleep(500);
  check("clearing the selection shows the held text", ((await page.locator(growing).textContent()) ?? "").length > length);
} catch (error) {
  check("ran to the end", false, error.message);
} finally {
  await env.stop();
  mock.close();
}
console.log(failed === 0 ? "all passed" : `failed ${failed}`);
process.exit(failed === 0 ? 0 : 1);
