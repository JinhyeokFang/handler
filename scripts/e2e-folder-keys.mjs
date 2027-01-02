import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { shotRoot, testEnv, tmpRoot } from "./test-env.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const env = await testEnv("dext2", { home: join(tmpRoot, "dev-ext-home", "dext2"), freshHome: true });
const { home: fakeHome, configDir } = env;
const bin = env.bin;
const { requestOnce } = env.shared;
const past = env.work("past");
env.seedSessions(past);

const keys = [
  ["prefix+f", "handler.search.open"],
  ["prefix+shift+i", "handler.side.toggle-folder"],
  ["prefix+shift+v", "handler.side.toggle-folder"],
  ["prefix+shift+f", "handler.side.folder-tab"],
  ["prefix+shift+g", "handler.side.folder-at"],
  ["cmd+i", "handler.side.toggle-folder"],
  ["cmd+shift+e", "handler.side.toggle-folder"],
];
writeFileSync(join(configDir, "config.toml"), keys.map(([key, command]) => `[[keys.command]]\nkey = "${key}"\ntype = "plugin_action"\ncommand = "${command}"\n`).join("\n"));

const repo = join(configDir, "repo");
mkdirSync(join(repo, "src"), { recursive: true });
writeFileSync(join(repo, "README.md"), "# Handler test\n\nThis line has a typo hear.\n\n- one\n- two\n");
writeFileSync(join(repo, "src", "app.ts"), "export function add(a: number, b: number): number {\n  return a + b;\n}\n");
writeFileSync(join(repo, "notes.py"), "print('hello')\n");
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
git("init", "-q", "-b", "main");
git("add", ".");
git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
writeFileSync(join(repo, "src", "app.ts"), "export function add(a: number, b: number): number {\n  return a + b + 0;\n}\n");
writeFileSync(join(repo, "new.md"), "# New\n");

const appDir = join(root, "packages", "app");
const shotDir = shotRoot;
const results = [];
const log = (label, value) => console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  log(ok ? "ok" : "FAIL", `${name}${detail ? ` (${detail})` : ""}`);
};
const shot = async (page, name) => {
  const path = join(shotDir, `handler-dev-ext2-${name}.png`);
  await page.screenshot({ path });
  log("screenshot", path);
};
const snapshot = async () => (await requestOnce("session.snapshot")).snapshot;
const prefix = async (page, key) => {
  await page.keyboard.press("Control+b");
  await sleep(80);
  await page.keyboard.press(key);
  await sleep(1200);
};
const attempt = async (name, work) => {
  try {
    await work();
  } catch (error) {
    check(name, false, String(error?.message ?? error).split("\n")[0]);
    await shot(page, `fail-${name.replace(/[^A-Za-z0-9-]+/g, "_")}`).catch(() => undefined);
    await requestOnce("popup.close").catch(() => undefined);
    for (const pane of (await snapshot()).panes.filter((p) => p.kind === "plugin")) await requestOnce("pane.close", { pane_id: pane.pane_id }).catch(() => undefined);
  }
};

const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", appDir], env: { ...process.env } });
await app.evaluate(({ app: electronApp, BrowserWindow, clipboard, ipcMain }) => {
  let held = "";
  clipboard.writeText = (text) => (held = text);
  clipboard.readText = () => held;
  globalThis.asked = [];
  ipcMain.removeHandler("handler:confirm");
  ipcMain.handle("handler:confirm", (_event, title) => {
    globalThis.asked.push(title);
    return true;
  });
  electronApp.setActivationPolicy("accessory");
  for (const window of BrowserWindow.getAllWindows()) window.blur();
});
const page = await app.firstWindow();
page.setDefaultTimeout(8000);
await page.waitForSelector(".pane .xterm-screen", { timeout: 20_000 });
await sleep(1000);
let snap = await snapshot();
const repoTab = await requestOnce("tab.create", { workspace_id: snap.focused_workspace_id, cwd: repo, focus: true, label: "ABC-12 repo" });
const shell = repoTab.root_pane?.pane_id ?? repoTab.tab?.root_pane_id ?? (await snapshot()).focused_pane_id;
page.on("close", () => log("window", "닫힘"));
page.on("crash", () => log("window", "renderer crash"));
page.on("console", (message) => {
  if (message.type() === "error") log("console", message.text().slice(0, 300));
});
const second = await requestOnce("tab.create", { workspace_id: snap.focused_workspace_id, focus: false, label: "server logs" }).catch(() => null);
await sleep(1500);
await page.click(".pane .xterm-screen");


