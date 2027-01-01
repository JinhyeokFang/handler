import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { checks, pluginsFolder, TODOS, until } from "./kit.mjs";
import { fakeClaude, language, only, openWindow } from "./window-kit.mjs";

const SAID = {
  en: { question: "What should Orbit draw next?", answer: "Jupiter and its four large moons. They fit on the same canvas, and the TODO in planets.js already asks for them." },
  ko: { question: "Orbit 에 다음으로 무엇을 그릴까요?", answer: "목성과 큰 위성 넷이 좋겠습니다. 같은 캔버스에 들어가고, planets.js 의 TODO 에도 적혀 있습니다." },
}[language];
const { check, results } = checks();
const talks = await fakeClaude(() => SAID.answer);
const { env, call, page, errors, project, git, snapshot, type, act, clean, leave, shot, fail, choose, copied } = await openWindow("examples-window", async (env, folder) => talks.use(env, folder));
const textsOf = (name) => JSON.parse(readFileSync(join(pluginsFolder, name, "locales", `${language}.json`), "utf8"));
const set = async (id, values) => {
  for (const [key, value] of Object.entries(values)) await call("plugin.settings.set", { plugin_id: id, key, value });
};
const branches = () => git("branch", "--format=%(refname:short)").trim().split("\n");

const parts = {
  async "focus-timer"() {
    const t = textsOf("focus-timer");
    const item = page.locator(".tab-status-item", { hasText: new RegExp(`[●○] (${t.focus}|${t.break}) `) }).first();
    await item.waitFor();
    check("the timer shows the full length", (await item.textContent()).includes("25:00"), await item.textContent());
    await item.click();
    await until(async () => (await item.textContent()).includes("24:5"));
    check("clicking starts it", (await item.textContent()).includes("●"), await item.textContent());
    await shot("focus-timer");
    await page.keyboard.press("Control+b");
    await page.keyboard.press("t");
    await sleep(700);
    const paused = await item.textContent();
    await sleep(1500);
    check("its shortcut pauses it", paused.includes("○") && paused === (await item.textContent()), paused);
    await set("example.focus-timer", { continue: true });
    await sleep(700);
    check("another setting leaves the paused time alone", paused === (await item.textContent()), await item.textContent());
    await set("example.focus-timer", { focus: 1 });
    check("a new length starts over", await until(async () => (await item.textContent()).includes("1:00")), await item.textContent());
    await act("example.focus-timer.reset");
    await item.click();
    check("after the focus time the break starts", await until(async () => (await item.textContent()).includes(`● ${t.break}`), 70_000), await item.textContent());
    check("and a notice appears", await until(() => page.locator(".toast-title", { hasText: t["focus.over"] }).isVisible()));
  },
  async "deep-sea"() {
    const accent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--hd-accent").trim());
    check("the theme's accent color is used", await until(async () => (await accent()) === "#ff8f6b"), await accent());
    await shot("deep-sea");
    const terminal = () => page.evaluate(() => getComputedStyle(document.querySelector(".xterm-scrollable-element")).backgroundColor);
    check("the terminal has the theme's background", await until(async () => (await terminal()) === "rgb(10, 30, 43)"), await terminal());
    const waves = () => page.evaluate(() => [...document.querySelectorAll("#sidebar, #sidebar *")].some((element) => getComputedStyle(element).backgroundImage.includes("waves.svg")));
    check("the waves are behind the sidebar", await until(waves));
  },
  async "todo-comments"() {
    await act("example.todo-comments.open");
    await page.locator(".todo-row").first().waitFor();
    check("it finds every comment", (await page.locator(".todo-row").count()) === TODOS.length, await page.locator(".todo-side").innerText());
    await shot("todo-comments");
    await page.locator(".todo-chip", { hasText: "FIXME" }).click();
    check("the chips filter the list", (await page.locator(".todo-row").count()) === 1);
    await page.locator(".todo-row").click();
    check("a row opens the file", await until(() => page.getByText("context.rotate").first().isVisible()));
    await page.locator(".sidebar-search").click();
    await page.keyboard.type("Hipparcos");
    await page.locator(".search-row", { hasText: "src/stars.js" }).first().waitFor();
    check("search finds them too", true);
    await shot("todo-comments-search");
    await leave();
    await act("handler.side.toggle");
  },
  async slides() {
    writeFileSync(join(project, "talk.md"), textsOf("slides").sample);
    await type("handler slides talk.md");
    await page.locator(".slides-page h1").waitFor();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.locator(".slides-page pre").waitFor();
    const tab = page.locator("#tabs");
    check("the tab shows the file and the page", await until(async () => /talk\.md[\s\S]*3\/5/.test(await tab.innerText())), await tab.innerText());
    await shot("slides");
    await page.keyboard.press("o");
    check("O shows every slide", (await page.locator(".slides-grid .slides-page").count()) === 5);
    await page.keyboard.press("o");
    writeFileSync(join(project, "talk.md"), textsOf("slides").sample.replace(/```[\s\S]*?```/, "Read again"));
    await page.keyboard.press("r");
    check("R reads the file again", await until(() => page.locator(".slides-page", { hasText: "Read again" }).isVisible()));
    await call("tab.close", { tab_id: (await snapshot()).focused_tab_id });
  },
  async "branch-sweeper"() {
    const t = textsOf("branch-sweeper");
    await act("example.branch-sweeper.open");
    await page.locator(".sweep-row").first().waitFor();
    check("merged branches are chosen and the other isn't", (await page.locator(".sweep-row input:checked").count()) === 3 && (await page.locator(".sweep-row").count()) === 4);
    const places = await page.locator(".sweep-row").evaluateAll((rows) => rows.map((row) => [row.querySelector("input").getBoundingClientRect().width > 8, ...[...row.children].slice(0, 4).map((cell) => Math.round(cell.getBoundingClientRect().left))].join()));
    check("every row has a box to check and the columns line up", places[0].startsWith("true") && new Set(places).size === 1, places);
    await shot("branch-sweeper");
    await page.locator(".sweep-go").click();
    await until(async () => (await page.locator(".sweep-row").count()) === 1);
    check("the chosen branches are deleted", branches().join() === "main,try-webgl", branches().join());
    await page.locator(".sweep-foot button").first().click();
    await until(async () => (await page.locator(".sweep-row").count()) === 4);
    check("and can be brought back", branches().length === 5, branches().join());
    const lock = join(project, ".git", "refs", "heads", "fix-leap-years.lock");
    writeFileSync(lock, "");
    await page.locator(".sweep-go").dblclick();
    await until(async () => (await page.locator(".sweep-row").count()) === 2 && (await page.locator(".sweep-go").isEnabled()));
    const undo = page.locator(".sweep-foot button").first();
    check("when one can't be deleted, it says so and the others can be brought back", (await page.locator(".sweep-note").innerText()).includes("fix-leap-years") && (await undo.innerText()).includes("2") && branches().join() === "fix-leap-years,main,try-webgl", `${await page.locator(".sweep").innerText()} ${branches()}`);
    unlinkSync(lock);
    await undo.click();
    check("and they come back", await until(async () => branches().length === 5 && (await page.locator(".sweep-row").count()) === 4), branches().join());
    await page.locator(".sweep-foot button", { hasText: t.close }).click();
    check("the popup closes", await until(async () => (await page.locator(".sweep").count()) === 0));
  },
  async "color-lab"() {
    const t = textsOf("color-lab");
    await page.locator("#sidebar").getByText(t.title, { exact: true }).click();
    await page.locator(".lab-step").first().waitFor();
    await page.locator(".lab-field").fill("#0ea5a4");
    check("ten steps follow the color", await until(async () => (await page.locator(".lab-step").count()) === 10));
    await shot("color-lab");
    await page.locator(".lab-step").first().click();
    check("clicking a shade copies it", await until(async () => (await copied()) === (await page.locator(".lab-step code").first().innerText())), await copied());
    await page.getByText(t.copy_css, { exact: true }).click();
    check("the whole palette is copied as CSS", await until(async () => /^:root \{\n( {2}--color-\d+: #[0-9a-f]{6};\n){10}\}\n$/.test(await copied())), await copied());
    await page.locator(".lab-field").fill("#nope");
    check("a wrong color is marked", (await page.locator(".lab-field.wrong").count()) === 1);
    await leave();
    await page.locator("#sidebar").getByText("orbit", { exact: true }).first().click();
    await type("clear; echo '#b3261e'");
    await sleep(700);
    const box = await page.locator(".xterm-screen:visible").first().boundingBox();
    await page.mouse.move(box.x + 2, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(box.x + 62, box.y + 8, { steps: 6 });
    await page.mouse.up();
    const label = t.open_color.replace("{color}", "#b3261e");
    const items = await choose({ click: (given) => page.mouse.click(box.x + 20, box.y + 8, given) }, label);
    check("a color selected in a terminal has a menu item", items.includes(label), items);
    check("which opens it here", await until(async () => (await page.locator(".lab-field").inputValue()) === "#b3261e"));
    await leave();
  },
  async "test-on-save"() {
    const t = textsOf("test-on-save");
    await act("example.test-on-save.watch");
    await page.getByText(t.watch, { exact: true }).last().click();
    const status = page.locator(".tests-status");
    await status.waitFor();
    const is = (state) => until(async () => (await status.getAttribute("class")) === `tests-status ${state}`, 20_000);
    check("the first run passes", await is("passed"), await status.getAttribute("class"));
    const file = join(project, "src", "planets.js");
    const source = readFileSync(file, "utf8");
    writeFileSync(file, source.replace("* 360", "* 180"));
    check("saving a mistake makes the tests fail", await is("failed"));
    check("and one notice says so", (await until(async () => (await page.locator(".toast-title", { hasText: `orbit: ${t.failed}` }).count()) > 0)) && (await sleep(600), (await page.locator(".toast-title", { hasText: "orbit: " }).count()) === 1));
    await status.click();
    await page.locator(".tests-row").waitFor();
    await sleep(600);
    await page.locator(".tests-name").click();
    await page.locator(".tests-output").waitFor();
    await shot("test-on-save");
    writeFileSync(file, source);
    check("fixing it makes them pass", await is("passed"));
    await page.locator(".tests-entry button", { hasText: t.stop }).click();
    check("stopping removes the mark", await until(async () => (await status.count()) === 0));
    await call("testonsave.start", { folder: project, command: "sleep 2; npm test" });
    await status.waitFor();
    check("the first run doesn't say they pass before it ends", (await status.textContent()).includes(t.running) && (await status.getAttribute("class")) === "tests-status unknown running", await status.textContent());
    check("and then it does", await is("passed"));
    await call("testonsave.stop", { folder: project });
    await leave();
    await leave();
  },
  async "pixel-quest"() {
    await until(() => page.evaluate(() => document.fonts.ready.then(() => true)));
    await call("agent.ui.open", { placement: "tab", cwd: project, focus: true });
    const input = page.locator(".ag-composer textarea, .ag-composer [contenteditable]").first();
    await input.click({ timeout: 15_000 });
    await page.keyboard.type(SAID.question);
    await page.keyboard.press("Enter");
    await page.getByText(SAID.answer.slice(0, 20)).first().waitFor();
    await sleep(1500);
    await shot("pixel-quest");
    await call("tab.close", { tab_id: (await snapshot()).focused_tab_id });
    check("the theme's accent color is used", (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--hd-accent").trim())) === "#a93324");
  },
  async paper() {
    check("the theme's accent color is used", await until(async () => (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--hd-accent").trim())) === "#1f4e8c"));
    await shot("paper");
  },
  async "desk-layout"() {
    for (const line of ["cat src/planets.js", "git --no-pager log --stat", "cat src/draw.js"]) {
      const { root_pane: pane } = await call("tab.create", { cwd: project, focus: false });
      await sleep(600);
      await call("pane.send_text", { pane_id: pane.pane_id, text: `clear; ${line}\r` });
    }
    await page.locator(".desk-sheet.middle").waitFor();
    check("the other panes are around the middle one", await until(async () => (await page.locator(".desk-sheet.small").count()) === 3), await page.locator(".desk-sheet").count());
    check("the sidebar isn't there", !(await page.locator("#sidebar").isVisible()));
    await sleep(1000);
    await shot("desk-layout");
    const before = (await snapshot()).focused_pane_id;
    await page.locator(".desk-sheet.small").first().click();
    check("clicking one brings it to the middle", await until(async () => (await snapshot()).focused_pane_id !== before));
    for (const { tab_id: tab } of (await snapshot()).tabs.slice(1)) await call("tab.close", { tab_id: tab });
    const { workspace } = await call("workspace.create", { cwd: project, label: "garden", focus: false });
    const title = page.locator(".desk-team");
    await page.locator(".desk-top .desk-button").nth(1).click();
    check("the right arrow goes to the next workspace", await until(async () => (await title.textContent()) === "garden"), await title.textContent());
    await page.locator(".desk-top .desk-button").first().click();
    check("the left arrow goes back", await until(async () => (await title.textContent()) === "orbit"), await title.textContent());
    await call("workspace.close", { workspace_id: workspace.workspace_id });
  },
  async "block-world"() {
    await act("example.block-world.play");
    const canvas = page.locator("canvas:visible").first();
    await canvas.waitFor();
    await sleep(2500);
    await shot("block-world");
    const before = await canvas.screenshot();
    await page.keyboard.down("ArrowRight");
    await sleep(600);
    await page.keyboard.up("ArrowRight");
    check("the arrow keys look around", !before.equals(await canvas.screenshot()));
    await page.keyboard.down("ArrowLeft");
    await sleep(600);
    await page.keyboard.up("ArrowLeft");
    const pane = (await snapshot()).panes.find(({ kind }) => kind === "terminal").pane_id;
    await page.keyboard.press("e");
    await page.keyboard.type("echo block-$((20+3))");
    await page.keyboard.press("Enter");
    check("E types in the terminal", await until(async () => (await call("pane.read", { pane_id: pane, source: "visible" })).read.text.includes("block-23")));
    await page.keyboard.press("Escape");
    const { root_pane: second } = await call("tab.create", { cwd: project, focus: false });
    await sleep(700);
    await call("pane.close", { pane_id: pane });
    await sleep(900);
    await page.keyboard.press("e");
    await page.keyboard.type("echo second-$((40+2))");
    await page.keyboard.press("Enter");
    check("when its terminal closes, another takes its place", await until(async () => (await call("pane.read", { pane_id: second.pane_id, source: "visible" })).read.text.includes("second-42")));
    await page.keyboard.press("Escape");
    await page.keyboard.down("ArrowDown");
    await sleep(500);
    await page.keyboard.up("ArrowDown");
    await sleep(400);
    const ground = await canvas.screenshot();
    await page.keyboard.press("f");
    await sleep(400);
    const broken = await canvas.screenshot();
    check("F breaks a block", !ground.equals(broken));
    await page.keyboard.press("3");
    await page.keyboard.press("g");
    await sleep(400);
    const placed = await canvas.screenshot();
    check("G places one", !placed.equals(broken) && !placed.equals(ground));
    await call("tab.close", { tab_id: (await snapshot()).focused_tab_id });
  },
  async snake() {
    const t = textsOf("snake");
    await act("example.snake.play");
    await page.locator(".popup-frame .xterm-screen").waitFor();
    await sleep(900);
    await page.keyboard.press("ArrowDown");
    await sleep(500);
    await shot("snake");
    const { focused_workspace_id: workspace } = await snapshot();
    const texts = await Promise.all(Array.from({ length: 99 }, (_, at) => call("pane.read", { pane_id: env.shared.paneId(workspace, at + 1), source: "visible" }).then(({ read }) => read.text, () => "")));
    const drawn = texts.find((text) => text.includes("┌──")) ?? "";
    check("the game is drawn in the popup", drawn.includes(`${t.score} 0`), drawn || "no text");
    await page.keyboard.press("q");
    check("Q closes it", await until(async () => (await page.locator(".popup-frame").count()) === 0));
  },
};

try {
  for (const [name, run] of Object.entries(parts)) {
    if (only.length > 0 && !only.includes(name)) continue;
    console.log(`\n${name}`);
    await clean();
    await type("clear; git --no-pager log --oneline --all; node test/run.js");
    const { plugin } = await call("plugin.link", { path: join(pluginsFolder, name) });
    await sleep(1200);
    try {
      await run();
    } catch (error) {
      check(`${name} runs to the end`, false, error.message);
      await fail(name);
      await leave();
    }
    await call("plugin.disable", { plugin_id: plugin.plugin_id });
    await sleep(500);
  }
  check("no errors in the window", errors.length === 0, errors.join("\n"));
} finally {
  await env.stop();
  talks.close();
}
console.log(`\n${results.count - results.failed}/${results.count}`);
process.exit(results.failed ? 1 : 0);
