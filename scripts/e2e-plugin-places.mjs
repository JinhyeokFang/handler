import { _electron as electron } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { root, shotRoot, testEnv, tmpRoot } from "./test-env.mjs";

const env = await testEnv("places", { home: join(tmpRoot, "places-home"), freshHome: true });
const { requestOnce } = env.shared;
const plugin = join(env.configDir, "sample");
mkdirSync(plugin, { recursive: true });
writeFileSync(join(env.configDir, "config.toml"), '[ui]\nlanguage = "ko"\n\n[[keys.command]]\nkey = "prefix+f9"\ntype = "plugin_action"\ncommand = "test.places.notes"\n\n[[keys.command]]\nkey = "prefix+f8"\ntype = "plugin_action"\ncommand = "handler.side.tasks"\n');
writeFileSync(join(plugin, "handler-plugin.toml"), 'id = "test.places"\nname = "자리 시험"\nversion = "1.0.0"\nmin_handler_version = "0.1.0"\n\n[app]\nscript = "app.js"\n\n[[actions]]\nid = "notes"\ntitle = "메모 열기"\ncontexts = ["workspace"]\ncommand = ["true"]\n');
writeFileSync(
  join(plugin, "app.js"),
  `import { dashboardHead, patch } from "handler-plugin://local/app.js";

export function activate(api) {
  const { h } = api.ui;
  const page = (id, text) => ({ element: h("div", { class: "places-" + id }, text), save: () => ({ id }) });
  api.registerScreen({ id: "notes", title: "메모", icon: "file", order: 20, menuBar: true, create: () => page("notes", "메모 화면") });
  api.registerScreen({ id: "days", title: "날짜", icon: "file", group: "notes", create: () => page("days", "날짜 화면") });
  api.registerScreen({ id: "book", title: "기록", icon: "file", group: "dashboard", order: 60, create: () => {
    const head = h("header", { class: "dash-header" });
    let again = 0;
    return { element: h("div", { class: "places-book" }, head, h("p", {}, "기록 화면")), render: () => patch(head, dashboardHead("test.places/book", () => void (head.dataset.again = String(++again)))), handleKey: (event) => event.key === "2" };
  } });
  api.registerScreen({ id: "leaf", title: "기록 한 장", icon: "file", group: "book", order: 61, create: () => page("leaf", "한 장") });
  api.registerAction("notes", () => api.ui.toggleScreen("notes"), { screen: true });
  api.registerAction("days", () => api.ui.toggleScreen("days"), { title: "날짜 화면", screen: true });
  let asked = 0;
  api.registerSearch({
    id: "notes", title: "메모", order: 10,
    empty: () => "메모에서 찾습니다",
    async search(query) {
      asked += 1;
      return { total: 7, indexing: asked === 1 ? 3 : null, items: [{ id: "a", title: "배포 순서", detail: "순서를 바꾸지 않는다", where: "note.md", note: "같은 뜻: 릴리즈", marks: [query, "순서"], file: { path: api.host.bridge.home + "/note.md", line: 2 } }] };
    },
    open: () => api.ui.openScreen("notes"),
  });
  api.registerSearch({ id: "late", title: "늦은 묶음", search: async () => { throw new Error("error on purpose"); }, open() {} });
  api.registerSection("dashboard", { id: "card", title: "메모 칸", order: 10, bare: true, create: ({ dashboard }) => ({
    element: h("div", { class: "places-card" }, dashboard.row("memo:1", "places-row", () => dashboard.showPanel("메모 1", api.host.bridge.home + "/note.md", h("p", { class: "places-panel" }, "본문")), "메모 1")),
  }) });
  api.registerDashboardPage({ id: "days", title: "날마다", order: 10, create: ({ dashboard }) => { let count = 0; const element = h("div", { class: "dash-page places-page" }); return { element, opened: () => void (element.textContent = "연 횟수 " + ++count) }; } });
  api.registerDashboardPage({ id: "broken", title: "깨진 쪽", create: () => { throw new Error("error on purpose"); } });
  api.registerTaskSection({ id: "memo", create: ({ tabId }) => { let pane = null; return { follow: (id) => void (pane = id), nodes: () => [h("section", { class: "tk-section places-task", dataset: { key: "memo" } }, "메모 " + (pane ? "있음" : "없음"))] }; } });
  api.registerWaiting({ id: "ask", list: () => (globalThis.placesAsk ? [{ key: "ask", paneId: null, workspaceId: null, title: "메모", text: "이대로 둘까요?", at: null }] : []) });
  api.setStatus(h("button", { class: "places-status", type: "button", onclick: () => api.ui.openDashboard("card") }, "메모 표시"));
}
`,
);
writeFileSync(join(env.home, "note.md"), "# 메모\n순서를 바꾸지 않는다\n");

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${detail ? ` (${detail})` : ""}`);
};
const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(root, "packages", "app")], env: { ...process.env } });
await app.evaluate(({ app: electronApp, BrowserWindow }) => {
  electronApp.setActivationPolicy("accessory");
  for (const window of BrowserWindow.getAllWindows()) window.blur();
});
const page = await app.firstWindow();
page.setDefaultTimeout(4000);
const errors = [];
page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
page.on("pageerror", (error) => errors.push(String(error)));
const shot = (name) => page.screenshot({ path: join(shotRoot, `places-${name}.png`) });
const menuBar = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.flatMap((item) => item.submenu?.items.map(({ label }) => label) ?? []));
const prefix = async (key) => {
  await page.keyboard.press("Control+b");
  await sleep(80);
  await page.keyboard.press(key);
  await sleep(300);
};

try {
  await page.waitForSelector(".pane .xterm-screen", { timeout: 20_000 });
  await requestOnce("plugin.link", { path: plugin });
  const menuButton = page.locator('#sidebar .sidebar-dashboard[data-key="plugin:test.places/notes"]');
  await menuButton.waitFor();
  check("the menu has only the first screen of a group", (await page.locator('#sidebar .sidebar-dashboard[data-key="plugin:test.places/days"]').count()) === 0);
  await sleep(300);
  check("the screen is in the app menu bar", (await menuBar()).includes("메모"));

  await menuButton.click();
  check("the screen opens", await page.locator(".places-notes").isVisible());
  await prefix("F9");
  check("its shortcut closes the screen when pressed again", !(await page.locator(".places-notes").isVisible()));
  await page.locator(".sidebar-search").click();
  await page.locator(".search-panel").waitFor();
  const chips = await page.locator(".search-chip").allTextContents();
  check("order of search groups", chips.indexOf("메모") < chips.indexOf("늦은 묶음") && chips.indexOf("메모") === chips.indexOf("늦은 묶음") - 2, chips.join(" "));
  await page.keyboard.type("날짜 화면");
  await page.locator(".search-row", { hasText: "날짜 화면" }).first().click();
  await page.locator(".places-days").waitFor();
  check("the menu button is on for another screen of the group", await menuButton.evaluate((element) => element.classList.contains("active")));
  await menuButton.click();
  await sleep(200);
  check("the menu button closes it", !(await page.locator(".places-days").isVisible()));
  await menuButton.click();
  check("it goes back to the screen seen last", await page.locator(".places-days").isVisible());
  await menuButton.click();

  await page.locator(".sidebar-search").click();
  await page.locator('.search-chip[data-key="plugin:test.places/notes"]').click();
  check("guide text of an empty search", (await page.locator(".search-results").textContent()).includes("메모에서 찾습니다"));
  await page.keyboard.type("배포");
  const found = page.locator(".search-row", { hasText: "배포 순서" });
  await found.waitFor();
  check("reason for the match and highlights", (await found.textContent()).includes("같은 뜻: 릴리즈") && (await found.locator("mark").count()) >= 3);
  check("number found and indexing", (await page.locator(".search-count").textContent()) === "7" && /3/.test(await page.locator('.search-status[data-key="line"]').textContent()));
  await page.locator(".search-preview .search-line.now").waitFor();
  check("file preview", (await page.locator(".search-preview .search-line.now").textContent()).includes("바꾸지 않는다"));
  await sleep(2500);
  check("the notice goes away when indexing ends", (await page.locator('.search-status[data-key="line"]').count()) === 0);
  await shot("search");
  await page.locator('.search-chip[data-key="plugin:test.places/late"]').click();
  await page.locator(".search-status", { hasText: "error on purpose" }).waitFor();
  check("a group's error shows only in that group", true);
  await page.keyboard.press("Escape");

  await page.locator(".places-status").click();
  await page.locator(".places-card").waitFor();
  check("clicking the mark goes to the pane in the dashboard", await page.locator(".places-card").isVisible());
  check("an early section stands at the top of the right column without a title", (await page.locator(".dash-side > *").first().locator(".places-card").count()) === 1 && !(await page.locator(".dash-side .plugin-section-head").first().isVisible()));
  await page.locator(".places-row").click();
  check("text opens in the next pane", (await page.locator(".dash-file .places-panel").textContent()) === "본문" && (await page.locator(".dash-file-name").textContent()) === "메모 1");
  await shot("dashboard");
  await page.keyboard.press("Escape");
  const tabs = await page.locator(".dash-tab:not(.hidden)").allTextContents();
  check("order of dashboard pages", tabs.indexOf("날마다") < tabs.indexOf("보관함") && tabs.indexOf("보관함") < tabs.indexOf("깨진 쪽"), tabs.join(" "));
  await page.locator(".dash-tab", { hasText: "날마다" }).click();
  await page.locator(".places-page", { hasText: "연 횟수 1" }).waitFor();
  await page.locator(".dash-tab", { hasText: "깨진 쪽" }).click();
  check("a page that fails while being made says so in place", await page.locator(".dash-plugin-page .plugin-view-missing").isVisible());
  await page.locator(".dash-tab", { hasText: "날마다" }).click();
  await page.locator(".places-page", { hasText: "연 횟수 2" }).waitFor();

  const book = page.locator(".places-book");
  const dashboardButton = page.locator('#sidebar .sidebar-dashboard[data-key="dashboard"]');
  const seen = async () => (await page.locator(".dash-tab:visible").allTextContents()).join(" ");
  const current = () => page.locator(".dash-tab.active:visible");
  check("a screen in the dashboard group is a tab and not in the menu", tabs.indexOf("기록") > tabs.indexOf("보관함") && tabs.includes("기록 한 장") && !(await page.locator("#sidebar").innerText()).includes("기록"), tabs.join(" "));
  await page.locator(".dash-tab:visible", { hasText: /^기록$/ }).click();
  await book.waitFor();
  check("its header has the same tabs and the dashboard button stays on", (await seen()) === tabs.join(" ") && (await current().textContent()) === "기록" && (await dashboardButton.evaluate((element) => element.classList.contains("active"))), await seen());
  await current().click();
  check("clicking the current tab again tells the screen", (await book.locator(".dash-header").getAttribute("data-again")) === "1");
  await page.keyboard.press("2");
  check("the screen takes its own keys first", await book.isVisible());
  const settings = page.locator('#sidebar .sidebar-dashboard[data-key="settings"]');
  await dashboardButton.click();
  check("the dashboard button goes from another tab to the first one", !(await book.isVisible()) && (await current().textContent()) === tabs[0]);
  await dashboardButton.click();
  check("and closes the dashboard from the first tab", (await page.locator("body.screen-open").count()) === 0);
  await dashboardButton.click();
  await page.locator(".dash-tab:visible", { hasText: /^기록$/ }).click();
  await settings.click();
  await dashboardButton.click();
  check("from another screen it opens the tab seen last", await book.isVisible());
  await settings.click();
  await page.evaluate(() => void (globalThis.placesAsk = true));
  await dashboardButton.click();
  check("but the first tab when something waits for an answer", (await current().textContent()) === tabs[0] && (await page.locator(".dash-needs", { hasText: "이대로 둘까요?" }).count()) === 1);
  await page.evaluate(() => void (globalThis.placesAsk = false));
  await page.keyboard.press(String(tabs.indexOf("기록") + 1));
  await book.waitFor();
  await page.keyboard.press("1");
  await page.locator(".dash-side").waitFor();
  check("number keys go to other tabs", !(await book.isVisible()));
  await page.keyboard.press(String(tabs.indexOf("기록") + 1));
  await book.waitFor();
  await page.keyboard.press("ArrowLeft");
  check("arrow keys go to the next tab", !(await book.isVisible()) && (await current().textContent()) === tabs[tabs.indexOf("기록") - 1]);
  await page.locator(".dash-tab:visible", { hasText: "날마다" }).click();

  await requestOnce("plugin.disable", { plugin_id: "test.places" });
  await menuButton.waitFor({ state: "detached" });
  check("turning it off goes back to the first page", (await page.locator(".dash-tab.active").textContent()) === tabs[0] && (await page.locator(".places-page").count()) === 0);
  check("turning it off removes it from the mark and the menu bar", (await page.locator(".places-status").count()) === 0 && !(await menuBar()).includes("메모"));
  await requestOnce("plugin.enable", { plugin_id: "test.places" });
  await page.locator(".places-status").waitFor();
  await page.keyboard.press("Escape");
  await requestOnce("ui.sidebar", { hidden: true }).catch(() => undefined);
  await prefix("b");
  await sleep(300);
  check("the mark shows with the sidebar folded", await page.locator(".places-status").isVisible());
  await prefix("b");

  await requestOnce("agent.ui.open", { placement: "tab", cwd: env.home, focus: true });
  await page.locator(".ag-composer").first().waitFor({ timeout: 10_000 });
  await prefix("F8");
  await page.locator(".side-tasks .places-task").waitFor();
  check("the group shows in Tasks and follows the pane", (await page.locator(".places-task").textContent()) === "메모 있음");
  await shot("side");
  await requestOnce("plugin.disable", { plugin_id: "test.places" });
  await page.locator(".places-task").waitFor({ state: "detached" });
  check("turning it off removes the task group too", true);
  const wrong = errors.filter((text) => !text.includes("error on purpose"));
  check("no errors in the window", wrong.length === 0, wrong.join(" | "));
} catch (error) {
  await shot("fail").catch(() => undefined);
  check("runs to the end", false, `${error.message}\n${errors.join("\n")}`);
} finally {
  await app.close().catch(() => undefined);
  await env.stop?.();
}
process.exit(failed ? 1 : 0);