const pluginPanes = async (id) => (await snapshot()).panes.filter((pane) => pane.plugin?.plugin_id === id);
const closeSearch = async () => {
  for (let i = 0; i < 3 && (await page.locator(".search-panel, .peek-frame, .prompt-dialog").count()) > 0; i += 1) {
    await page.keyboard.press("Escape");
    await sleep(200);
  }
};
const side = (now) => now.panes.find((pane) => pane.plugin?.plugin_id === "handler.side" && pane.tab_id === now.focused_tab_id);
const sideView = async () => {
  const now = await snapshot();
  return side(now) ? now.tabs.find((tab) => tab.tab_id === now.focused_tab_id)?.side?.view : undefined;
};
const SIDE = ".side-view:not(.off) .hx-root";
const closePlugins = async () => {
  await closeSearch();
  await requestOnce("popup.close").catch(() => undefined);
  for (const pane of (await snapshot()).panes.filter((p) => p.kind === "plugin")) await requestOnce("pane.close", { pane_id: pane.pane_id }).catch(() => undefined);
  await requestOnce("pane.focus", { pane_id: shell }).catch(() => undefined);
  await sleep(500);
  await page.click(`.pane[data-pane-id="${shell}"] .xterm-screen`);
};

const query = page.locator(".search-input input");
const rowTexts = () => page.locator(".search-panel .search-row").allTextContents();
await attempt("P-048·P-050·P-053~P-055 search window keys", async () => {
  await prefix(page, "f");
  await page.keyboard.type("serv");
  await page.keyboard.press("Enter");
  await sleep(800);
  await requestOnce("pane.focus", { pane_id: shell });
  await sleep(500);
  await page.click(`.pane[data-pane-id="${shell}"] .xterm-screen`);
  await prefix(page, "f");
  const [first] = await rowTexts();
  check("P-050 without a search, the tab visited last comes first", first.includes("server logs"), first);
  await page.keyboard.type("abc def");
  await page.keyboard.press("Control+w");
  await sleep(200);
  check("P-053 ctrl+w deletes a word", (await query.inputValue()) === "abc ", await query.inputValue());
  await page.keyboard.press("Control+u");
  await sleep(200);
  check("P-053 ctrl+u clears the search", (await query.inputValue()) === "");
  await page.keyboard.type("serv");
  await sleep(300);
  await page.waitForSelector(".search-preview .search-screen");
  const previewed = await page.locator(".search-preview-head").textContent();
  await page.keyboard.press("Control+o");
  const hidden = await page.locator(".search-preview").isHidden();
  await page.keyboard.press("Control+o");
  check("P-048 the chosen pane is previewed and ctrl+o hides and shows it", previewed.includes("server logs") && hidden && (await page.locator(".search-preview").isVisible()), previewed);
  await page.keyboard.press("Control+r");
  await page.waitForSelector(".prompt-dialog");
  await page.keyboard.type(" 2");
  await page.keyboard.press("Enter");
  await sleep(800);
  check("P-055 ctrl+r renames a tab", (await snapshot()).tabs.some((tab) => tab.label === "server logs 2"));
  await query.click();
  await page.keyboard.press("Control+u");
  await page.keyboard.type("logs 2");
  await sleep(300);
  await page.keyboard.press("Delete");
  await sleep(800);
  const asked = await app.evaluate(() => globalThis.asked.at(-1) ?? "");
  check("P-054 delete → confirm → closes the tab", asked.includes("server logs 2") && asked.includes("닫을까요") && !(await snapshot()).tabs.some((tab) => tab.label === "server logs 2"), asked);
});
await closePlugins();

