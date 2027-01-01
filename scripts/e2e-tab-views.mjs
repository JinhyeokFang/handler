import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { root, shotRoot, testEnv } from "./test-env.mjs";

const only = process.argv[2] ?? "all";
const env = await testEnv(`tab-views-${only}`);
const { requestOnce: call } = env;
const shots = join(shotRoot, "tab-views");
mkdirSync(shots, { recursive: true });
let failed = 0;
const check = (name, ok, detail = null) => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}${ok || detail === null ? "" : ` ${JSON.stringify(detail)}`}`);
};
const until = async (test, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) {
    const value = await Promise.resolve().then(test).catch(() => null);
    if (value) return value;
  }
  return null;
};

writeFileSync(join(env.configDir, "config.toml"), 'onboarding = false\n[ui]\nlanguage = "en"\n');
const work = join(env.home, "project");
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [work]: { hasTrustDialogAccepted: true } } }));
const { startMockAnthropic } = await import("./mock-anthropic.mjs");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
mkdirSync(work, { recursive: true });
writeFileSync(join(work, "note.txt"), `${Array.from({ length: 300 }, (_, at) => `line ${at + 1}`).join("\n")}\n`);
copyFileSync(join(root, "packages", "app", "assets", "icon.png"), join(work, "picture.png"));
execFileSync("git", ["init", "-q", work]);

const errors = [];
let app;
let page;
const open = async () => {
  app = await env.launch();
  await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    electronApp.setActivationPolicy("accessory");
    for (const window of BrowserWindow.getAllWindows()) window.blur();
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForSelector("#panes .pane", { timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 860));
};
const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) });
const snapshot = async () => (await call("session.snapshot")).snapshot;
const pane = (id) => `.pane[data-pane-id="${id}"]`;
const focusedPane = async () => (await snapshot()).focused_pane_id;
const moved = async (run) => {
  const before = (await snapshot()).focused_tab_id;
  await run();
  const tab = await until(async () => {
    const now = (await snapshot()).focused_tab_id;
    return now !== before ? now : null;
  });
  await sleep(500);
  return { tab, pane: await focusedPane() };
};
const pick = (view) =>
  moved(async () => {
    await page.click(".tab-new");
    await page.locator(`.launcher-row[data-choice="${view}"]`).click();
  });
const endOf = async (selector) => {
  await page.keyboard.press("Escape");
  await page.locator(selector).click();
  await page.keyboard.press("Meta+ArrowDown");
  await sleep(300);
  return page.locator(selector).innerText();
};
const side = (selector) => `.side-pane ${selector}`;
const topOf = (selector) => page.locator(selector).first().evaluate((element) => {
  for (let at = element; at; at = at.parentElement) if (at.scrollTop > 0) return Math.round(at.scrollTop);
  return 0;
});
const toSide = () => page.click(".tab-item.focused .tab-to-side");
const toTab = () => moved(() => page.click("[data-move]"));

const scenarios = {
  async file(home) {
    await call("side.open", { tab_id: home.tab, view: "folder", focus: true });
    await page.locator(side(".hx-row"), { hasText: "note.txt" }).first().click();
    const editor = side(".hx-editor-area");
    await until(() => page.locator(editor).count());
    await page.locator(editor).click();
    await page.keyboard.press("Meta+ArrowDown");
    await page.keyboard.type("typed here");
    await sleep(500);
    const before = await topOf(editor);
    await shot("file-1-side");
    const made = await toTab();
    const inTab = `${pane(made.pane)} .hx-editor-area`;
    check("the unsaved text is in the tab", (await page.locator(inTab).innerText()).includes("typed here"));
    check("the same place is shown in the tab", Math.abs((await topOf(inTab)) - before) < 400 && before > 0, { before, after: await topOf(inTab) });
    check("the side panel closed", (await page.locator(".side-pane").filter({ visible: true }).count()) === 0);
    check("the tab is named after the file", (await until(async () => (await page.locator(".tab-item.focused .tab-label").innerText()) === "note.txt")) === true, await page.locator(".tab-item.focused .tab-label").innerText());
    await page.locator(inTab).click();
    await page.keyboard.press("Meta+ArrowDown");
    await page.keyboard.type(" and more");
    await page.keyboard.press("Meta+f");
    await page.keyboard.type("line 29");
    await sleep(600);
    await shot("file-2-tab");
    const lines = (where) =>
      page.locator(where).evaluate((area) => {
        const box = area.parentElement.closest(".hx-code-view, .hx-editor")?.getBoundingClientRect() ?? area.getBoundingClientRect();
        const range = document.caretRangeFromPoint(area.getBoundingClientRect().left + 20, Math.max(box.top, 0) + box.height / 2);
        return Number(/line (\d+)/.exec(range.startContainer.textContent)?.[1]);
      });
    const middle = await lines(inTab);
    const finding = await page.locator(`${pane(made.pane)} .hx-find input, ${pane(made.pane)} input`).first().inputValue().catch(() => "");
    await toSide();
    await until(() => page.locator(editor).count());
    await sleep(500);
    const returned = await lines(editor);
    check("the same place is shown back in the side panel", Math.abs(returned - middle) <= 3, { middle, returned });
    await shot("file-3-back");
    const inside = await page.locator(side(".hx-find")).first().evaluate((bar) => [...bar.querySelectorAll("button")].filter((each) => each.offsetParent).every((each) => each.getBoundingClientRect().right <= bar.getBoundingClientRect().right));
    check("the buttons of the find bar stay inside it in a narrow side panel", inside);
    const room = await page.locator(side(".terminal-find-input")).first().evaluate((input) => [input.scrollWidth, input.clientWidth]);
    check("the words being searched are not cut off", room[0] <= room[1], room);
    check("the words being searched stay", finding === "line 29" && (await page.locator(side("input")).first().inputValue()) === "line 29", finding);
    check("the text typed in the tab is back in the side panel", (await endOf(editor)).includes("typed here and more"));
    await page.keyboard.press("Meta+z");
    check("undo still works after moving twice", !(await page.locator(editor).innerText()).includes("and more"));
    await page.keyboard.press("Meta+Shift+z");
    check("the tab is gone", !(await snapshot()).tabs.some(({ tab_id }) => tab_id === made.tab));
    const again = await toTab();
    await sleep(900);
    await app.close();
    await call("server.stop").catch(() => undefined);
    await sleep(1200);
    await open();
    await page.locator(".tab-item", { hasText: "note.txt" }).click();
    await until(() => page.locator(`${pane(again.pane)} .hx-editor-area`).count());
    await sleep(800);
    check("after a restart the unsaved text is still in the tab", (await endOf(`${pane(again.pane)} .hx-editor-area`)).includes("typed here and more"));
    await shot("file-4-restart");
    await call("tab.close", { tab_id: again.tab });
    const reopened = await moved(() => call("tab.reopen", { closed_id: null }));
    await until(() => page.locator(`${pane(reopened.pane)} .hx-editor-area`).count());
    check("a closed tab opens again with its text", (await endOf(`${pane(reopened.pane)} .hx-editor-area`)).includes("typed here and more"));
  },

  async console(home) {
    await call("side.open", { tab_id: home.tab, view: "console", focus: true });
    const shell = await until(async () => (await snapshot()).tabs.find(({ tab_id }) => tab_id === home.tab)?.side?.console_pane_id);
    await sleep(800);
    await call("pane.send_text", { pane_id: shell, text: "KEPT=moved-$((40+2)); echo $KEPT\r" }).catch(() => page.keyboard.type("KEPT=moved-$((40+2)); echo $KEPT\n"));
    await sleep(700);
    const made = await toTab();
    check("the console became a tab with the same pane", made.pane === shell, { made, shell });
    await shot("console-1-tab");
    const named = async () => (await page.locator(".tab-item.focused .tab-label").innerText()).trim();
    check("the console tab has its name", ["콘솔", "Console"].includes(await named()), await named());
    await page.locator(".tab-item").first().click();
    await call("side.open", { tab_id: home.tab, view: "console", focus: true });
    const spare = await until(async () => {
      const id = (await snapshot()).tabs.find(({ tab_id }) => tab_id === home.tab)?.side?.console_pane_id;
      return id && id !== shell ? id : null;
    });
    await page.locator(".tab-item").nth(1).click();
    await sleep(500);
    await page.locator(`${pane(shell)} .xterm`).click();
    await page.keyboard.type("echo again-$KEPT");
    await page.keyboard.press("Enter");
    await sleep(700);
    const read = async () => JSON.stringify(await call("pane.read", { pane_id: shell, source: "recent" }));
    check("the program in the console goes on", (await read()).includes("again-moved-42"), (await read()).slice(-300));
    await toSide();
    const back = await until(async () => (await snapshot()).tabs.find(({ tab_id }) => tab_id === home.tab)?.side);
    check("the console is back in the side panel", back?.view === "console" && back.console_pane_id === shell, back);
    check("the console that was in the side panel became a tab", (await snapshot()).panes.some(({ pane_id, popup_id }) => pane_id === spare && !popup_id));
    await sleep(500);
    await shot("console-2-back");
    const fresh = await pick("console");
    check("a console opens from the new tab list", (await snapshot()).panes.find(({ pane_id }) => pane_id === fresh.pane)?.kind === "terminal");
  },

  async views(home) {
    await page.click(".tab-new");
    await shot("views-0-list");
    await page.keyboard.press("Escape");
    for (const view of ["files", "folder", "changes", "tasks"]) {
      const made = await pick(view);
      check(`${view} opens from the new tab list`, (await snapshot()).panes.find(({ pane_id }) => pane_id === made.pane)?.plugin?.params?.view === view);
      await sleep(700);
      await shot(`views-${view}`);
      await page.keyboard.press("Escape");
      await sleep(200);
      check(`Esc does not close the ${view} tab`, (await snapshot()).tabs.some(({ tab_id }) => tab_id === made.tab));
    }
    const names = () => page.locator(".tab-item .tab-label").allInnerTexts();
    const before = await names();
    const { tabs } = await snapshot();
    const own = tabs.filter(({ workspace_id }) => workspace_id === home.workspace);
    await call("tab.move", { tab_id: own.at(-1).tab_id, insert_index: 0 });
    await sleep(400);
    check("a tab moves to another place", (await names())[0] === before.at(-1), { before, after: await names() });
    const items = page.locator(".tab-item");
    await items.nth(2).dragTo(page.locator("#panes"), { targetPosition: { x: 40, y: 300 } });
    await sleep(700);
    check("a tab dragged to the edge is shown side by side", (await page.locator(".tab-pair").count()) === 1);
    await shot("views-side-by-side");
    await call("pane.split", { target_pane_id: await focusedPane(), direction: "down", focus: true });
    await sleep(900);
    await shot("views-split");
    check("a tab splits with a terminal", (await page.locator("#panes .pane").count()) === 3, await page.locator("#panes .pane").count());
    for (const width of [1000, 1900]) {
      await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 860), width);
      await sleep(600);
      await shot(`views-${width}`);
    }
    const shown = execFileSync(join(root, "packages/daemon/shell/bin/showside"), ["--tab", join(work, "note.txt")], { encoding: "utf8", env: { ...process.env, HANDLER_PANE_ID: home.pane } });
    check("showside --tab answers with the pane", /pane \S+/.test(shown), shown);
    await sleep(800);
    const files = (await snapshot()).panes.filter(({ plugin }) => plugin?.params?.view === "files" && plugin.params.of_tab_id === home.tab);
    check("showside --tab uses the files tab that is already open", files.length === 1, files.length);
  },
};

scenarios.link = async () => {
  const claude = (await call("agent.ui.open", { placement: "tab", cwd: work, focus: true, model: "haiku" })).pane.pane_id;
  await call("agent.ui.trust", { pane_id: claude, accept: true }).catch(() => undefined);
  const idle = () => until(async () => (await call("agent.ui.history", { pane_id: claude })).state.status === "idle", 30_000);
  await idle();
  await call("agent.ui.send", { pane_id: claude, text: "'`note.txt:120` `picture.png`' 만 말해" });
  await until(() => page.locator(`${pane(claude)} a.ag-path`).nth(1).isVisible(), 20_000);
  await idle();
  const wanted = "탭으로 열기|Open in a tab";
  await app.evaluate(({ ipcMain }, label) => {
    ipcMain.removeHandler("handler:context-menu");
    ipcMain.handle("handler:context-menu", (_event, items) => items.findIndex((item) => new RegExp(`^(${label})$`).test(item.label ?? "")));
  }, wanted);
  const link = (name) => page.locator(`${pane(claude)} a.ag-path`, { hasText: name }).first();
  const text = await moved(() => link("note.txt").click({ button: "right" }));
  const shown = `${pane(text.pane)} .hx-editor-area`;
  await until(() => page.locator(shown).count());
  await sleep(500);
  check("a file link opens as a tab at its line", (await page.locator(shown).innerText()).includes("line 120"));
  await shot("link-1-text");
  await call("pane.focus", { pane_id: claude });
  await sleep(300);
  const same = await moved(() => link("note.txt").click({ button: "right" }));
  check("the same link goes to the tab that is already open", same.pane === text.pane && (await snapshot()).panes.filter(({ plugin }) => plugin?.params?.file === join(work, "note.txt")).length === 1, { same, text });
  await call("pane.focus", { pane_id: claude });
  await sleep(300);
  const picture = await moved(() => link("picture.png").click({ button: "right" }));
  check("a picture link opens as a tab with the picture", (await until(() => page.locator(`${pane(picture.pane)} img`).evaluate((image) => image.clientWidth > 100 && image.clientHeight > 100))) === true);
  await shot("link-2-picture");
  await call("pane.focus", { pane_id: claude });
  await sleep(300);
  await link("note.txt").click();
  const info = await until(async () => (await snapshot()).tabs.find(({ side: panel }) => panel?.view === "folder"));
  check("a click still opens the file in the side panel", info !== null);
  const { tab_id: own } = (await snapshot()).panes.find(({ pane_id }) => pane_id === claude);
  const tasks = await pick("tasks");
  check("a tasks tab follows the tab it was opened from", (await snapshot()).panes.find(({ pane_id }) => pane_id === tasks.pane).plugin.params.of_tab_id === own);
  await shot("link-3-tasks");
};

const manual = readFileSync(join(root, "docs", "plugins.md"), "utf8");
const sample = /```js\n(api\.registerView\(\n {2}"notes",[\s\S]*?)\napi\.registerAction/.exec(manual)[1];
scenarios.plugin = async (home) => {
  const folder = env.work("fixture");
  writeFileSync(join(folder, "handler-plugin.toml"), 'id = "test.tabs"\nname = "Tabs"\nversion = "0.1.0"\n\n[app]\nscript = "app.js"\n\n[[panes]]\nid = "notes"\ntitle = "Notes"\nplacement = "tab"\n');
  writeFileSync(join(folder, "app.js"), `let made = 0;
export function activate(api) {
  ${sample}
  api.registerSideView({
    id: "memo",
    title: "Memo",
    icon: "file",
    create({ saved, tabId }) {
      const field = api.ui.h("input", { class: "memo", value: saved?.text ?? "", "data-made": String(++made), "data-tab": tabId });
      return { element: field, focus: () => field.focus(), save: () => ({ text: field.value }) };
    },
  });
}
`);
  await call("plugin.link", { path: folder });
  await sleep(800);
  const notes = await pick("test.tabs/notes");
  await page.locator(`${pane(notes.pane)} textarea`).fill("first line\nsecond");
  check("the example in the plugin manual names its tab", (await until(async () => (await page.locator(".tab-item.focused .tab-label").innerText()) === "first line")) === true);
  const second = await pick("test.tabs/notes");
  check("another tab of the same view starts empty", (await page.locator(`${pane(second.pane)} textarea`).inputValue()) === "");
  await call("tab.close", { tab_id: notes.tab });
  const again = await moved(() => call("tab.reopen", { closed_id: null }));
  check("a closed plugin tab opens again with its text", (await page.locator(`${pane(again.pane)} textarea`).inputValue()) === "first line\nsecond");

  await page.locator(`${pane(again.pane)} textarea`).fill(`renamed\n${"x".repeat(600_000)}`);
  check("a tab that is too large to keep says so", (await until(() => page.locator(".toast", { hasText: /저장하지 못했습니다|too large/ }).count())) > 0);
  const { plugin } = (await snapshot()).panes.find(({ pane_id }) => pane_id === again.pane);
  check("its name still changes and the value kept before stays", plugin.title === "renamed" && plugin.kept.text === "first line\nsecond", { title: plugin.title });

  await call("tab.focus", { tab_id: home.tab });
  await call("side.open", { tab_id: home.tab, view: "test.tabs/memo", focus: true });
  await page.locator(side(".memo")).fill("kept words");
  const before = await page.locator(side(".memo")).getAttribute("data-made");
  const memo = await toTab();
  const field = page.locator(`${pane(memo.pane)} .memo`);
  check("a side view of a plugin moves without being made again", (await field.inputValue()) === "kept words" && (await field.getAttribute("data-made")) === before && (await field.getAttribute("data-tab")) === home.tab);
  await shot("plugin-1-memo");
  await toSide();
  await until(() => page.locator(side(".memo")).isVisible());
  check("and comes back the same way", (await page.locator(side(".memo")).inputValue()) === "kept words" && (await page.locator(side(".memo")).getAttribute("data-made")) === before);
};

try {
  await open();
  const made = await call("workspace.create", { label: "team-a", cwd: work, focus: true });
  await sleep(1000);
  const now = await snapshot();
  const home = { tab: now.focused_tab_id, pane: now.focused_pane_id, workspace: made.workspace.workspace_id };
  for (const [name, run] of Object.entries(scenarios)) if (only === "all" || only === name) await run(home);
  check("no page errors", errors.length === 0, errors.slice(0, 5));
} catch (error) {
  check("ran to the end", false, error.message.split("\n").slice(0, 5));
  await shot(`${only}-stopped`).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  await mock.close?.();
  await env.stop();
  process.exit(failed ? 1 : 0);
}
