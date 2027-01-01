import { _electron as electron } from "playwright";
import { build } from "esbuild";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { guardedShared, shotRoot } from "./test-env.mjs";
import { approvalCss } from "../packages/app/approval-css-plugin.mjs";
import { locales, localesDir } from "../packages/app/locales-plugin.mjs";
import { ownHome } from "./own-home.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const appDir = join(repo, "packages/app");
const outDir = join(appDir, "dist-dev-ui");
const configDir = process.env.HANDLER_CONFIG_DIR ?? join(repo, ".tmp/dev-ui");
for (const key of Object.keys(process.env)) if (/^HANDLER?_/.test(key) || key.startsWith("HERDR_")) delete process.env[key];
process.env.HANDLER_CONFIG_DIR = configDir;
const testHome = join(configDir, "home");
ownHome(testHome);
mkdirSync(testHome, { recursive: true });
const { requestOnce, apiSocketPath } = await guardedShared();
if (!configDir.startsWith(join(repo, ".tmp/dev-ui"))) throw new Error(`refusing to run: HANDLER_CONFIG_DIR ${configDir} is outside ${join(repo, ".tmp/dev-ui*")}`);
if (!apiSocketPath().startsWith(configDir)) throw new Error(`refusing to run: socket ${apiSocketPath()} is outside ${configDir}`);
const shotDir = shotRoot;
const results = [];
const log = (label, value) => console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

