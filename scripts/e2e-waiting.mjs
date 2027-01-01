import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("dev-waiting");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
const { requestOnce } = env;
const work = env.work("work");
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [work]: { hasTrustDialogAccepted: true } } }));
const shots = join(shotRoot, "waiting");
mkdirSync(shots, { recursive: true });
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${detail ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
};
const until = async (test, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const value = await test();
    if (value) return value;
  }
  return null;
};

const app = await env.launch();
await app.evaluate(({ app: electronApp, BrowserWindow, ipcMain }) => {
  ipcMain.on("handler:notification-record", (_event, title, body) => globalThis.told.push(`${title} | ${body}`));
  electronApp.setActivationPolicy("accessory");
  globalThis.badges = [];
  globalThis.told = [];
  electronApp.dock.setBadge = (text) => globalThis.badges.push(text);
  for (const window of BrowserWindow.getAllWindows()) window.blur();
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForSelector(".sidebar-dashboard", { timeout: 20_000 });
  await requestOnce("plugin.link", { path: join(env.root, "scripts", "fixtures", "roles-plugin") });
  const pane = async (id) => (await requestOnce("session.snapshot")).snapshot.panes.find((item) => item.pane_id === id);
  const send = (id, text, typed = true) => requestOnce("agent.ui.send", { pane_id: id, text, images: [], typed });
  const idle = (id, ms) => until(async () => ["idle", "done"].includes((await pane(id))?.agent_status), ms);
  const open = async (label, tab, workspaceId) => {
    const made = await requestOnce("agent.ui.open", { placement: workspaceId ? "tab" : "workspace", workspace_id: workspaceId, cwd: work, model: "haiku", focus: false, permission_mode: "default" });
    if (!workspaceId) await requestOnce("workspace.rename", { workspace_id: made.pane.workspace_id, label });
    if (tab) await requestOnce("tab.rename", { tab_id: made.pane.tab_id, label: tab });
    return made.pane;
  };
  const lead = await open("할 일 앱", "lead");
  const worker = await open(null, "w:그림", lead.workspace_id);
  const chooser = await open("사진 앱", null);
  const approval = await open("날씨 앱", null);
  const busy = await open("메모 앱", "w:글");
  const lone = await open("달력 앱", null);
  const all = [lead, worker, chooser, approval, busy, lone].map((item) => item.pane_id);
  check("six panes ready", !!(await until(async () => (await Promise.all(all.map(pane))).every((item) => ["idle", "done"].includes(item?.agent_status)), 40_000)));
  const showDash = async () => {
    if ((await page.locator("#dash-view:not(.hidden)").count()) === 0) await page.keyboard.press("Meta+0");
    await page.waitForSelector("#dash-view:not(.hidden)", { timeout: 5000 });
  };
  const rows = () => page.locator(".dash-need");
  const texts = () => rows().allInnerTexts();

  await page.click(".sidebar-dashboard");
  await page.waitForSelector(".dash-teams .dash-member", { timeout: 8000 });
  check("with nothing waiting there is no place for it", (await page.locator(".dash-needs").boundingBox()) === null && (await page.locator(".sidebar-dashboard-count").count()) === 0);
  await page.screenshot({ path: join(shots, "1-none.png") });

  await send(lead.pane_id, "1부터 1500까지 세어 줘");
  await until(async () => (await pane(lead.pane_id)).agent_status === "working", 5000);
  await idle(lead.pane_id, 20_000);
  for (const seconds of [5, 9]) {
    await send(lead.pane_id, `Bash 도구를 run_in_background:true 로 해서 sleep ${seconds} 를 실행`);
    await until(async () => (await pane(lead.pane_id)).agent_status === "blocked" || (await pane(lead.pane_id)).agent_background, 5000);
    if ((await pane(lead.pane_id)).agent_status === "blocked") {
      await requestOnce("pane.focus", { pane_id: lead.pane_id });
      await page.keyboard.press("Enter");
    }
    await sleep(600);
  }
  const question = "할 일 정렬을 고쳤고 시험 12개가 통과했습니다. 이대로 커밋하고 develop 으로 PR을 올릴까요?";
  await send(lead.pane_id, `'${question}' 만 말해`);
  await send(worker.pane_id, "'이 이름으로 정할까요?' 만 말해");
  await send(chooser.pane_id, "AskUserQuestion 도구로 좋아하는 색을 물어봐");
  await send(approval.pane_id, "Bash 도구로 touch made.txt 를 실행해");
  await send(lone.pane_id, "'날씨 화면에 새 아이콘을 넣었습니다. 바탕에 쓸 색을 골라 주세요.' 만 말해");
  await send(busy.pane_id, "Bash 도구로 sleep 90 를 실행해");
  await until(async () => (await pane(busy.pane_id)).agent_status === "blocked", 8000);
  await requestOnce("pane.focus", { pane_id: busy.pane_id });
  await sleep(500);
  await page.keyboard.press("Enter");
  await until(async () => (await pane(busy.pane_id)).agent_status === "working", 5000);
  check("the daemon finds a member's question too", !!(await until(async () => (await pane(worker.pane_id)).agent_asks?.length, 8000)));
  await sleep(9000);

  await showDash();
  await until(async () => (await rows().count()) === 4, 8000);
  const listed = await texts();
  check("four rows: two questions, a choice, an approval", listed.length === 4 && listed.some((t) => t.includes("PR을 올릴까요?")) && listed.some((t) => t.includes("좋아하는 색")) && listed.some((t) => t.includes("Bash 승인: touch made.txt")) && listed.some((t) => t.includes("쓸 색을 골라 주세요")), listed);
  check("a member tab's question isn't listed", !listed.some((t) => t.includes("이 이름으로")));
  check("the sidebar number matches the list", (await page.textContent(".sidebar-dashboard-count")) === "4");
  check("a working row shows the step a plugin reported and the time since the start", /matching the file format[\s\S]*작업 중[\s\S]*4[23]분째/.test(await page.locator(".dash-teams").innerText()), await page.locator(`[data-key="pane:${busy.pane_id}"]`).innerText());
  check("the Dock number matches the list", (await app.evaluate(() => globalThis.badges.at(-1))) === "4", await app.evaluate(() => globalThis.badges));
  const told = await app.evaluate(() => globalThis.told);
  check("a lead that asked in text is announced as waiting for an answer", told.some((line) => line.includes("답을 기다립니다") && line.includes("쓸 색을 골라 주세요")), told);
  check("a member that asks is announced as finished, as before", told.some((line) => line.includes("일을 끝냈습니다") && line.includes("w:그림")) && !told.some((line) => line.includes("답을 기다립니다") && line.includes("w:그림")), told.filter((line) => line.includes("w:그림")));
  await page.screenshot({ path: join(shots, "2-list.png") });
  check("an approval row doesn't unfold", (await page.locator(`[data-key^="item:need:${approval.pane_id}"] .icon-button[aria-expanded]`).count()) === 0 && (await page.locator(`[data-key^="item:need:${chooser.pane_id}"] .icon-button[aria-expanded]`).count()) === 0);

  const item = page.locator(`[data-key^="item:need:${lead.pane_id}:"]`);
  await item.locator(".icon-button[aria-expanded]").click();
  const input = item.locator(".dash-need-reply");
  check("unfolding shows the whole paragraph and an input box with the cursor", (await item.locator(".dash-need-full").innerText()).includes("시험 12개가 통과했습니다") && (await input.evaluate((node) => node === document.activeElement)));
  await input.pressSequentially("네, 올려 주세요.");
  await page.keyboard.press("Shift+Enter");
  await input.pressSequentially("제목은 짧게요.");
  await sleep(3500);
  check("redrawing keeps the draft and cursor", (await input.inputValue()) === "네, 올려 주세요.\n제목은 짧게요." && (await input.evaluate((node) => node === document.activeElement)));
  await page.screenshot({ path: join(shots, "3-unfolded.png") });
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  check("Enter while composing Hangul doesn't send", (await rows().count()) === 4);
  await page.keyboard.press("Escape");
  check("Esc only folds", (await item.locator(".dash-need-reply").count()) === 0 && (await page.locator("#dash-view:not(.hidden)").count()) === 1);

  await rows().filter({ hasText: "PR을 올릴까요?" }).click();
  await page.waitForSelector("#dash-view.hidden", { state: "attached", timeout: 5000 });
  const seen = await until(
    () =>
      page.evaluate(({ id, text }) => {
        const node = [...document.querySelectorAll(`.pane-agent[data-pane-id="${id}"] .ag-text, .pane[data-pane-id="${id}"] .ag-text`)].find((each) => each.textContent.includes(text));
        const box = node?.getBoundingClientRect();
        return box && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight ? { flash: node.classList.contains("ag-flash"), top: Math.round(box.top) } : null;
      }, { id: lead.pane_id, text: "PR을 올릴까요?" }),
    5000,
  );
  check("clicking a row shows and highlights the answer", !!seen?.flash, seen);
  await page.screenshot({ path: join(shots, "4-to-the-answer.png") });

  await send(lead.pane_id, "1부터 60까지 세어 줘", false);
  await until(async () => (await pane(lead.pane_id)).agent_status === "working", 5000);
  await showDash();
  check("the question stays while the pane does work another pane asked for", !!(await until(async () => (await texts()).some((t) => t.includes("PR을 올릴까요?")), 3000)) && (await pane(lead.pane_id)).agent_status === "working");
  await item.locator(".icon-button[aria-expanded]").click();
  check("a folded draft stays", (await input.inputValue()) === "네, 올려 주세요.\n제목은 짧게요.");
  await input.press("Enter");
  check("sending removes the row", !!(await until(async () => (await rows().count()) === 3, 4000)), await texts());
  const history = async () => JSON.stringify((await requestOnce("agent.ui.history", { pane_id: lead.pane_id })).messages.filter((entry) => entry.message.type === "user").slice(-3));
  const waiting = (await requestOnce("agent.ui.history", { pane_id: lead.pane_id })).state.queued ?? [];
  check("while it works, the answer waits in the queue", waiting.length === 1, JSON.stringify(waiting).slice(0, 200));
  check("when it ends, the answer arrives with a quote", !!(await until(async () => /올릴까요\?[^"]*\\n\\n네, 올려 주세요\.\\n제목은 짧게요\./.test(await history()), 20_000)), (await history()).slice(-400));

  await page.locator("#dash-view").focus();
  await page.keyboard.press("ArrowDown");
  for (let i = 0; i < 3 && !(await page.locator(`[data-key^="need:${lone.pane_id}:"].selected`).count()); i += 1) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  const loneInput = page.locator(`[data-key^="item:need:${lone.pane_id}:"] .dash-need-reply`);
  check("Space unfolds", (await loneInput.count()) === 1);
  await page.keyboard.press("Escape");

  const loneRows = () => page.locator(`[data-key^="item:need:${lone.pane_id}:"]`);
  const say = async (text, typed = false) => {
    await send(lone.pane_id, text, typed);
    await sleep(400);
    await idle(lone.pane_id, 10_000);
  };
  await say("'파일 이름은 두 가지입니다. 제목의 글꼴을 고딕으로 바꿀까요?' 만 말해");
  check("another question of the same pane makes two rows", !!(await until(async () => (await loneRows().count()) === 2, 5000)), await loneRows().allInnerTexts());
  await say("'앞서 여쭌 것이 남아 있습니다. 날씨 화면 바탕에 쓸 색을 골라 주세요.' 만 말해");
  await sleep(1500);
  const twice = await loneRows().allInnerTexts();
  check("a repeated question is one row", twice.length === 2 && twice.filter((t) => t.includes("바탕에 쓸 색")).length === 1, twice);
  check("the Dock number grows too", (await app.evaluate(() => globalThis.badges.at(-1))) === String(await rows().count()), await app.evaluate(() => globalThis.badges.at(-1)));
  await page.screenshot({ path: join(shots, "5-two-questions.png") });
  const font = loneRows().filter({ hasText: "글꼴을 고딕으로" });
  await font.locator(".icon-button[aria-expanded]").click();
  await page.locator(".dash-need-reply").pressSequentially("네. '고딕으로 바꿨습니다.' 만 말해");
  await page.locator(".dash-need-reply").press("Enter");
  await until(async () => (await loneRows().count()) === 1, 6000);
  await idle(lone.pane_id, 10_000);
  await sleep(500);
  const rest = await loneRows().allInnerTexts();
  check("answering one leaves the rest", rest.length === 1 && rest[0].includes("바탕에 쓸 색"), rest);
  await loneRows().locator(".icon-button[aria-expanded]").click();
  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get("handler:request");
    ipcMain.removeHandler("handler:request");
    ipcMain.handle("handler:request", (event, method, params) => {
      if (method === "agent.ui.send" && params.text.includes("하늘색")) throw new Error("시험으로 막음");
      return original(event, method, params);
    });
  });
  await loneInput.pressSequentially("하늘색");
  await loneInput.press("Enter");
  await page.waitForSelector(".dash-need-failure", { timeout: 4000 }).catch(() => undefined);
  check("a failure keeps the text and shows the reason", (await loneInput.inputValue()) === "하늘색" && (await page.locator(".dash-need-failure").count()) === 1, await page.locator(".dash-need-failure").innerText().catch(() => ""));
  await page.screenshot({ path: join(shots, "6-failed.png") });
  await page.keyboard.press("Escape");
  await page.evaluate(({ id }) => window.handler.request("agent.ui.send", { pane_id: id, text: "1부터 5까지 세어 줘", images: [], typed: true }), { id: lone.pane_id });
  check("a message without a quote removes them all", !!(await until(async () => (await loneRows().count()) === 0, 8000)), await loneRows().allInnerTexts());
  check("no window errors", errors.length === 0, errors.slice(0, 3));
} finally {
  mock.close();
  const left = await env.stop();
  if (left.length > 0) console.log(`ended leftover PID ${left.join(", ")}`);
}
console.log(failed === 0 ? "ok" : `failed ${failed}`);
process.exit(failed === 0 ? 0 : 1);
