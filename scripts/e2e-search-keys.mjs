import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { shotRoot, testEnv, tmpRoot } from "./test-env.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const env = await testEnv("dext4", { home: join(tmpRoot, "dev-ext-home", "dext4"), freshHome: true });
const { home: fakeHome, configDir } = env;
const bin = env.bin;
const { requestOnce } = env.shared;
env.seedUsage();
env.seedSessions(env.work("past"));

const keys = [
  ["prefix+f", "handler.search.open"],
  ["prefix+shift+i", "handler.side.toggle-folder"],
];
writeFileSync(join(configDir, "config.toml"), `[ui]\ntab_bar_right = [ { type = "command", command = "echo ready", interval_seconds = 30, timeout_seconds = 5 } ]\n\n` + keys.map(([key, command]) => `[[keys.command]]\nkey = "${key}"\ntype = "plugin_action"\ncommand = "${command}"\n`).join("\n"));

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
  const path = join(shotDir, `handler-dev-ext3-${name}.png`);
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
const closePlugins = async () => {
  await closeSearch();
  await requestOnce("popup.close").catch(() => undefined);
  for (const pane of (await snapshot()).panes.filter((p) => p.kind === "plugin")) await requestOnce("pane.close", { pane_id: pane.pane_id }).catch(() => undefined);
  await requestOnce("tab.focus", { tab_id: repoTab.tab.tab_id }).catch(() => undefined);
  await requestOnce("pane.focus", { pane_id: shell }).catch(() => undefined);
  await sleep(500);
  await page.click(`.pane[data-pane-id="${shell}"] .xterm-screen`);
};
const query = page.locator(".search-input input");
const rows = page.locator(".search-panel .search-row");
const selectedText = () => page.locator(".search-panel .search-row.selected").textContent();
const chipText = async () => (await page.locator(".search-chip.active").allTextContents()).join("|");
await attempt("P-051·P-052·P-053 the other search window keys", async () => {
  for (let i = 1; i <= 24; i += 1) await requestOnce("tab.create", { workspace_id: (await snapshot()).focused_workspace_id, focus: false, label: `many ${i}` });
  await sleep(500);
  await prefix(page, "f");
  await page.waitForSelector(".search-panel");
  const order = ["모두"];
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press("Tab");
    order.push(await chipText());
  }
  check("P-051 tab goes through the kinds and back to the first", order.join(",") === "모두,워크스페이스·탭·칸,대화,파일,파일 내용,설정·명령,모두", order.join(","));
  await page.keyboard.press("Shift+Tab");
  check("P-051 shift+tab goes to the previous kind", (await chipText()) === "설정·명령", await chipText());
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await sleep(300);
  const first = await selectedText();
  await page.keyboard.press("ArrowDown");
  const second = await selectedText();
  await page.keyboard.press("ArrowUp");
  const back = await selectedText();
  check("P-052 ↓·↑", first !== second && back === first, `${first} / ${second}`);
  for (const [key, label] of [["Control+n", "ctrl+n"], ["Control+j", "ctrl+j"]]) {
    await page.keyboard.press(key);
    check(`P-052 ${label} moves down`, (await selectedText()) === second, await selectedText());
    await page.keyboard.press("ArrowUp");
  }
  await page.keyboard.press("ArrowDown");
  for (const [key, label] of [["Control+p", "ctrl+p"], ["Control+k", "ctrl+k"]]) {
    await page.keyboard.press(key);
    check(`P-052 ${label} moves up`, (await selectedText()) === first, await selectedText());
    await page.keyboard.press("ArrowDown");
  }
  await page.keyboard.press("ArrowUp");
  const all = await rows.allTextContents();
  await page.keyboard.press("PageDown");
  check("P-052 pgdn turns a page", (await selectedText()) === all[Math.min(8, all.length - 1)], `${all.length}줄, ${await selectedText()}`);
  await page.keyboard.press("PageUp");
  check("P-052 pgup", (await selectedText()) === first);
  await rows.nth(1).hover();
  await sleep(200);
  check("P-052 hovering chooses a row", (await selectedText()) === second, await selectedText());
  await rows.nth(1).hover();
  await page.mouse.wheel(0, 300);
  await sleep(300);
  check("P-052 the wheel scrolls the list", (await page.locator(".search-results").evaluate((list) => list.scrollTop)) > 0);
  for (const tab of (await snapshot()).tabs.filter((entry) => entry.label.startsWith("many "))) await requestOnce("tab.close", { tab_id: tab.tab_id });
  await query.click();
  await page.keyboard.type("abc");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+d");
  check("P-053 ctrl+d deletes a character", (await query.inputValue()) === "ab", await query.inputValue());
  await query.fill("");
  await page.keyboard.type("server logs");
  await sleep(300);
  await rows.first().click();
  await sleep(800);
  const now = await snapshot();
  check("P-052 a click goes straight to the tab", (await page.locator(".search-panel").count()) === 0 && now.tabs.find((tab) => tab.tab_id === now.focused_tab_id)?.label === "server logs");
  for (const key of ["Control+c", "Control+g"]) {
    await prefix(page, "f");
    const opened = await page.locator(".search-panel").count();
    await page.keyboard.press(key);
    await sleep(200);
    check(`P-052 ${key.toLowerCase().replace("control", "ctrl")} closes it`, opened === 1 && (await page.locator(".search-panel").count()) === 0);
  }
});
await closePlugins();

await sleep(1500);
await app.close();
await requestOnce("server.stop").catch(() => undefined);
await env.stop();
log("result", `${results.filter((r) => r.ok).length}/${results.length} ok`);