async function bundle() {
  mkdirSync(outDir, { recursive: true });
  const stubAgent = process.argv.includes("--stub-agent");
  const plugins = stubAgent
    ? [
        {
          name: "stub-agent",
          setup(b) {
            b.onResolve({ filter: /panes\/agent\/index\.js$/ }, () => ({ path: "stub-agent", namespace: "stub" }));
            b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export {};", loader: "ts" }));
          },
        },
      ]
    : [];
  await Promise.all([
    build({ entryPoints: [join(appDir, "src/main/main.ts")], outfile: join(outDir, "main.js"), bundle: true, platform: "node", format: "esm", target: "node22", external: ["electron", "@handler/daemon"], logLevel: "error" }),
    build({ entryPoints: [join(appDir, "src/preload/window.ts")], outfile: join(outDir, "window.cjs"), bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"], logLevel: "error" }),
    build({ entryPoints: [join(appDir, "src/renderer/app.ts")], outfile: join(outDir, "renderer.js"), bundle: true, platform: "browser", format: "iife", external: ["font-finder", "util"], target: "chrome130", loader: { ".css": "css" }, logLevel: "error", plugins: [...plugins, locales, approvalCss] }),
  ]);
  copyFileSync(join(appDir, "src/renderer/index.html"), join(outDir, "index.html"));
  cpSync(localesDir, join(outDir, "locales"), { recursive: true });
}

async function snapshot() {
  return (await requestOnce("client.state").catch(() => null)) ?? (await requestOnce("session.snapshot"));
}

async function snap() {
  const r = await requestOnce("session.snapshot");
  return r.snapshot;
}

async function shot(page, name) {
  const path = join(shotDir, `handler-dev-ui-${name}.png`);
  await page.screenshot({ path });
  log("screenshot", path);
}

async function press(page, ...keys) {
  for (const key of keys) {
    await page.keyboard.press(key);
    await sleep(120);
  }
  await sleep(400);
}

async function prefix(page, key) {
  await press(page, "Control+b", key);
}

await bundle();
mkdirSync(configDir, { recursive: true });
for (const name of ["session.json", "session-snapshots"]) rmSync(join(configDir, name), { recursive: true, force: true });
const restoreConfig = () => cpSync(join(repo, "scripts/fixtures/config.toml"), join(configDir, "config.toml"));
restoreConfig();

mkdirSync(testHome, { recursive: true });
const launchEnv = { ...process.env, HANDLER_CONFIG_DIR: configDir, ZDOTDIR: testHome };
for (const key of Object.keys(process.env).filter((name) => name.startsWith("CLAUDE"))) delete launchEnv[key];
const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(outDir, "main.js")], env: launchEnv });
await app.evaluate(({ dialog }) => {
  globalThis.__devUiConfirms = [];
  dialog.showMessageBox = async (...args) => {
    const options = args.length > 1 ? args[1] : args[0];
    globalThis.__devUiConfirms.push({ message: options.message, detail: options.detail });
    return { response: 1, checkboxChecked: false };
  };
});
const page = await app.firstWindow();
const consoleErrors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") consoleErrors.push(msg.text());
});
page.on("pageerror", (err) => consoleErrors.push(String(err)));
try {
  await page.waitForSelector(".pane.focused .xterm-screen", { timeout: 30_000 });
  await sleep(1500);
  await shot(page, "1-start");
  check("sidebar teams heading", (await page.textContent(".sidebar-spaces .sidebar-heading"))?.includes("워크스페이스") ?? false);
  check("sidebar agents heading", (await page.textContent(".sidebar-agents .sidebar-heading"))?.includes("에이전트") ?? false);

  let s = await snap();
  const startPanes = s.panes.length;
  await page.click(".pane.focused .pane-body");
  await press(page, "Meta+ArrowRight");
  await page.waitForSelector(".launcher-row");
  await press(page, "t");
  await sleep(1200);
  s = await snap();
  check("cmd+right splits vertical", s.panes.length === startPanes + 1, `panes ${startPanes} -> ${s.panes.length}`);
  check("split layout drawn", (await page.$$(".split-right")).length > 0);
  await page.click(".pane.focused .pane-body");
  await page.keyboard.insertText("echo '한글 너비 시험: 좋아하는 색은 무엇인가요 abc'");
  await press(page, "Enter");
  await sleep(600);
  await shot(page, "2-split");

  await prefix(page, "Shift+Slash");
  check("prefix+? opens help", (await page.$(".help-panel")) !== null);
  await press(page, "Slash");
  await page.keyboard.insertText("나누기");
  await sleep(300);
  const helpText = await page.textContent(".help-list");
  check("help filter /split", (helpText ?? "").includes("오른쪽으로 나누기") && !(helpText ?? "").includes("새 탭"));
  await shot(page, "3-help");
  await press(page, "Escape", "Escape", "Escape");
  check("help closes", (await page.$(".help-panel")) === null);

  await prefix(page, "g");
  check("prefix+g opens goto", (await page.textContent(".goto-panel .overlay-title"))?.includes("이동") ?? false);
  await shot(page, "4-goto");
  await press(page, "Escape");

  await prefix(page, "s");
  check("prefix+s opens settings", (await page.$(".settings-panel")) !== null);
  await shot(page, "5-settings");
  await press(page, "Escape");

  const tabsBefore = (await snap()).tabs.length;
  await press(page, "Meta+t");
  const kinds = await page.locator(".launcher-label").allTextContents();
  check("cmd+t asks what to open", kinds.join() === "터미널,Claude,Claude에게 작업 맡기기…,다른 에이전트…,파일,폴더,변경,콘솔,작업", kinds.join());
  await press(page, "t");
  check("cmd+t opens new tab prompt", (await page.textContent(".prompt-dialog .dialog-title"))?.includes("새 탭") ?? false);
  await page.keyboard.press("Control+u");
  await page.keyboard.type("todo-web/list·item(3000)");
  await press(page, "Enter");
  await sleep(500);
  s = await snap();
  check("new tab created with label", s.tabs.length === tabsBefore + 1 && s.tabs.some((t) => t.label === "todo-web/list·item(3000)"), JSON.stringify(s.tabs.map((t) => t.label)));

  await press(page, "Meta+r");
  check("cmd+r opens rename tab", (await page.textContent(".prompt-dialog .dialog-title"))?.toLowerCase().includes("탭 이름 변경") ?? false);
  await page.keyboard.press("Control+u");
  await page.keyboard.insertText("🌧시험");
  await press(page, "Enter");
  await sleep(500);
  s = await snap();
  check("tab renamed with emoji/korean", s.tabs.some((t) => t.label === "🌧시험"));
  await shot(page, "6-tabs");

  await press(page, "Control+Tab");
  await sleep(300);
  const s2 = await snap();
  check("ctrl+tab next tab", s2.focused_tab_id !== s.focused_tab_id);
  await press(page, "Control+Shift+Tab");
  await sleep(300);
  check("ctrl+shift+tab previous tab", (await snap()).focused_tab_id === s.focused_tab_id);

  await prefix(page, "1");
  await sleep(300);
  await prefix(page, "z");
  await sleep(400);
  check("prefix+1 then prefix+z zoom shows zoom badge", (await page.$(".tab-item.focused .zoom-badge")) !== null);
  check("zoom shows one pane", (await page.$$("#panes .pane")).length === 1);
  await shot(page, "6b-zoom");
  await prefix(page, "z");
  await sleep(300);
  check("unzoom shows all panes", (await page.$$("#panes .pane")).length > 1);

  await prefix(page, "BracketLeft");
  check("prefix+[ copy mode bar", (await page.textContent("#modebar"))?.includes("복사 모드") ?? false);
  await shot(page, "7-copy");
  await press(page, "q");
  check("copy mode exits", (await page.$("#modebar.hidden")) !== null);

  await press(page, "Control+b");
  check("prefix shows PREFIX bar", (await page.textContent("#modebar"))?.includes("명령") ?? false);
  await press(page, "Escape");

  await prefix(page, "b");
  const sidebarClass = await page.getAttribute("#sidebar", "class");
  check("prefix+b collapses sidebar", sidebarClass === "collapsed", String(sidebarClass));
  await shot(page, "8-collapsed");
  await prefix(page, "b");

  await prefix(page, "w");
  check("prefix+w navigate mode", (await page.textContent("#modebar"))?.includes("탐색") ?? false);
  await press(page, "Escape");

  const panesBefore = (await snap()).panes.length;
  await page.click(".pane.focused .pane-body");
  await press(page, "Meta+w");
  await sleep(600);
  const after = await snap();
  check("cmd+w closes pane", after.panes.length === panesBefore - 1, `${panesBefore} -> ${after.panes.length}`);

  await press(page, "Meta+e");
  check("cmd+e does nothing", (await page.$(".layer-backdrop")) === null);
  await shot(page, "9-end");

  const { readFileSync, writeFileSync, existsSync: exists, rmSync } = await import("node:fs");
  const cfgPath = join(configDir, "config.toml");
  const original = readFileSync(cfgPath, "utf8");
  const marker = join(configDir, "shell-key-ran");
  rmSync(marker, { force: true });
  const extra = original
    .replace("[theme]", '[theme]\nname = "dracula"')
    .replace('status_indicators = "symbols"', 'status_indicators = "symbols"\ntab_bar_position = "bottom"\npane_gaps = false\nwindow_title = "T:{workspace}/{tab}"')
    .concat(`\n[[keys.command]]\nkey = "prefix+alt+x"\ntype = "shell"\ncommand = "touch '${marker}'"\ndescription = "dev-ui shell test"\n`);
  writeFileSync(cfgPath, extra);
  await prefix(page, "Shift+r");
  await sleep(1500);
  const accent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--hd-accent").trim());
  check("reload: theme dracula accent", accent === "#bd93f9", accent);
  check("reload: tab bar bottom", (await page.getAttribute("#tabs", "class"))?.includes("bottom") ?? false);
  check("reload: pane gaps off", !((await page.getAttribute("#panes", "class")) ?? "").includes("gaps"));
  const title = await page.title();
  check("reload: window title format", title.startsWith("T:"), title);
  await page.click(".pane.focused .pane-body");
  await press(page, "Control+b", "Alt+x");
  await sleep(1500);
  check("custom shell command key runs", exists(marker));
  await prefix(page, "Shift+Slash");
  check("help lists custom command", ((await page.textContent(".help-list")) ?? "").includes("dev-ui shell test"));
  await press(page, "Escape");
  await shot(page, "10-config-reloaded");
  writeFileSync(cfgPath, original);
  await prefix(page, "Shift+r");
  await sleep(800);

  const more = original
    .replace('delivery = "system"', 'delivery = "handler"')
    .replace('status_indicators = "symbols"', 'status_indicators = "symbols"\nhide_tab_bar_when_single_tab = true\nsidebar_collapsed_mode = "hidden"')
    .concat(`\n[[keys.command]]\nkey = "prefix+alt+p"\ntype = "popup"\ncommand = "echo POPUP-OK; sleep 30"\nwidth = 40\nheight = "50%"\n`);
  writeFileSync(cfgPath, more);
  await prefix(page, "Shift+r");
  await sleep(1200);
  log("notification.show", await requestOnce("notification.show", { title: "dev-ui toast", body: "body text" }).catch((e) => String(e)));
  await sleep(600);
  check("notification event shows in-app toast (delivery=handler)", ((await page.textContent("#toasts")) ?? "").includes("dev-ui toast"));
  await shot(page, "11-toast");
  await press(page, "Control+b", "Alt+p");
  await page.waitForSelector(".popup-frame", { timeout: 8000 }).catch(() => null);
  const popupFrame = await page.$(".popup-frame");
  check("type=popup key opens popup", popupFrame !== null);
  if (!popupFrame) {
    await shot(page, "12-popup-missing");
    log("popup state", await page.evaluate(() => ({ mode: window.__handlerDebug.mode(), popup: window.__handlerDebug.popupPane(), view: window.__handlerDebug.view(), keys: window.__handlerDebug.keymapDiagnostics(), focus: document.activeElement?.className })));
    log("daemon after the popup", (await requestOnce("session.snapshot")).snapshot.panes.map((pane) => pane.pane_id));
  }
  if (popupFrame) await shot(page, "12-popup");
  await requestOnce("popup.close").catch(() => undefined);
  await sleep(500);
  check("popup.close closes popup", (await page.$(".popup-frame")) === null);

  await requestOnce("workspace.create", { focus: true, label: "single" });
  await sleep(800);
  check("hide_tab_bar_when_single_tab hides tab bar", ((await page.getAttribute("#tabs", "class")) ?? "").includes("hidden"));
  await page.click(".pane.focused .pane-body");
  await press(page, "Meta+w");
  await sleep(600);
  const asked = await app.evaluate(() => globalThis.__devUiConfirms ?? []);
  check("closing last pane of workspace asks confirm", asked.some((a) => a.message === "워크스페이스를 닫을까요?" && a.detail.startsWith("single — ")), JSON.stringify(asked));
  await prefix(page, "b");
  check("collapsed_mode hidden removes sidebar", ((await page.getAttribute("#sidebar", "class")) ?? "") === "hidden");
  await prefix(page, "b");
  const list = await snap();
  const order = list.workspaces.map((w) => w.workspace_id);
  const items = page.locator(".workspace-item");
  if ((await items.count()) >= 2) {
    await items.last().dragTo(items.first(), { targetPosition: { x: 10, y: 2 } });
    await sleep(800);
    const after = (await snap()).workspaces.map((w) => w.workspace_id);
    check("drag workspace reorders", after[0] === order[order.length - 1], JSON.stringify([order, after]));
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(440, 700));
  await sleep(800);
  const narrow = await page.evaluate(() => ({ w: window.innerWidth, cell: getComputedStyle(document.documentElement).getPropertyValue("--cell-w"), mobile: document.body.classList.contains("mobile") }));
  check("narrow window switches to mobile layout", narrow.mobile, JSON.stringify(narrow));
  await shot(page, "14-mobile");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 900));
  await sleep(600);
  writeFileSync(cfgPath, original);
  await prefix(page, "Shift+r");
  await sleep(800);
} catch (error) {
  console.error(error);
  await shot(page, "error").catch(() => undefined);
} finally {
  restoreConfig();
  log("console errors", consoleErrors.slice(0, 10));
  const failed = results.filter((r) => !r.ok).length;
  log("result", `${results.length - failed}/${results.length} passed`);
  await app.close().catch(() => undefined);
  if (!process.argv.includes("--keep-daemon")) await requestOnce("server.stop").catch(() => undefined);
}
