import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { blocksOf, firstSteps, pluginsOf, writePlugin } from "./guide.mjs";
import { checks, until } from "./kit.mjs";
import { fakeClaude, language, only, openWindow } from "./window-kit.mjs";

const WORDS = {
  en: { dice: "Dice", roll: "Roll", rolled: "You rolled", plants: "Plants", water: "Water one", calm: "Calm", where: "Where am I?", banner: "Open a welcome banner", welcome: "Welcome", fine: "All plants are fine", query: "mons", found: "Monstera", onePlant: "1 plant", plantName: "Name it after a plant", weather: "Change the weather", sunny: "Sunny", fern: "Fern", dry: "The fern looks dry", company: "Keeping you company", watching: "A plant is watching", units: "Measure in", plant: "Plant", scrolling: "Scrolling", fast: "Fast", doodles: "Doodles", newDoodle: "New doodle", gardens: "Gardens", hello: "Hello from a real terminal", measure: "Measure this folder", files: "files", wave: "Wave", short: "short: Why is the sky blue?", sentence: "Answer in one sentence.", answer: "Air scatters blue light much more than red light.", newTab: "A new tab", clicked: "You clicked", settings: "Settings", task: "Give Claude a task…", workspaceSettings: "Workspace settings…" },
  ko: { dice: "주사위", roll: "굴리기", rolled: "주사위 눈", plants: "화분", water: "하나 물 주기", calm: "쉬어 가기", where: "지금 어느 폴더인가", banner: "환영 배너 열기", welcome: "환영합니다", fine: "화분은 모두 괜찮습니다", query: "몬스", found: "몬스테라", onePlant: "식물 1개", plantName: "식물 이름 붙이기", weather: "날씨 바꾸기", sunny: "맑음", fern: "고사리", dry: "고사리가 말라 보입니다", company: "곁을 지키는 중", watching: "화분이 지켜봅니다", units: "단위", plant: "화분", scrolling: "스크롤", fast: "빠르게", doodles: "낙서장", newDoodle: "새 낙서장", gardens: "정원", hello: "진짜 터미널에서 인사드립니다", measure: "이 폴더 재기", files: "개", wave: "손 흔들기", short: "짧게: 하늘은 왜 파란가요?", sentence: "한 문장으로 답해 주세요.", answer: "공기가 붉은빛보다 푸른빛을 훨씬 많이 흩뜨리기 때문입니다.", newTab: "새 탭", clicked: "누른 식물", settings: "설정", task: "Claude에게 작업 맡기기…", workspaceSettings: "워크스페이스 설정…" },
};
const W = WORDS[language];
const { check, results } = checks();
const talks = await fakeClaude(() => W.answer);
const window = await openWindow("guide-window", async (env, project) => {
  talks.use(env, project);
  appendFileSync(join(env.configDir, "config.toml"), '\n[[keys.command]]\nkey = "prefix+f8"\ntype = "plugin_action"\ncommand = "handler.side.tasks"\n');
});
const { env, call, page, errors, project, snapshot, terminal, type, act, choose, clean, leave, shot, fail } = window;
const sidebar = page.locator("#sidebar");
const seen = (text) => until(() => page.getByText(text).first().isVisible(), 6000);
const inSidebar = (text) => sidebar.getByText(text, { exact: true }).first().click();
const toast = (text) => until(() => page.locator(".toast-title", { hasText: text }).first().isVisible(), 6000);
const fromSearch = async (title) => {
  await page.locator(".sidebar-search").click();
  await page.keyboard.type(title);
  await page.locator(".search-row", { hasText: title }).first().click();
};
let talk = null;
const conversation = async () => {
  if (!talk) {
    const before = (await snapshot()).focused_pane_id;
    await call("agent.ui.open", { placement: "tab", cwd: project, focus: true });
    talk = await until(async () => ((await snapshot()).focused_pane_id === before ? null : (await snapshot()).focused_pane_id));
    await page.locator(".ag-composer").first().waitFor({ timeout: 15_000 });
  } else await call("pane.focus", { pane_id: talk });
  await sleep(500);
};
const openDashboard = async () => {
  await sidebar.locator('[data-key="dashboard"]').first().click();
  await sleep(500);
};