await attempt("P-073·P-074·P-076 file viewer keys", async () => {
  await prefix(page, "Shift+I");
  await page.waitForSelector(`${SIDE} .hx-row`);
  await sleep(1000);
  const view = page.locator(SIDE);
  const saying = () => view.locator(".hx-footer .hx-status").textContent();
  await page.keyboard.press("]");
  await sleep(1000);
  check("P-073 ] opens a changed file in the editor", (await view.locator(".hx-editor").count()) === 1);
  await page.keyboard.press("v");
  await view.locator(".hx-diff-add").first().waitFor();
  const changes = await saying();
  await page.keyboard.press("v");
  await view.locator(".hx-editor").waitFor();
  check("P-073 v switches between changes and syntax colors", changes.startsWith("보기: ") && (await view.locator(".hx-diff-add").count()) === 0 && (await view.locator(".hx-editor .hx-editor-line span").count()) > 0, `${changes} → ${await saying()}`);
  await page.keyboard.press("b");
  await sleep(800);
  check("P-074 b compares with HEAD", (await saying()) === "비교 기준: HEAD", await saying());
  await page.keyboard.press("p");
  await sleep(800);
  check("P-076 p pins", (await view.textContent()).includes("고정: src/app.ts"));
  await page.keyboard.press("Tab");
  await sleep(200);
  check("P-076 Tab puts the cursor in the editor", await page.evaluate(() => document.activeElement?.isContentEditable === true));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await sleep(200);
  await page.keyboard.press("L");
  await sleep(300);
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  check("P-076 L copies path:line", /^src\/app\.ts:\d+$/.test(copied), copied);
  await page.keyboard.press("Z");
  await sleep(800);
  const zoomed = async () => {
    const now = await snapshot();
    return now.layouts.find((layout) => layout.tab_id === now.focused_tab_id)?.zoomed;
  };
  check("P-076 Z zooms the pane", (await zoomed()) === true);
  await page.keyboard.press("Z");
  await sleep(500);
  check("P-076 Z again returns to the original size", (await zoomed()) === false);
  await page.keyboard.press("W");
  await sleep(800);
  const worktrees = await page.locator(".hx-overlay-box .hx-row").allTextContents();
  check("P-076 W lists worktrees", worktrees.some((row) => row.includes("지금")), worktrees.join(" | "));
  await page.keyboard.press("Escape");
  await shot(page, "viewer-pin");
});
await closePlugins();

await attempt("P-077 file viewer actions", async () => {
  await prefix(page, "Shift+F");
  await sleep(1500);
  let snap2 = await snapshot();
  const tabViewer = (await pluginPanes("handler.side")).find((pane) => pane.plugin.entrypoint_id === "view" && pane.plugin.params.view === "folder");
  check("P-077 open-file-viewer-tab opens a new tab", !!tabViewer && snap2.tabs.length >= 3);
  await requestOnce("pane.focus", { pane_id: shell });
  await sleep(500);
  await page.click(`.pane[data-pane-id="${shell}"] .xterm-screen`);
  await prefix(page, "Shift+F");
  await sleep(1000);
  snap2 = await snapshot();
  check("P-077 calling it again goes to that tab", snap2.focused_tab_id === tabViewer.tab_id);
  await closePlugins();
  await prefix(page, "Shift+G");
  await page.waitForSelector(".hx-root .hx-input", { timeout: 5000 });
  await page.locator(".hx-root .hx-input").fill(`${repo}/sr`);
  await page.keyboard.press("Tab");
  await sleep(500);
  const completed = await page.locator(".hx-root .hx-input").inputValue();
  check("P-077 open-file-viewer-at completes with Tab", completed.endsWith("/src/"), completed);
  await page.keyboard.press("Enter");
  await sleep(1500);
  const opened = (await pluginPanes("handler.side")).find((pane) => pane.plugin.entrypoint_id === "file-viewer");
  check("P-077 that folder opens in a split", opened?.plugin?.params?.root?.endsWith("/repo/src"), JSON.stringify(opened?.plugin?.params?.root));
});
await closePlugins();

await attempt("P-088 old VS Code keys", async () => {
  await prefix(page, "Shift+V");
  await page.waitForSelector(`${SIDE} .hx-row`);
  check("P-088 prefix+shift+v opens the folder in the side panel", (await sideView()) === "folder" && (await page.locator("webview").count()) === 0, await sideView());
});
await closePlugins();

await attempt("Cmd keys", async () => {
  const cases = [
    ["Meta+i", async () => (await sideView()) === "folder", "U-052 cmd+i 파일 뷰어"],
    ["Meta+Shift+E", async () => (await sideView()) === "folder", "U-053 cmd+shift+e 폴더"],
  ];
  for (const [key, test, name] of cases) {
    await page.keyboard.press(key);
    await sleep(1500);
    check(name, await test());
    await closePlugins();
  }
});
await closePlugins();

await sleep(2000);
await app.close();
await requestOnce("server.stop").catch(() => undefined);
log("result", `${results.filter((r) => r.ok).length}/${results.length} ok`);
