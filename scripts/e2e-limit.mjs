import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("dev-limit");
const mock = await startMockAnthropic();
delete process.env.ANTHROPIC_API_KEY;
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, CLAUDE_CODE_OAUTH_TOKEN: "test-only", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
const { requestOnce } = env;
const work = env.work("work");
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [work]: { hasTrustDialogAccepted: true } } }));
writeFileSync(join(env.configDir, "config.toml"), "onboarding = false\n[session]\ncontinue_team_after_limit = true\n");
const shots = join(shotRoot, "limit");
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
  globalThis.told = [];
  ipcMain.on("handler:notification-record", (_event, title, body) => globalThis.told.push(`${title} | ${body}`));
  electronApp.setActivationPolicy("accessory");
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
  const send = (id, text) => requestOnce("agent.ui.send", { pane_id: id, text, images: [] });
  const open = async (label, tab, workspaceId) => {
    const made = await requestOnce("agent.ui.open", { placement: workspaceId ? "tab" : "workspace", workspace_id: workspaceId, cwd: work, model: "haiku", focus: false, permission_mode: "default" });
    if (!workspaceId) await requestOnce("workspace.rename", { workspace_id: made.pane.workspace_id, label });
    await requestOnce("tab.rename", { tab_id: made.pane.tab_id, label: tab });
    return made.pane;
  };
  const lead = await open("할 일 앱", "lead");
  const worker = await open(null, "w:비알림", lead.workspace_id);
  const weekly = await open("날씨 앱", "lead");
  const finished = await open("메모 앱", "lead");
  const all = [lead, worker, weekly, finished].map((item) => item.pane_id);
  check("four panes ready", !!(await until(async () => (await Promise.all(all.map(pane))).every((item) => ["idle", "done"].includes(item?.agent_status)), 40_000)));

  mock.limits.set("LIMIT5", Math.floor(Date.now() / 1000) + 5400);
  mock.limits.set("LIMITWEEK", Math.floor(Date.now() / 1000) + 3 * 86_400);
  await requestOnce("pane.focus", { pane_id: lead.pane_id });
  await send(lead.pane_id, "'할 일 정렬을 고치고 시험을 돌렸습니다.' 만 말해");
  await send(finished.pane_id, "'메모 목록을 만들었습니다.' 만 말해");
  await send(worker.pane_id, "LIMIT5 할 일 화면을 고쳐 줘");
  await send(weekly.pane_id, "LIMITWEEK 도시 이름을 맞춰 줘");
  check("limit values on the two stopped panes", !!(await until(async () => (await pane(worker.pane_id)).agent_limit?.kind === "five_hour" && (await pane(weekly.pane_id)).agent_limit?.kind === "seven_day")));
  await sleep(2500);
  const box = (id) => page.locator(`.pane-agent[data-pane-id="${id}"]`);
  const line = box(worker.pane_id).locator(".ag-limit");

  const teams = await page.locator(".workspace-item:has(.status-limit)").allInnerTexts();
  const marks = await page.locator(".workspace-item .status-limit").evaluateAll((items) => items.map((item) => item.title));
  check("workspace list: only the two stopped ones are marked", teams.length === 2 && teams[0].includes("할 일 앱") && teams[1].includes("날씨 앱") && marks.every((mark) => mark === "한도로 멈춤"), { teams, marks });
  check("tabs: only stopped tabs are marked", (await page.locator(".tab-item .status-limit").count()) === 1 && (await page.locator(".tab-item:has(.status-limit)").innerText()).includes("비알림"));
  const told = await app.evaluate(() => globalThis.told);
  check("notification: a stopped pane isn't announced as finished", told.some((t) => t.includes("한도로 멈췄습니다") && t.includes("주간 한도")) && !told.some((t) => t.includes("일을 끝냈습니다") && t.includes("날씨 앱")), told);

  await page.keyboard.press("Meta+0");
  await page.waitForSelector("#dash-view:not(.hidden) .dash-member");
  const rows = await page.locator(".dash-teams .dash-member").allInnerTexts();
  check("dashboard: limit and time on the two stopped rows", rows.filter((t) => /한도를 다 썼습니다 · .*초기화[\s\S]*한도로 멈춤/.test(t)).length === 2, rows);
  await page.screenshot({ path: join(shots, "1-dashboard.png") });
  await page.keyboard.press("Meta+0");

  await requestOnce("pane.focus", { pane_id: weekly.pane_id });
  await box(weekly.pane_id).locator(".ag-limit button").waitFor();
  const week = await box(weekly.pane_id).locator(".ag-limit").innerText();
  check("weekly limit: date and time", /^주간 한도를 다 썼습니다 · \d+월 \d+일\(.\) 오[전후] .+에 초기화\s+풀리면 이어서 하기$/.test(week), week);
  await page.screenshot({ path: join(shots, "2-weekly.png") });

  await requestOnce("pane.focus", { pane_id: worker.pane_id });
  await line.locator("button").waitFor();
  check("5-hour limit: one line, one button, no English original", (await line.count()) === 1 && /^5시간 한도를 다 썼습니다 · .+에 초기화 · 풀리면 이어서 합니다\s+이어서 하기 취소$/.test(await line.innerText()) && !(await box(worker.pane_id).innerText()).includes("hit your"), await line.innerText());
  await page.screenshot({ path: join(shots, "3-stopped.png") });
  check("a member pane is planned without a click", (await pane(worker.pane_id)).agent_limit.resume === true);
  check("a weekly limit isn't planned by itself", (await pane(weekly.pane_id)).agent_limit.resume === false);
  await line.locator("button").click();
  await until(async () => (await line.locator("button").innerText()) === "continue after the reset", 4000);
  check("a click cancels it", (await pane(worker.pane_id)).agent_limit.resume === false && !(await line.innerText()).includes("풀리면 이어서 합니다"), await line.innerText());
  await page.screenshot({ path: join(shots, "4-canceled.png") });
  await line.locator("button").click();
  await until(async () => (await line.locator("button").innerText()) === "cancel continuing", 4000);
  check("another click plans it again", (await pane(worker.pane_id)).agent_limit.resume === true && (await line.innerText()).includes("풀리면 이어서 합니다"), await line.innerText());

  mock.limits.set("LIMIT5", Math.floor(Date.now() / 1000) - 26);
  const input = box(worker.pane_id).locator("textarea").first();
  await input.click();
  await input.pressSequentially("LIMIT5 다시 해 줘");
  await page.keyboard.press("Enter");
  await until(async () => (await line.count()) === 2, 8000);
  await until(async () => (await pane(worker.pane_id)).agent_limit, 5000);
  check("a message cancels the plan, and the button stays only on the last line", (await pane(worker.pane_id)).agent_limit?.resume === false && (await line.locator("button").count()) === 1 && (await line.nth(1).locator("button").innerText()) === "풀리면 이어서 하기");
  const count = mock.requests.length;
  await sleep(11_000);
  check("without a click nothing is sent after the reset", mock.requests.length === count);
  mock.limits.clear();
  await line.nth(1).locator("button").click();
  check("with a click it continues and the mark goes away", !!(await until(async () => (await box(worker.pane_id).innerText()).includes("한도가 초기화됐습니다") && !(await pane(worker.pane_id)).agent_limit && (await pane(worker.pane_id)).agent_status !== "working", 12_000)));
  await sleep(1000);
  check("the button and tab mark go away too", (await line.locator("button").count()) === 0 && (await page.locator(".tab-item .status-limit").count()) === 0);
  await page.screenshot({ path: join(shots, "5-continued.png") });
  await page.keyboard.press("Meta+0");
  check("no window errors", errors.length === 0, errors);
} finally {
  await env.stop();
  mock.close();
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