const parts = {
  async screen() {
    await inSidebar(W.plants);
    await page.locator(".plugin-page-body").waitFor();
    check("the badge shows the count", (await sidebar.innerText()).includes("2"));
    await shot("guide-screen");
    await page.getByText(W.water, { exact: true }).click();
    await page.keyboard.press("w");
    check("the button and the key both water", await seen(/^0 plants|화분 0개/));
  },
  async dashboard() {
    await openDashboard();
    await page.locator(".dash-row", { hasText: W.fern }).click();
    check("the page is in the row at the top", await seen(W.calm));
    await shot("guide-dashboard");
    await page.locator(".dash-tab", { hasText: W.calm }).click();
    check("the page opens", await until(async () => /\d:\d\d/.test(await page.locator(".dash-plugin-page:visible").first().innerText())));
  },
  async side() {
    await fromSearch(W.where);
    check("the side view shows the folder", await until(async () => (await page.locator(".side-pane .plugin-page-body").innerText()).includes("~/orbit")));
    await shot("guide-side");
    await act("handler.side.toggle");
  },
  async tab() {
    await fromSearch(W.banner);
    const field = page.locator(`input[value="${W.welcome}"]`);
    await field.waitFor();
    check("the tab has a name and a badge", await until(async () => (await page.locator("#tabs").innerText()).includes(String(W.welcome.length))));
    await shot("guide-tab");
    await call("tab.close", { tab_id: (await snapshot()).focused_tab_id });
  },
  async popup() {
    await act("my.dice.toss");
    await page.locator(".popup-frame .plugin-button").waitFor();
    await shot("guide-popup");
    await page.locator(".popup-frame .plugin-button").click();
    check("the popup closes", await until(async () => (await page.locator(".popup-frame").count()) === 0));
  },
  async signs() {
    const item = page.locator(".tab-status-item", { hasText: "🌱" });
    await item.click();
    check("clicking adds a day", await until(async () => (await item.textContent()).includes("4")));
    await shot("guide-signs");
    await sidebar.getByText(W.fine).click();
  },
  async search() {
    await page.locator(".sidebar-search").click();
    await page.keyboard.type(W.query);
    await page.locator(".search-row", { hasText: W.found }).waitFor();
    await shot("guide-search");
    await page.locator(".search-row", { hasText: W.found }).click();
    check("choosing a row runs open", await toast(W.found));
  },
  async menus() {
    const items = await choose(page.locator("#tabs .tab-item").first(), W.plantName);
    check("the item is in the tab's menu", items.includes(W.plantName), items);
    check("the tab gets a plant's name", await until(async () => !(await snapshot()).tabs[0].label.match(/^\d$/)));
    await shot("guide-menus");
  },
  async workspaces() {
    await conversation();
    await openDashboard();
    check("the line is under the workspace's name", (await sidebar.innerText()).includes(W.sunny));
    await page.getByText(W.weather).waitFor();
    await shot("guide-workspaces");
    await page.getByText(W.weather).click();
    check("the button changes the line", await until(async () => !(await sidebar.innerText()).includes(W.sunny)));
  },
  async waiting() {
    await openDashboard();
    check("the question is on the dashboard", await seen(W.dry));
    await shot("guide-waiting");
    await clean();
    await page.getByText(language === "ko" ? "물 주기" : "Water it", { exact: true }).click();
    check("answering removes it", await until(async () => !(await page.getByText(W.dry).first().isVisible())));
  },
  async conversation() {
    await conversation();
    await page.keyboard.press("Control+b");
    await page.keyboard.press("F8");
    check("the section is in Tasks", await seen(W.company));
    check("the line is above the input box", await seen(W.watching));
    await shot("guide-conversation");
    await act("handler.side.toggle");
  },
  async "new-task"() {
    await sidebar.locator(".icon-button").first().click();
    await page.getByText(W.task).first().click();
    check("the choice is in the window", await seen(W.units));
    await shot("guide-new-task");
    const before = (await snapshot()).panes.length;
    await page.locator(".task-dialog select").last().selectOption("imperial");
    await page.locator(".task-dialog textarea").fill("Hi");
    await page.locator(".task-dialog .dialog-button.primary").click();
    check("and the pane opens with it", await until(async () => (await snapshot()).panes.length > before, 15_000));
    await sleep(1500);
    for (const { workspace_id: id } of (await snapshot()).workspaces.slice(1)) await call("workspace.close", { workspace_id: id });
  },
  async "workspace-setting"() {
    await choose(sidebar.getByText("orbit", { exact: true }).first(), W.workspaceSettings);
    const select = page.locator("select", { has: page.locator('option[value="Fern"], option[value="고사리"]') });
    await select.scrollIntoViewIfNeeded();
    await select.selectOption({ index: 2 });
    await sleep(500);
    await shot("guide-workspace-setting");
    const workspace = (await snapshot()).workspaces[0].workspace_id;
    const now = async () => (await call("guide.plant", { workspace_id: workspace })).result;
    if (!(await until(now, 1500))) await page.locator("button", { hasText: /^(Save|저장)$/ }).first().click();
    check("the daemon reads the choice", (await until(now)) === W.fern, await now());
  },
  async "settings-page"() {
    await inSidebar(W.settings);
    await page.getByText(W.scrolling, { exact: true }).first().click();
    await page.getByText(W.fast, { exact: true }).click();
    check("the page shows the change", await seen(/8/));
    await shot("guide-settings-page");
  },
  async kind() {
    await inSidebar(W.doodles);
    for (const count of [1, 2, 3]) {
      await page.getByText(W.newDoodle, { exact: true }).click();
      await until(async () => (await snapshot()).workspaces.filter(({ kind }) => kind === "guide-doodle").length === count);
      await sleep(300);
    }
    check("they're on the screen and not in the list", (await page.locator(".plugin-page-body p").count()) === 3 && !/Doodle 1|낙서 1/.test(await sidebar.innerText()), await sidebar.innerText());
    await shot("guide-kind");
    for (const { workspace_id: id, kind } of (await snapshot()).workspaces) if (kind === "guide-doodle") await call("workspace.close", { workspace_id: id });
  },
  async looks() {
    check("the heading has the new word", await until(async () => (await sidebar.innerText()).includes(W.gardens)));
    check("the accent color changed", (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--hd-accent").trim())) === "#ff7eb6");
    await shot("guide-looks");
  },
  async theme() {
    const button = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--hd-accent").trim());
    check("the light theme is on", await until(async () => (await button()) === "#b3261e"), await button());
    await openDashboard();
    await shot("guide-theme");
  },
  async part() {
    check("the piece is wrapped", await until(async () => (await sidebar.innerText()).includes("Lv. 5")), await sidebar.innerText());
    check("the line is at the end", (await sidebar.innerText()).includes("🌙"));
    await shot("guide-part");
  },
  async intercept() {
    await choose(page.locator("#tabs .tab-item").first(), W.wave);
    check("the new item is in the menu and works", await toast("👋"));
    await clean();
    await conversation();
    await page.locator(".ag-composer textarea, .ag-composer [contenteditable]").first().click();
    await page.keyboard.type(W.short);
    await page.keyboard.press("Enter");
    check("the message is changed before it goes out", await seen(W.sentence));
    await shot("guide-intercept");
  },
  async layout() {
    const box = () => page.locator('[data-part="sidebar"]').boundingBox();
    check("the sidebar is on the right and fits", await until(async () => (await box()).x > 600 && Math.round((await box()).x + (await box()).width) === 1120), await box());
    await shot("guide-layout");
  },
  async mirror() {
    await type("clear; git --no-pager log --oneline --all; node test/run.js");
    await sleep(800);
    await page.locator(".tab-new").click();
    await page.locator(".launcher-row[data-choice='my.dice/cinema']").click();
    const canvas = page.locator("canvas[style*=rotateX]");
    await canvas.waitFor();
    check("the terminal is on the canvas", (await canvas.boundingBox()).width > 300);
    await shot("guide-mirror");
    await call("tab.close", { tab_id: (await snapshot()).focused_tab_id });
  },
  async game() {
    await page.locator(".tab-new").click();
    await page.locator(".launcher-row[data-choice='my.dice/star']").click();
    const canvas = page.locator("canvas[width='640']");
    await canvas.waitFor();
    const before = await canvas.screenshot();
    await page.keyboard.down("ArrowRight");
    await sleep(500);
    await page.keyboard.up("ArrowRight");
    check("the arrow keys move the star", !before.equals(await canvas.screenshot()));
    await shot("guide-game");
    await call("tab.close", { tab_id: (await snapshot()).focused_tab_id });
  },
  async terminal() {
    await act("my.dice.hello");
    await page.locator(".popup-frame .xterm-screen").waitFor();
    await sleep(700);
    await shot("guide-terminal");
    await page.keyboard.press("Enter");
    check("the popup closes when the program ends", await until(async () => (await page.locator(".popup-frame").count()) === 0));
  },
  async method() {
    await fromSearch(W.measure);
    check("the answer appears", await toast(W.files));
    await shot("guide-method", { notices: true });
  },
  async events() {
    await call("tab.create", { cwd: project });
    check("the window hears about the tab", await toast(W.newTab));
    await shot("guide-events", { notices: true });
  },
  async links() {
    await call("pane.focus", { pane_id: await terminal() });
    await type("clear; echo https://plants.example.com/fern");
    await sleep(900);
    const { text } = (await call("pane.read", { pane_id: await terminal(), source: "visible" })).read;
    const row = text.split("\n").findIndex((line) => line.startsWith("https://plants"));
    const at = await page.evaluate((line) => {
      const screen = document.querySelector(".pane.focused .xterm-screen") ?? document.querySelector(".xterm-screen");
      const box = screen.getBoundingClientRect();
      const height = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cell-h"));
      return { x: box.x + 60, y: box.y + (line + 0.5) * height };
    }, row);
    await page.mouse.move(at.x - 20, at.y);
    await page.keyboard.down("Meta");
    await page.mouse.move(at.x, at.y, { steps: 4 });
    await sleep(300);
    await page.mouse.click(at.x, at.y);
    await page.keyboard.up("Meta");
    check("clicking runs the action", await toast(W.clicked));
    await shot("guide-links", { notices: true });
  },
  async languages() {
    check("the text comes from its language", await until(() => page.locator(".tab-status-item", { hasText: W.onePlant }).isVisible()));
  },
  async daemon() {
    const leaf = page.locator(".tab-status-item", { hasText: "🌿" });
    await leaf.waitFor();
    for (let count = 0; count < 3; count += 1) await call("tab.create", { cwd: project });
    check("every tab adds a leaf", await until(async () => (await leaf.textContent()).includes("3")));
    await shot("guide-daemon");
  },
};

async function first() {
  const [make, turnOn, change, grow, off] = firstSteps(language);
  await type(make);
  await sleep(800);
  await type(turnOn);
  await sidebar.getByText(W.dice, { exact: true }).waitFor({ timeout: 15_000 });
  await inSidebar(W.dice);
  await page.getByText(W.roll, { exact: true }).click();
  const face = page.locator(".plugin-page-body p");
  check("the die shows a number", /^[1-6]$/.test(await face.textContent()), await face.textContent());
  await shot("guide-first");
  await type(change);
  await sleep(1500);
  const rolls = [];
  for (let count = 0; count < 40; count += 1) {
    await page.getByText(W.roll, { exact: true }).click();
    rolls.push(Number(await face.textContent()));
  }
  check("after the change it has 20 sides", Math.max(...rolls) > 6 && Math.max(...rolls) <= 20, rolls);
  await type(grow);
  await sleep(2000);
  await page.keyboard.press("Control+b");
  await page.keyboard.press("u");
  check("the shortcut rolls", await toast(W.rolled));
  await shot("guide-first-action", { notices: true });
  await clean();
  appendFileSync(join(env.configDir, "config.toml"), `\n${blocksOf(language).find(({ run }) => run === "keys").code}`);
  await call("server.reload_config", {});
  await sleep(800);
  await page.keyboard.press("Control+b");
  await page.keyboard.press("g");
  check("so do the keys written in config.toml", await toast(W.rolled));
  await type(off);
  check("it can be turned off and on", await until(async () => (await call("plugin.list")).plugins.some(({ plugin_id: id, enabled }) => id === "my.dice" && enabled)));
  await sleep(1500);
  await call("plugin.unlink", { plugin_id: "my.dice" });
}

try {
  await type("clear");
  if (only.length === 0 || only.includes("first")) {
    console.log("\nfirst");
    await first().catch(async (error) => {
      check("the first plugin runs to the end", false, error.message);
      await fail("first");
    });
    await leave();
    await type(`cd '${project}'; clear`);
    await until(async () => (await sidebar.innerText()).includes("main"), 15_000);
  }
  for (const [name, files] of pluginsOf(language)) {
    if (!parts[name] || (only.length > 0 && !only.includes(name))) continue;
    console.log(`\n${name}`);
    await leave();
    await clean();
    const folder = writePlugin(join(env.configDir, "guide", name), name, files);
    await call("plugin.link", { path: folder });
    await sleep(1200);
    try {
      await parts[name]();
    } catch (error) {
      check(`${name} runs to the end`, false, error.message);
      await fail(name);
    }
    await leave();
    await call("plugin.unlink", { plugin_id: "my.dice" });
    await sleep(300);
  }
  check("no errors in the window", errors.length === 0, errors.join("\n"));
} finally {
  await env.stop();
  talks.close();
}
console.log(`\n${results.count - results.failed}/${results.count}`);
process.exit(results.failed ? 1 : 0);
