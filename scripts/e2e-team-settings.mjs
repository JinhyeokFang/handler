import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("dev-team");
writeFileSync(join(env.configDir, "config.toml"), 'onboarding = false\n[session]\nnew_agent_permission_mode = "auto"\n');
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
const { requestOnce } = env;
const work = env.work("work");
const folder = env.work("team-folder");
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${detail ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
};
const until = async (test, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await test();
    if (value) return value;
    await sleep(150);
  }
  return null;
};
const shot = (page, name) => page.screenshot({ path: join(shotRoot, `handler-dev-team-${name}.png`) });

let app = await env.launch();
let page = await app.firstWindow();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.waitForSelector(".pane .xterm-screen", { timeout: 20_000 });
const first = await requestOnce("workspace.create", { cwd: work, label: "날씨 앱", focus: true });
const one = first.workspace.workspace_id;
const two = (await requestOnce("workspace.create", { cwd: work, label: "할 일 앱", focus: false })).workspace.workspace_id;
const settings = async (id) => (await requestOnce("workspace.get", { workspace_id: id })).workspace.settings ?? {};
const click = (label) => page.locator(`.st-panel [aria-label="${label}"]`).first();

try {
  await page.locator(`.pane[data-pane-id="${first.root_pane.pane_id}"] .xterm-screen`).click();
  await page.keyboard.press("Control+b");
  await page.keyboard.press("s");
  await page.waitForSelector(".st-panel");
  await page.locator('.st-nav-item[data-page="team"]').click();
  check("the Workspace page of the settings opens the current workspace", (await click("워크스페이스 이름").inputValue()) === "날씨 앱");

  await click("빨강").click();
  check("choosing a color saves it", !!(await until(async () => (await settings(one)).color === "red")));
  await click("워크스페이스 아이콘").fill("🌧");
  await click("워크스페이스 아이콘").press("Tab");
  check("the icon is saved", !!(await until(async () => (await settings(one)).icon === "🌧")));
  await click("워크스페이스 권한 모드").selectOption("acceptEdits");
  check("the permission mode is saved", !!(await until(async () => (await settings(one)).permission_mode === "acceptEdits")));
  await click("워크스페이스 모델").fill("haiku");
  await click("워크스페이스 모델").press("Tab");
  check("the model is saved", !!(await until(async () => (await settings(one)).model === "haiku")));
  await click("워크스페이스 지침").fill("TEAM-RULE-7 todo-api 만 고친다");
  await click("워크스페이스 이름").click();
  check("the instructions are saved", !!(await until(async () => (await settings(one)).instructions?.startsWith("TEAM-RULE-7"))));
  await click("이 워크스페이스 알림 끄기").click();
  check("muting is saved", !!(await until(async () => (await settings(one)).muted === true)));
  await shot(page, "settings");
  check("the other workspace has no settings", Object.keys(await settings(two)).length === 0, await settings(two));
  await page.keyboard.press("Escape");
  await page.waitForSelector(".st-panel", { state: "detached" });

  const side = await page.evaluate(() => [...document.querySelectorAll("#sidebar *")].filter((el) => el.style?.getPropertyValue("--team-color")).map((el) => [el.textContent.trim().slice(0, 20), el.style.getPropertyValue("--team-color")]));
  check("only this workspace has a color and icon in the sidebar", side.length === 1 && side[0][0].includes("🌧") && side[0][0].includes("날씨 앱"), side);

  await requestOnce("workspace.update_settings", { workspace_id: one, settings: { cwd: folder } });
  const tab = await requestOnce("tab.create", { workspace_id: one, focus: false });
  const root = tab.root_pane ?? (await requestOnce("session.snapshot")).snapshot.panes.find((pane) => pane.tab_id === tab.tab.tab_id);
  check("a new tab opens in the workspace folder", root.cwd === folder, root.cwd);

  const open = async (extra) => {
    const id = (await requestOnce("agent.ui.open", { placement: "tab", cwd: work, focus: false, ...extra })).pane.pane_id;
    const state = await until(async () => {
      const now = (await requestOnce("agent.ui.history", { pane_id: id })).state;
      if (now.trust_required) await requestOnce("agent.ui.trust", { pane_id: id, accept: true }).catch(() => null);
      return now.status === "idle" ? now : null;
    }, 30_000);
    return { id, state };
  };
  const mine = await open({ workspace_id: one });
  check("a new Claude pane starts in the workspace's permission mode", mine.state?.permission_mode === "acceptEdits", mine.state?.permission_mode);
  await requestOnce("agent.ui.send", { pane_id: mine.id, text: "팀 확인 하나" });
  const sent = await until(() => mock.requests.find((request) => request.main && request.raw.includes("팀 확인 하나")), 30_000);
  check("workspace instructions go into the system text", !!sent?.raw.includes("TEAM-RULE-7"));
  check("the workspace model is used", /"model":"[^"]*haiku/.test(sent?.raw ?? ""), /"model":"([^"]*)"/.exec(sent?.raw ?? "")?.[1]);

  const other = await open({ workspace_id: two });
  check("the other workspace starts in the app's permission mode", other.state?.permission_mode === "auto", other.state?.permission_mode);
  await requestOnce("agent.ui.send", { pane_id: other.id, text: "팀 확인 둘" });
  const plain = await until(() => mock.requests.find((request) => request.main && request.raw.includes("팀 확인 둘")), 30_000);
  check("the instructions don't go to the other workspace", !!plain && !plain.raw.includes("TEAM-RULE-7"));

  await app.close();
  await requestOnce("server.stop").catch(() => undefined);
  await sleep(1000);
  app = await env.launch();
  page = await app.firstWindow();
  await page.waitForSelector("#sidebar");
  const kept = await until(async () => {
    const now = await settings(one).catch(() => null);
    return now?.color ? now : null;
  });
  check("workspace settings stay after a restart", kept?.color === "red" && kept.muted === true && kept.cwd === folder && kept.instructions?.startsWith("TEAM-RULE-7"), kept);
  await requestOnce("workspace.focus", { workspace_id: one });
  await sleep(800);
  await shot(page, "sidebar");
  check("no window errors", errors.length === 0, errors.slice(0, 3));
} catch (error) {
  check("ran to the end", false, String(error?.message ?? error).slice(0, 1500));
  await shot(page, "fail").catch(() => undefined);
}
await env.stop();
mock.close();
process.exit(failed > 0 ? 1 : 0);
