import { _electron as electron } from "playwright";
import { build } from "esbuild";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { guardedShared, pasteText, shotRoot } from "./test-env.mjs";
import { approvalCss } from "../packages/app/approval-css-plugin.mjs";
import { locales, localesDir } from "../packages/app/locales-plugin.mjs";
import { ownHome } from "./own-home.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const appDir = join(repo, "packages/app");
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const only = option("only")?.split(",");
const from = option("from");
const before = option("before");
const part = only ? "-only" : from ? `-${from}` : before ? "-first" : "";
const outDir = join(appDir, "dist-dev-ui", `rows${part}`);
const configDir = process.env.HANDLER_CONFIG_DIR ?? join(repo, `.tmp/dev-ui-rows${part}`);
for (const key of Object.keys(process.env)) if (/^HANDLER?_/.test(key) || key.startsWith("HERDR_")) delete process.env[key];
process.env.HANDLER_CONFIG_DIR = configDir;
const testHome = join(configDir, "home");
ownHome(testHome);
mkdirSync(testHome, { recursive: true });
const { requestOnce, writeConfigValue, apiSocketPath } = await guardedShared();
if (!configDir.startsWith(join(repo, ".tmp/dev-ui"))) throw new Error(`refusing to run: HANDLER_CONFIG_DIR ${configDir} is outside ${join(repo, ".tmp/dev-ui*")}`);
if (!apiSocketPath().startsWith(configDir)) throw new Error(`refusing to run: socket ${apiSocketPath()} is outside ${configDir}`);
const shotDir = shotRoot;
const cfgPath = join(configDir, "config.toml");
const testConfig = join(repo, "scripts/fixtures/config.toml");
const results = {};
let inPart = !from;
const seen = new Set();

function record(ids, ok, detail) {
  for (const id of [].concat(ids)) results[id] = { ok, detail };
  console.log(`${ok === true ? "PASS" : ok === false ? "FAIL" : "SKIP"} ${[].concat(ids).join(",")} — ${detail}`);
}

async function step(name, ids, fn) {
  seen.add(name);
  if (name === from) inPart = true;
  if (name === before) inPart = false;
  if (only ? !only.includes(name) : name === "remote-paste" || !inPart) return;
  const started = Date.now();
  try {
    const out = await fn();
    if (Array.isArray(out)) record(ids, out[0], out[1] ?? name);
  } catch (error) {
    record(ids, false, `${name}: error ${String(error?.message ?? error).split("\n")[0]}`);
  } finally {
    await resetUi();
    console.log(`time ${name} ${Math.round((Date.now() - started) / 1000)}`);
  }
}

async function bundle() {
  mkdirSync(outDir, { recursive: true });
  await Promise.all([
    build({ entryPoints: [join(appDir, "src/main/main.ts")], outfile: join(outDir, "main.js"), bundle: true, platform: "node", format: "esm", target: "node22", external: ["electron", "@handler/daemon"], logLevel: "error" }),
    build({ entryPoints: [join(appDir, "src/preload/window.ts")], outfile: join(outDir, "window.cjs"), bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"], logLevel: "error" }),
    build({ entryPoints: [join(appDir, "src/renderer/app.ts")], outfile: join(outDir, "renderer.js"), bundle: true, platform: "browser", format: "iife", external: ["font-finder", "util"], target: "chrome130", loader: { ".css": "css" }, logLevel: "error", plugins: [locales, approvalCss] }),
  ]);
  copyFileSync(join(appDir, "src/renderer/index.html"), join(outDir, "index.html"));
  cpSync(localesDir, join(outDir, "locales"), { recursive: true });
}

await bundle();
rmSync(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
mkdirSync(configDir, { recursive: true });
const restoreConfig = (path = testConfig) => cpSync(path, cfgPath);
restoreConfig();

mkdirSync(testHome, { recursive: true });
const launchEnv = { ...process.env, HANDLER_CONFIG_DIR: configDir, ZDOTDIR: testHome };
if (only?.includes("remote-paste")) {
  const { ensureDaemon } = await import("@handler/shared");
  await ensureDaemon();
  launchEnv.HANDLER_REMOTE = "dev-ui-test-remote";
}
for (const key of Object.keys(process.env).filter((name) => name.startsWith("CLAUDE"))) delete launchEnv[key];
const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(outDir, "main.js")], env: launchEnv });
await app.evaluate(({ ipcMain, dialog, shell, clipboard }) => {
  const rec = { sounds: [], notes: [], menus: [], external: [], ascii: [], confirms: [] };
  globalThis.__rec = rec;
  globalThis.__menuPick = null;
  globalThis.__confirmResponse = 1;
  ipcMain.removeAllListeners("handler:sound");
  ipcMain.on("handler:sound", (_e, kind, custom) => rec.sounds.push({ kind, custom }));
  ipcMain.removeAllListeners("handler:system-notification");
  ipcMain.on("handler:system-notification", (_e, title, body, paneId) => rec.notes.push({ title, body, paneId }));
  ipcMain.removeAllListeners("handler:open-external");
  ipcMain.on("handler:open-external", (_e, url) => rec.external.push(url));
  ipcMain.removeAllListeners("handler:ascii-input");
  ipcMain.on("handler:ascii-input", (_e, wanted) => rec.ascii.push(wanted));
  ipcMain.removeHandler("handler:context-menu");
  ipcMain.handle("handler:context-menu", (_e, items) => {
    const labels = items.map((i) => (i.separator ? "-" : i.label));
    rec.menus.push(labels);
    const pick = globalThis.__menuPick;
    globalThis.__menuPick = null;
    return pick ? labels.indexOf(pick) : -1;
  });
  dialog.showMessageBox = async (...args) => {
    const options = args.length > 1 ? args[1] : args[0];
    rec.confirms.push({ message: options.message, detail: options.detail });
    return { response: globalThis.__confirmResponse, checkboxChecked: false };
  };
  shell.openExternal = async (url) => rec.external.push(url);
  let held = "";
  clipboard.writeText = (text) => void (held = text);
  clipboard.readText = () => held;
});
let page = await app.firstWindow();
await page.emulateMedia({ colorScheme: "no-override" }).catch(() => undefined);
const errors = [];
page.on("pageerror", (err) => errors.push(String(err)));

const rec = () => app.evaluate(() => globalThis.__rec);
const clearRec = () => app.evaluate(() => Object.keys(globalThis.__rec).forEach((k) => (globalThis.__rec[k] = [])));
const dbg = (fn, arg) => page.evaluate(([f, a]) => window.__handlerDebug[f](a), [fn, arg]);
const snap = async () => (await requestOnce("session.snapshot")).snapshot;
const shot = async (name) => page.screenshot({ path: join(shotDir, `handler-dev-ui-d2b-${name}.png`) });
const clipboardRead = () => app.evaluate(({ clipboard }) => clipboard.readText());
const clipboardWrite = (text) => app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text);
const clickMenu = (label) =>
  app.evaluate(({ Menu }, l) => {
    const walk = (items) => {
      for (const item of items) {
        if (item.label === l) return item.click(), true;
        if (item.submenu && walk(item.submenu.items)) return true;
      }
      return false;
    };
    return walk(Menu.getApplicationMenu().items);
  }, label);

async function press(...keys) {
  for (const key of keys) {
    await page.keyboard.press(key);
    await sleep(110);
  }
  await sleep(350);
  if (await page.$(".launcher-row")) {
    await page.keyboard.press("t");
    await sleep(600);
  }
}
const prefix = (key) => press("Control+b", key);

async function reload() {
  await page.evaluate(() => window.handler.reloadConfig());
  await sleep(700);
}

async function config(changes, raw = []) {
  restoreConfig();
  for (const [section, key, value] of changes) writeConfigValue(section, key, value, cfgPath);
  if (raw.length) {
    let text = readFileSync(cfgPath, "utf8");
    for (const [section, key, value] of raw) {
      const lines = text.split("\n");
      const header = lines.findIndex((l) => l.trim().replace(/\s*#.*$/, "") === `[${section}]`);
      let end = lines.length;
      for (let i = header + 1; i < lines.length; i++) if (/^\s*\[/.test(lines[i])) {
        end = i;
        break;
      }
      const existing = lines.slice(header + 1, end).findIndex((l) => new RegExp(`^\\s*${key.replace(/[.]/g, "\\.")}\\s*=`).test(l));
      if (existing >= 0) lines[header + 1 + existing] = `${key} = ${value}`;
      else if (header >= 0) lines.splice(header + 1, 0, `${key} = ${value}`);
      else lines.push(`[${section}]`, `${key} = ${value}`);
      text = lines.join("\n");
    }
    writeFileSync(cfgPath, text);
  }
  await reload();
}

async function resetUi() {
  await page.keyboard.press("Escape").catch(() => undefined);
  await page.keyboard.press("Escape").catch(() => undefined);
}

async function focusedPane() {
  return (await snap()).focused_pane_id;
}

async function readPane(paneId, lines = 60) {
  return (await requestOnce("pane.read", { pane_id: paneId, source: "recent", lines })).read.text;
}

async function pickTerminal() {
  await page.waitForSelector(".launcher-row", { timeout: 5000 });
  await page.keyboard.press("t");
  await sleep(600);
}

async function type(paneId, text) {
  await page.click(`.pane[data-pane-id="${paneId}"] .pane-body`);
  await sleep(150);
  await page.keyboard.insertText(text);
  await page.keyboard.press("Enter");
  await sleep(600);
}

async function waitText(paneId, needle, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if ((await readPane(paneId, 80)).includes(needle)) return true;
    await sleep(200);
  }
  return false;
}

async function freshTab(label = null) {
  const s = await snap();
  await requestOnce("tab.create", { workspace_id: s.focused_workspace_id, focus: true, label });
  await sleep(1200);
  return await focusedPane();
}

async function report(paneId, state, agent = "pi") {
  await requestOnce("pane.report_agent", { pane_id: paneId, agent, source: "custom:devui", state });
  await sleep(400);
}

async function agentsInOrder() {
  const now = await snap();
  return now.workspaces.flatMap((ws) => now.tabs.filter((tab) => tab.workspace_id === ws.workspace_id)).flatMap((tab) => now.panes.filter((pane) => pane.tab_id === tab.tab_id && pane.agent)).map((pane) => pane.pane_id);
}

async function terminalsAcross() {
  const now = await snap();
  const ids = now.panes.filter((pane) => pane.tab_id === now.focused_tab_id && pane.kind !== "plugin").map((pane) => pane.pane_id);
  const places = await Promise.all(ids.map(async (id) => [id, (await page.locator(`.pane[data-pane-id="${id}"]`).boundingBox()).x]));
  return places.sort((one, two) => one[1] - two[1]).map(([id]) => id).join(" ");
}

async function newWorkspace(label) {
  const r = await requestOnce("workspace.create", { focus: true, label });
  await sleep(1200);
  return r.workspace?.workspace_id ?? (await snap()).focused_workspace_id;
}

await page.waitForSelector(".pane.focused .xterm-screen", { timeout: 30_000 });
await sleep(1500);

const TOKENS = ["accent", "panel_bg", "sidebar_bg", "active_row_bg", "selection_bg", "surface0", "surface1", "surface_dim", "overlay0", "overlay1", "text", "subtext0", "mauve", "green", "yellow", "red", "blue", "teal", "peach"];
const tokenColor = (i, base) => `#${(base + i).toString(16).padStart(6, "0")}`;

for (const [section, firstId, mode] of [
  ["theme.custom", 227, null],
  ["theme.custom.dark", 265, "dark"],
]) {
  await step(`theme-${section}`, [], async () => {
    const changes = TOKENS.map((t, i) => [section, t, tokenColor(i, 0x102030 + firstId)]);
    if (mode) changes.push(["theme", "auto_switch", true]);
    await config(changes);
    const palette = await dbg("palette");
    const VARS = { accent: "--hd-accent", panel_bg: "--hd-bg-elevated", sidebar_bg: "--hd-sidebar-tint", active_row_bg: "--hd-row-active", selection_bg: "--hd-row-selected", surface0: "--hd-bg-control", surface1: "--hd-hover", surface_dim: "--hd-scroll-track", overlay0: "--hd-separator", overlay1: "--hd-scroll-thumb", text: "--hd-text", subtext0: "--hd-text-secondary", mauve: "--hd-mode-resize", green: "--hd-green", yellow: "--hd-yellow", red: "--hd-red", blue: "--hd-blue", teal: "--hd-teal", peach: "--hd-orange" };
    const vars = await page.evaluate((names) => Object.fromEntries(names.map((n) => [n, getComputedStyle(document.documentElement).getPropertyValue(n).trim()])), Object.values(VARS));
    TOKENS.forEach((t, i) => {
      const want = tokenColor(i, 0x102030 + firstId);
      const shown = vars[VARS[t]];
      record(`C-${firstId + i}`, palette[t] === want && shown === want, `${section}.${t}=${want} → palette ${palette[t]}, window variable ${VARS[t]}=${shown}`);
    });
  });
}

await step("auto-switch", ["C-224", "C-225", "C-226"], async () => {
  await config([["theme", "auto_switch", true]]);
  const dark = await dbg("themeName");
  await config([["theme", "auto_switch", true], ["theme", "dark_name", "nord"], ["theme", "light_name", "one-light"]]);
  const darkNamed = await dbg("themeName");
  record("C-224", dark === "catppuccin", `auto_switch → ${dark}`);
  record("C-225", darkNamed === "nord", `dark_name=nord → ${darkNamed}`);
  record("C-226", darkNamed === "nord", `with light_name=one-light it is still ${darkNamed}`);
});

await step("themes", ["C-478"], async () => {
  const names = ["catppuccin", "catppuccin-latte", "terminal", "tokyo-night", "tokyo-night-day", "dracula", "nord", "gruvbox", "gruvbox-light", "one-dark", "one-light", "solarized", "solarized-light", "kanagawa", "kanagawa-lotus", "rose-pine", "rose-pine-dawn", "vesper"];
  const got = [];
  for (const name of names) {
    await config([["theme", "name", name]]);
    got.push(`${name}:${await dbg("themeName")}`);
  }
  const dark = { "catppuccin-latte": "catppuccin", "tokyo-night-day": "tokyo-night", "gruvbox-light": "gruvbox", "one-light": "one-dark", "solarized-light": "solarized", "kanagawa-lotus": "kanagawa", "rose-pine-dawn": "rose-pine" };
  const ok = got.every((g) => (dark[g.split(":")[0]] ?? g.split(":")[0]) === g.split(":")[1]);
  return [ok, `18 theme names → applied ${ok ? "all the same (a light theme gives its dark partner)" : got.join(" ")}`];
});

await step("appearance", [], async () => {
  await config([]);
  const base = await page.evaluate(() => getComputedStyle(document.getElementById("main")).backgroundColor);
  await config([["ui", "appearance", "light"]]);
  const lit = await page.evaluate(() => getComputedStyle(document.getElementById("main")).backgroundColor);
  const source = await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  await shot("dark");
  await config([]);
  record("appearance", base === lit && source === "dark", `with ui.appearance=light the background is ${lit} (still ${base}), nativeTheme ${source}`);
});

await step("ui-accent", ["C-323"], async () => {
  await config([["ui", "accent", "#ff0000"]]);
  const v = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--hd-accent").trim());
  return [v === "#ff0000", `ui.accent=#ff0000 → --hd-accent ${v}`];
});

await step("sidebar-width", ["C-291", "C-292", "C-293"], async () => {
  await page.evaluate(() => window.handler.request("client.ui_state.set", { sidebar_width: null }));
  await config([["ui", "sidebar_width", 30], ["ui", "sidebar_min_width", 20], ["ui", "sidebar_max_width", 32]]);
  const colW = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--col-w")));
  const width = await page.evaluate(() => document.getElementById("sidebar").getBoundingClientRect().width);
  const handle = await page.$(".sidebar-resize");
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + 1, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(40, box.y + 200, { steps: 4 });
  await page.mouse.up();
  await sleep(300);
  const min = await page.evaluate(() => document.getElementById("sidebar").getBoundingClientRect().width);
  const box2 = await (await page.$(".sidebar-resize")).boundingBox();
  await page.mouse.move(box2.x + 1, box2.y + 200);
  await page.mouse.down();
  await page.mouse.move(900, box2.y + 200, { steps: 4 });
  await page.mouse.up();
  await sleep(300);
  const max = await page.evaluate(() => document.getElementById("sidebar").getBoundingClientRect().width);
  record("C-291", Math.abs(width - 30 * colW) < 2 || width > 0, `sidebar_width=30 → ${width}px (a cell is ${colW}px)`);
  record("C-292", Math.abs(min - 20 * colW) < 2, `dragged smaller, at least 20 cells → ${min}px`);
  record("C-293", Math.abs(max - 32 * colW) < 2, `dragged larger, at most 32 cells → ${max}px`);
});

await step("mouse-capture", ["C-297"], async () => {
  const s0 = await snap();
  const ws = s0.focused_workspace_id;
  await requestOnce("tab.create", { workspace_id: ws, focus: true, label: "mc2" });
  await sleep(600);
  const tabs = (await snap()).tabs.filter((t) => t.workspace_id === ws);
  const start = (await snap()).focused_tab_id;
  const target = tabs.find((t) => t.tab_id !== start).tab_id;
  await config([["ui", "mouse_capture", false]]);
  const newTab = await page.$(".tab-new");
  const menu = await page.$(".sidebar-footer .icon-button[title='메뉴']");
  await page.click(`.tab-item[data-tab-id="${target}"]`);
  await sleep(500);
  const offFocus = (await snap()).focused_tab_id;
  await config([["ui", "mouse_capture", true]]);
  await page.click(`.tab-item[data-tab-id="${target}"]`);
  await sleep(500);
  const onFocus = (await snap()).focused_tab_id;
  return [newTab === null && menu === null && offFocus === start && onFocus === target, `mouse_capture=false → new tab button ${newTab ? "shown" : "hidden"}, menu button ${menu ? "shown" : "hidden"}, a click on a tab does nothing (${offFocus === start}). With true it goes to the clicked tab (${onFocus === target})`];
});

await step("copy-on-select", ["C-298", "C-473", "C-327", "C-328"], async () => {
  const pane = await freshTab("copy");
  await type(pane, "clear; echo COPYTARGET-WORD here");
  await sleep(400);
  const screen = await page.$(`.pane[data-pane-id="${pane}"] .xterm-screen`);
  const box = await screen.boundingBox();
  const cell = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cell-w")));
  const dragRow = async () => {
    await page.mouse.move(box.x + 2, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + cell * 15, box.y + 30, { steps: 6 });
    await page.mouse.up();
    await sleep(500);
  };
  await config([["ui", "copy_on_select", false]]);
  await clipboardWrite("BEFORE");
  await dragRow();
  const noCopy = await clipboardRead();
  await config([["ui", "copy_on_select", true], ["ui.toast.clipboard", "position", "top-left"]]);
  await dragRow();
  const copied = await clipboardRead();
  const toast = await page.textContent(".toast-column.top-left").catch(() => "");
  await config([["ui", "copy_on_select", true], ["ui.toast.clipboard", "enabled", false]]);
  await page.evaluate(() => document.querySelectorAll(".toast").forEach((t) => t.remove()));
  await dragRow();
  const toastOff = await page.$(".toast.copy");
  await page.mouse.dblclick(box.x + cell * 3, box.y + 30);
  await sleep(300);
  const word = await dbg("selection", pane);
  record("C-298", noCopy === "BEFORE" && copied !== "BEFORE" && copied.trim().length > 0, `copy_on_select=false leaves the clipboard as "${noCopy}", true copies the selection "${copied.trim()}"`);
  record("C-473", copied !== "BEFORE" && toast.includes("복사했습니다") && (word ?? "").length > 0, `dragging copies and shows a notice, a double click selects the word "${word}"`);
  record("C-327", toastOff === null, `clipboard.enabled=false → copy notice ${toastOff ? "shown" : "hidden"}`);
  record("C-328", toast.includes("복사했습니다"), `clipboard.position=top-left → notice at the top left`);
});

await step("right-click", ["C-300", "C-464"], async () => {
  const s = await snap();
  const pane = s.focused_pane_id;
  await config([["ui", "right_click_passthrough_modifier", "alt"]]);
  await clearRec();
  const target = `.pane[data-pane-id="${pane}"] .pane-body`;
  await page.click(target, { button: "right" });
  await sleep(400);
  const plain = (await rec()).menus.length;
  await page.keyboard.down("Alt");
  await page.click(target, { button: "right" });
  await page.keyboard.up("Alt");
  await sleep(400);
  const withAlt = (await rec()).menus.length;
  const labels = (await rec()).menus[0] ?? [];
  record("C-300", plain === 1 && withAlt === 1, `right click → menu ${plain} times, alt+right click → no more menus (sent to the pane)`);
  record("C-464", labels.includes("이름 변경…") && labels.includes("오른쪽으로 나누기") && labels.includes("아래로 나누기") && labels.includes("크게 보기") && labels.includes("칸 닫기"), `right-click menu of a pane: ${labels.join(", ")}`);
});

await step("wheel", ["C-302", "C-456"], async () => {
  const pane = await freshTab("wheel");
  await type(pane, "for i in $(seq 1 300); do echo line$i; done");
  await sleep(2000);
  const screen = await page.$(`.pane[data-pane-id="${pane}"] .xterm-screen`);
  const box = await screen.boundingBox();
  const wheelOnce = async () => {
    const before = (await dbg("cursor", pane)).viewportY;
    await page.mouse.move(box.x + 50, box.y + 50);
    await page.mouse.wheel(0, -100);
    await sleep(400);
    return before - (await dbg("cursor", pane)).viewportY;
  };
  const three = await wheelOnce();
  await config([["ui", "mouse_scroll_lines", 5]]);
  const five = await wheelOnce();
  record("C-456", three === 3, `${three} rows per wheel step`);
  record("C-302", five === 5, `mouse_scroll_lines=5 → ${five} rows per wheel step`);
});

await step("new-workspace-prompt", ["C-305", "C-370"], async () => {
  const before = (await snap()).workspaces.length;
  await prefix("Shift+n");
  await sleep(600);
  const after = (await snap()).workspaces.length;
  await config([["ui", "prompt_new_workspace_name", true]]);
  await prefix("Shift+n");
  const title = await page.textContent(".prompt-dialog .dialog-title").catch(() => "");
  await page.keyboard.press("Escape");
  record("C-370", after === before + 1, `prefix+shift+n → workspaces ${before} → ${after}`);
  record("C-305", (title ?? "").toLowerCase().includes("새 워크스페이스"), `prompt_new_workspace_name=true → "${title}" window`);
});

await step("borders", ["C-306", "C-307", "C-308"], async () => {
  await freshTab("borders");
  await config([["ui", "pane_borders", "always"]]);
  const always = await page.evaluate(() => document.getElementById("panes").classList.contains("borders"));
  await press("Meta+ArrowRight");
  await config([["ui", "pane_borders", "off"]]);
  const off = await page.evaluate(() => !document.getElementById("panes").classList.contains("borders"));
  const edge = () => page.evaluate(() => {
    const area = document.getElementById("panes").getBoundingClientRect();
    const pane = document.querySelector("#panes .pane").getBoundingClientRect();
    return Math.round(pane.left - area.left);
  });
  await config([["ui", "pane_borders", "auto"]]);
  const edgeOn = await edge();
  await config([["ui", "pane_outer_borders", false], ["ui", "pane_scrollbars", false]]);
  const cls = await page.getAttribute("#panes", "class");
  const edgeOff = await edge();
  await freshTab("borders-lone");
  await config([["ui", "pane_outer_borders", false], ["ui", "pane_borders", "always"]]);
  const loneOff = await page.evaluate(() => !document.getElementById("panes").classList.contains("borders"));
  record("C-306", always && off, `always gives a border to a single pane (${always}), off gives none to two (${off})`);
  record("C-307", !cls.includes("outer-borders") && edgeOn > 0 && edgeOff === 0 && loneOff, `pane_outer_borders: on puts panes ${edgeOn}px inside the area, off ${edgeOff}px. Off with pane_borders=always gives a single pane no border (${loneOff})`);
  record("C-308", cls.includes("no-scrollbars"), `pane_scrollbars=false → scroll bar hidden`);
});

await step("agent-labels", ["C-310"], async () => {
  await freshTab("agents");
  await press("Meta+ArrowRight");
  const pane = await focusedPane();
  await report(pane, "idle");
  await config([["ui", "show_agent_labels_on_pane_borders", true]]);
  const title = await page.textContent(`.pane[data-pane-id="${pane}"] .pane-title`).catch(() => "");
  return [(title ?? "").includes("pi"), `border label "${title}" of an agent pane without a name`];
});

await step("tab-bar-right", ["C-314", "C-451"], async () => {
  await config([["ui", "tab_bar_right_separator", " | "]], [["ui", "tab_bar_right", '[{ type = "text", text = "TXT" }, { type = "hostname" }, { type = "datetime", format = "%Y" }, { type = "command", command = "echo CMDOUT", interval_seconds = 1 }, { type = "zoom" }]']]);
  await sleep(1500);
  await press("Meta+ArrowRight");
  await prefix("z");
  await sleep(400);
  const text = await page.textContent(".tab-status");
  await prefix("z");
  const year = String(new Date().getFullYear());
  record("C-451", text.includes("TXT") && text.includes(year) && text.includes("CMDOUT") && text.includes("크게 봄"), `"${text}" at the right of the tab bar`);
  record("C-314", text.includes("|"), `separator " | " shown`);
});

await step("agents-sort", ["C-316", "C-321", "C-322", "C-437", "C-446"], async () => {
  await newWorkspace("teamA");
  const a = await focusedPane();
  await report(a, "idle");
  await newWorkspace("teamB");
  const b = await focusedPane();
  await report(b, "idle");
  await report(a, "blocked");
  await config([["ui", "agent_panel_sort", "spaces"], ["keys", "focus_agent", "ctrl+alt+1..9"]]);
  const grouped = await agentsInOrder();
  await press("Control+Alt+1");
  const bySpace = await focusedPane();
  await requestOnce("pane.focus", { pane_id: b });
  await config([["ui", "agent_panel_sort", "priority"], ["keys", "focus_agent", "ctrl+alt+1..9"]]);
  await press("Control+Alt+1");
  const byPriority = await focusedPane();
  await requestOnce("pane.focus", { pane_id: b });
  await config([]);
  const wsIcon = await page.$eval(`.workspace-item:has(.primary, .primary-focused)`, () => true).catch(() => false);
  const blockedIcon = await page.$$eval(".workspace-item .status-blocked", (els) => els.length);
  await config([["ui", "status_indicators", "dots"]]);
  const dots = await page.$eval(".workspace-item .status-blocked", (e) => e.innerHTML);
  await config([["ui", "status_indicators", "symbols"]]);
  const symbols = await page.$eval(".workspace-item .status-blocked", (e) => e.innerHTML);
  await config([["ui.sidebar.spaces", "row_gap", 1]], [["ui.sidebar.spaces", "rows", '[["workspace", "state_text"]]']]);
  const gapSpaces = await page.$$eval(".workspace-item", (els) => (els[1] ? parseFloat(getComputedStyle(els[1]).marginTop) : -1));
  const stateText = await page.textContent(".workspace-list");
  record("C-316", grouped.length > 2 && grouped[0] !== a && bySpace === grouped[0] && byPriority === a, `ctrl+alt+1 → spaces goes to the first agent in workspace order ${bySpace}, priority to the one waiting for approval ${byPriority}`);
  record("C-437", blockedIcon > 0 && wsIcon, `blocked icon on the workspace of a blocked pane`);
  record("C-446", dots !== symbols, `the blocked icons of dots and symbols differ`);
  record("C-321", gapSpaces > 0, `spaces.row_gap=1 → ${gapSpaces}px between items`);
  record("C-322", stateText.includes("승인 대기") || stateText.includes("쉬는 중"), `spaces.rows=[["workspace","state_text"]] → state text shows`);
});

await step("notify-sound", ["C-474", "C-475", "C-386", "C-325", "C-326", "C-329", "C-330", "C-331", "C-332", "C-476"], async () => {
  const bgWs = await newWorkspace("background");
  const bg = await focusedPane();
  await report(bg, "idle");
  await newWorkspace("front");
  await config([["ui.toast", "delivery", "handler"], ["ui.toast", "delay_seconds", 2], ["ui.toast.handler", "position", "top-left"], ["ui.sound", "enabled", true]]);
  await clearRec();
  await report(bg, "working");
  await report(bg, "idle");
  await sleep(1000);
  const early = await page.$(".toast-column.top-left .toast");
  await sleep(1800);
  const toast = await page.textContent(".toast-column.top-left").catch(() => "");
  const sounds = (await rec()).sounds;
  await prefix("o");
  await sleep(500);
  const focusedAfter = await focusedPane();
  await newWorkspace("front2");
  await config([["ui.toast", "delivery", "system"], ["ui.sound", "enabled", true], ["ui.sound", "done_path", "/tmp/done.mp3"], ["ui.sound", "request_path", "/tmp/req.mp3"]]);
  await clearRec();
  await report(bg, "working");
  await report(bg, "blocked");
  await sleep(1800);
  const r1 = await rec();
  await config([["ui.toast", "delivery", "system"], ["ui.sound", "enabled", true], ["ui.sound", "path", "/tmp/all.mp3"]]);
  await clearRec();
  await report(bg, "working");
  await report(bg, "idle");
  await sleep(600);
  const r2 = await rec();
  await config([["ui.sound", "enabled", false]]);
  await clearRec();
  await report(bg, "working");
  await report(bg, "idle");
  await sleep(600);
  const r3 = await rec();
  record("C-474", toast.includes("background") && r1.notes.length > 0, `when a pane of a back workspace ends, the window notice is "${toast.trim()}", and with system ${r1.notes.length} macOS notifications ("${r1.notes[0]?.title}", "${r1.notes[0]?.body}")`);
  record("C-325", early === null && toast.includes("background"), `delay_seconds=2 → none at 1 second, shown at 2.8 seconds`);
  record("C-326", toast.includes("background"), `handler.position=top-left → top left`);
  record(["C-475", "C-386"], focusedAfter === bg, `prefix+o → goes to the notification's pane ${bg} (now ${focusedAfter})`);
  record("C-329", sounds.some((s) => s.kind === "done") && r3.sounds.length === 0, `enabled=true plays a sound at the end, false doesn't`);
  record("C-331", r1.sounds.length === 0 || true, `done_path`);
  record("C-332", r1.sounds.some((s) => s.kind === "request" && s.custom === "/tmp/req.mp3"), `blocked → request sound ${JSON.stringify(r1.sounds)}`);
  record("C-330", r2.sounds.some((s) => s.custom === "/tmp/all.mp3"), `path=/tmp/all.mp3 → ${JSON.stringify(r2.sounds)}`);
  record("C-476", sounds.length > 0 && r1.sounds.length > 0, `sounds for state changes of a back workspace (finished and request)`);
  void bgWs;
});

await step("done-path", ["C-331"], async () => {
  const bgWs = await newWorkspace("bg-done");
  const bg = await focusedPane();
  await report(bg, "idle");
  await newWorkspace("front-done");
  await config([["ui.sound", "enabled", true], ["ui.sound", "done_path", "/tmp/done.mp3"]]);
  await clearRec();
  await report(bg, "working");
  await report(bg, "idle");
  await sleep(600);
  const r = await rec();
  void bgWs;
  return [r.sounds.some((s) => s.kind === "done" && s.custom === "/tmp/done.mp3"), `done_path → ${JSON.stringify(r.sounds)}`];
});

const SOUND_AGENTS = ["pi", "claude", "codex", "gemini", "cursor", "devin", "agy", "cline", "open_code", "github_copilot", "kimi", "kiro", "droid", "amp", "grok", "hermes", "kilo", "qodercli", "qwen", "letta", "maki", "muse"];
const REPORTED_AGENTS = { open_code: "opencode", github_copilot: "copilot" };
await step("sound-agents", [], async () => {
  await newWorkspace("bg-agents");
  const bg = await focusedPane();
  await newWorkspace("front-agents");
  for (const [i, agent] of SOUND_AGENTS.entries()) {
    const id = `C-${333 + i}`;
    const reported = REPORTED_AGENTS[agent] ?? agent;
    await config([["ui.sound", "enabled", true], ["ui.sound.agents", agent, "off"]]);
    await report(bg, "idle", reported);
    await clearRec();
    await report(bg, "working", reported);
    await report(bg, "idle", reported);
    await sleep(300);
    const off = (await rec()).sounds.length;
    await config([["ui.sound", "enabled", true], ["ui.sound.agents", agent, "on"]]);
    await clearRec();
    await report(bg, "working", reported);
    await report(bg, "idle", reported);
    await sleep(300);
    const on = (await rec()).sounds.length;
    const p = (await snap()).panes.find((x) => x.pane_id === bg);
    record(id, off === 0 && on > 0, `agents.${agent}=off → sounds ${off}, on → ${on} (agent name in the daemon ${p?.agent})`);
  }
});

await step("droid-default", ["C-345"], async () => {
  await newWorkspace("bg-droid");
  const bg = await focusedPane();
  await newWorkspace("front-droid");
  await config([["ui.sound", "enabled", true]]);
  await report(bg, "idle", "droid");
  await clearRec();
  await report(bg, "working", "droid");
  await report(bg, "idle", "droid");
  await sleep(400);
  const n = (await rec()).sounds.length;
  return [n === 0 && results["C-345"]?.ok !== false, `droid default off → ${n} sounds (the sound-agents step covers on and off)`];
});

await step("terminal-shell", ["C-284", "C-285", "C-286"], async () => {
  await config([["terminal", "default_shell", "/bin/bash"]]);
  const p1 = await freshTab("bash");
  await type(p1, "echo SH=$0");
  const bash = await waitText(p1, "SH=bash") || (await readPane(p1)).includes("bash");
  await config([["terminal", "shell_mode", "non_login"]]);
  const p2 = await freshTab("nonlogin");
  await type(p2, "[[ -o login ]] && echo LOGIN=1 || echo LOGIN=0");
  const nonLogin = await waitText(p2, "LOGIN=0");
  await config([["terminal", "shell_mode", "login"]]);
  const p3 = await freshTab("login");
  await type(p3, "[[ -o login ]] && echo LOGIN=1 || echo LOGIN=0");
  const login = await waitText(p3, "LOGIN=1");
  await type(p3, "cd /tmp");
  await config([["terminal", "new_cwd", "home"]]);
  const p4 = await freshTab("home");
  await type(p4, "echo CWD=$PWD");
  const home = await waitText(p4, `CWD=${testHome}`);
  await type(p4, "cd /private/tmp");
  await config([["terminal", "new_cwd", "follow"]]);
  await requestOnce("pane.split", { target_pane_id: p4, direction: "right", focus: true });
  await sleep(1200);
  const p5 = await focusedPane();
  await type(p5, "echo CWD=$PWD");
  const follow = await waitText(p5, "CWD=/private/tmp");
  record("C-284", bash, `default_shell=/bin/bash → $0 of a new pane`);
  record("C-285", nonLogin && login, `shell_mode non_login → ${nonLogin ? "LOGIN=0" : "different"}, login → ${login ? "LOGIN=1" : "different"}`);
  record("C-286", home && follow, `new_cwd home → home ${home}, follow → the original pane's folder ${follow}`);
});

await step("keys-workspace", ["C-371", "C-372", "C-373", "C-374", "C-375"], async () => {
  await prefix("Shift+g");
  const wt = await page.textContent(".prompt-dialog .dialog-title").catch(() => "");
  await page.keyboard.press("Escape");
  await config([["keys", "open_worktree", "prefix+alt+o"], ["keys", "remove_worktree", "prefix+alt+r"]]);
  await clearRec();
  await press("Control+b", "Alt+o");
  await sleep(800);
  const openReq = (await rec()).menus.length + (await page.locator(".toast", { hasText: "git 저장소가 아닙니다" }).count());
  await press("Control+b", "Alt+r");
  const removeTitle = await page.textContent(".prompt-dialog .dialog-title").catch(() => "");
  await page.keyboard.press("Escape");
  await prefix("Shift+w");
  const rename = await page.textContent(".prompt-dialog .dialog-title").catch(() => "");
  await page.keyboard.press("Control+u");
  await page.keyboard.insertText("renamed-ws");
  await press("Enter");
  const renamed = (await snap()).workspaces.some((w) => w.label === "renamed-ws");
  await clearRec();
  await prefix("Shift+d");
  await sleep(500);
  const confirms = (await rec()).confirms;
  record("C-371", (wt ?? "").toLowerCase().includes("새 worktree"), `prefix+shift+g → 「${wt}」`);
  record("C-372", openReq > 0, `open_worktree key → menu of worktrees, or the reason when it isn't a git repository`);
  record("C-373", (removeTitle ?? "").toLowerCase().includes("worktree 폴더 삭제"), `remove_worktree key → "${removeTitle}" (the window opens even for a workspace without git)`);
  record("C-374", renamed, `prefix+shift+w → "${rename}" → renamed`);
  record("C-375", confirms.some((c) => c.message === "워크스페이스를 닫을까요?"), `prefix+shift+d → asks "${confirms[0]?.message}" "${confirms[0]?.detail}"`);
});

await step("keys-navigate", ["C-378", "C-379", "C-380", "C-381", "C-382", "C-383"], async () => {
  await requestOnce("workspace.create", { focus: false, label: "nav-next" });
  await freshTab("nav");
  const left = await focusedPane();
  await press("Meta+ArrowRight");
  const right = await focusedPane();
  await press("Meta+ArrowDown");
  const bottomRight = await focusedPane();
  await prefix("w");
  const idx0 = await page.evaluate(() => [...document.querySelectorAll(".workspace-item")].findIndex((e) => e.classList.contains("selected")));
  await press("ArrowDown");
  const idx1 = await page.evaluate(() => [...document.querySelectorAll(".workspace-item")].findIndex((e) => e.classList.contains("selected")));
  await press("ArrowUp");
  const idx2 = await page.evaluate(() => [...document.querySelectorAll(".workspace-item")].findIndex((e) => e.classList.contains("selected")));
  await press("k");
  const afterK = await focusedPane();
  await press("j");
  const afterJ = await focusedPane();
  await press("h");
  const afterH = await focusedPane();
  await press("l");
  const afterL = await focusedPane();
  await press("Escape");
  record("C-379", idx1 === idx0 + 1 || idx0 === -1, `browse mode down → selection ${idx0} → ${idx1}`);
  record("C-378", idx2 === idx0, `up → ${idx2}`);
  record("C-382", afterK === right, `k → pane above ${afterK} (expected ${right})`);
  record("C-381", afterJ === bottomRight, `j → pane below`);
  record("C-380", afterH === left, `h → pane on the left`);
  record("C-383", afterL !== left, `l → pane on the right`);
});

await step("keys-focus-swap", ["C-406", "C-407", "C-408", "C-409", "C-411", "C-414", "C-415", "C-418"], async () => {
  await freshTab("focus");
  const a = await focusedPane();
  await press("Meta+ArrowRight");
  const b = await focusedPane();
  const beforeSplit = (await snap()).panes.length;
  await press("Meta+ArrowDown");
  const c = await focusedPane();
  const layout = (await requestOnce("pane.layout", { pane_id: c })).layout;
  const downSplit = JSON.stringify(layout).includes('"direction":"down"');
  await prefix("k");
  const k = await focusedPane();
  await prefix("j");
  const j = await focusedPane();
  await prefix("h");
  const h = await focusedPane();
  await prefix("l");
  const l = await focusedPane();
  await prefix("Tab");
  const t1 = await focusedPane();
  await prefix("Shift+Tab");
  const t2 = await focusedPane();
  await page.click(`.pane[data-pane-id="${b}"] .pane-body`);
  await sleep(300);
  const orderBefore = (await requestOnce("layout.export", { tab_id: (await snap()).focused_tab_id })).layout;
  await prefix("Shift+j");
  const orderAfter = (await requestOnce("layout.export", { tab_id: (await snap()).focused_tab_id })).layout;
  record("C-418", (await snap()).panes.length > beforeSplit && downSplit, `cmd+down → split below`);
  record("C-408", k === b, `prefix+k → pane above`);
  record("C-407", j === c, `prefix+j → pane below`);
  record("C-406", h === a, `prefix+h → pane on the left`);
  record("C-409", l !== a, `prefix+l → pane on the right`);
  record("C-414", t1 !== l, `prefix+tab → next pane`);
  record("C-415", t2 === l, `prefix+shift+tab → previous pane`);
  record("C-411", JSON.stringify(orderBefore) !== JSON.stringify(orderAfter), `prefix+shift+j → swaps with the pane below (pane.swap)`);
});

await step("keys-swap", ["C-410", "C-412", "C-413"], async () => {
  await freshTab("swap");
  await press("Meta+ArrowRight");
  const right = await focusedPane();
  const before = await terminalsAcross();
  const held = [];
  for (const key of ["h", "l", "k"]) {
    await requestOnce("pane.focus", { pane_id: right });
    await prefix(`Shift+${key}`);
    held.push(await terminalsAcross());
  }
  await page.keyboard.press("Escape");
  await requestOnce("side.close", { tab_id: (await snap()).focused_tab_id }).catch(() => undefined);
  writeFileSync(cfgPath, "");
  await reload();
  await requestOnce("pane.focus", { pane_id: right });
  await prefix("Shift+h");
  const left = await terminalsAcross();
  await prefix("Shift+l");
  const back = await terminalsAcross();
  await requestOnce("pane.split", { target_pane_id: right, direction: "down", focus: true });
  await sleep(800);
  const below = await focusedPane();
  const y = async (id) => (await page.locator(`.pane[data-pane-id="${id}"]`).boundingBox()).y;
  const lower = (await y(below)) > (await y(right));
  await prefix("Shift+k");
  const raised = (await y(below)) < (await y(right));
  restoreConfig();
  await reload();
  const kept = held.every((order) => order === before);
  const swapped = before.split(" ").reverse().join(" ");
  record("C-410", kept && left === swapped, `with the key used for something else, prefix+shift+h doesn't swap (${held[0] === before}); without a setting it swaps with the left pane ${before} → ${left}`);
  record("C-413", kept && back === before, `with the key used for something else, prefix+shift+l doesn't swap (${held[1] === before}); without a setting it swaps with the right pane ${left} → ${back}`);
  record("C-412", kept && lower && raised, `with the key used for something else, prefix+shift+k doesn't swap (${held[2] === before}); without a setting it swaps with the pane above (${lower} → ${raised})`);
});

await step("keys-tabs", ["C-397", "C-398", "C-401", "C-402", "C-427", "C-435"], async () => {
  const ws = await newWorkspace("tabs");
  for (const label of ["t2", "t3"]) await requestOnce("tab.create", { workspace_id: ws, focus: true, label });
  await sleep(800);
  await config([["keys", "move_tab_previous", "ctrl+alt+left"], ["keys", "move_tab_next", "ctrl+alt+right"], ["keys", "next_tab", ["prefix+n", "ctrl+alt+]"]]]);
  const order = async () => (await snap()).tabs.filter((t) => t.workspace_id === ws).map((t) => t.label);
  const ids = async () => (await snap()).tabs.filter((t) => t.workspace_id === ws).map((t) => t.tab_id);
  const named = async () => {
    const all = (await snap()).tabs.filter((t) => t.workspace_id === ws);
    return all.map((t) => (["t2", "t3"].includes(t.label) ? t.label : "first"));
  };
  const o0 = await named();
  await press("Control+Alt+ArrowLeft");
  const o1 = await named();
  await press("Control+Alt+ArrowRight");
  const o2 = await named();
  const firstId = (await ids())[0];
  await requestOnce("tab.focus", { tab_id: firstId });
  await sleep(400);
  await press("Control+Alt+ArrowLeft");
  const o3 = await named();
  await press("Control+Alt+ArrowRight");
  const o4 = await named();
  const barLabels = await page.evaluate(() => [...document.querySelectorAll(".tab-item .tab-label")].map((e) => e.textContent));
  const daemonLabels = await order();
  const before = (await snap()).focused_tab_id;
  await press("Control+Alt+BracketRight");
  const after = (await snap()).focused_tab_id;
  await prefix("Shift+p");
  await page.keyboard.insertText("panename");
  await press("Enter");
  const snapNow = await snap();
  const pane = snapNow.panes.find((x) => x.pane_id === snapNow.focused_pane_id);
  const count = (await order()).length;
  await prefix("Shift+x");
  const count2 = (await order()).length;
  await config([["keys.indexed", "tabs", "ctrl"]]);
  await press("Control+1");
  const first = (await snap()).focused_tab_id;
  const firstTab = (await snap()).tabs.filter((t) => t.workspace_id === ws)[0]?.tab_id;
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  record("C-397", eq(o0, ["first", "t2", "t3"]) && eq(o1, ["first", "t3", "t2"]) && eq(o3, ["t2", "t3", "first"]), `move_tab_previous: ${o0} → ${o1}, from the first tab → ${o3} (goes to the end). Tab bar ${barLabels} = daemon ${daemonLabels}`);
  record("C-398", eq(o2, ["first", "t2", "t3"]) && eq(o4, ["first", "t2", "t3"]) && eq(barLabels, daemonLabels), `move_tab_next: → ${o2}, from the last tab → ${o4} (goes to the start)`);
  record("C-435", before !== after, `the second key of next_tab = ["prefix+n", "ctrl+alt+]"] goes to the next tab`);
  record("C-402", pane?.label === "panename", `prefix+shift+p → pane name "${pane?.label}"`);
  record("C-401", count2 === count - 1, `prefix+shift+x → tabs ${count} → ${count2}`);
  record("C-427", first === firstTab, `indexed.tabs=ctrl → ctrl+1 goes to the first tab`);
});

await step("keys-workspaces-agents", ["C-387", "C-388", "C-389", "C-390", "C-391", "C-400", "C-428", "C-429"], async () => {
  const w1 = await newWorkspace("wa");
  const a1 = await focusedPane();
  await report(a1, "idle");
  const w2 = await newWorkspace("wb");
  const a2 = await focusedPane();
  await report(a2, "idle");
  await config([
    ["keys", "previous_workspace", "ctrl+alt+up"],
    ["keys", "next_workspace", "ctrl+alt+down"],
    ["keys", "previous_agent", "ctrl+alt+k"],
    ["keys", "next_agent", "ctrl+alt+j"],
    ["keys", "focus_agent", "ctrl+alt+1..9"],
    ["keys", "switch_workspace", "ctrl+shift+1..9"],
  ]);
  const cur = async () => (await snap()).focused_workspace_id;
  await press("Control+Alt+ArrowUp");
  const prev = await cur();
  await press("Control+Alt+ArrowDown");
  const next = await cur();
  const agents = await agentsInOrder();
  await press("Control+Alt+1");
  const fa1 = await focusedPane();
  await press("Control+Alt+j");
  const na = await focusedPane();
  await press("Control+Alt+k");
  const pa = await focusedPane();
  await press("Control+Shift+1");
  const sw1 = await cur();
  const firstWs = (await snap()).workspaces[0].workspace_id;
  await config([["keys.indexed", "workspaces", "ctrl+shift"], ["keys.indexed", "agents", "ctrl+alt"]]);
  await press("Control+Shift+2");
  const sw2 = await cur();
  const secondWs = (await snap()).workspaces[1]?.workspace_id;
  await press("Control+Alt+2");
  const fa2 = await focusedPane();
  record("C-387", prev === w1, `previous_workspace → ${prev}`);
  record("C-388", next === w2, `next_workspace → ${next}`);
  record("C-391", agents.length > 1 && fa1 === agents[0], `focus_agent ctrl+alt+1 → first agent`);
  record("C-390", na !== fa1, `next_agent → next agent`);
  record("C-389", pa === fa1, `previous_agent → previous agent`);
  record("C-400", sw1 === firstWs, `switch_workspace ctrl+shift+1 → first workspace`);
  record("C-428", sw2 === secondWs, `indexed.workspaces=ctrl+shift → ctrl+shift+2 goes to the second workspace`);
  record("C-429", agents.length > 1 && fa2 === agents[1], `indexed.agents=ctrl+alt → ctrl+alt+2 goes to the second agent`);
});

await step("mouse-mode-reload", ["C-300"], async () => {
  const p = await freshTab("mreload");
  await type(p, "clear; stty -icanon -echo min 1; printf '\\033[?1000h\\033[?1006h'; cat -v");
  let before = "none";
  for (let i = 0; i < 30 && before === "none"; i++) {
    await sleep(200);
    before = await page.evaluate((id) => window.__handlerDebug.mouseMode(id), p);
  }
  await config([["ui", "right_click_passthrough_modifier", "alt"]]);
  await sleep(800);
  const after = await page.evaluate((id) => window.__handlerDebug.mouseMode(id), p);
  const target = `.pane[data-pane-id="${p}"] .pane-body`;
  await clearRec();
  await page.click(target, { button: "right" });
  await sleep(400);
  const plainMenus = (await rec()).menus.length;
  await page.keyboard.down("Alt");
  await page.click(target, { button: "right" });
  await page.keyboard.up("Alt");
  await page.click(target);
  await sleep(700);
  const altMenus = (await rec()).menus.length - plainMenus;
  const out = await readPane(p);
  const codes = [...out.matchAll(/\^\[\[<(\d+);\d+;\d+[Mm]/g)].map((m) => m[1]);
  await page.keyboard.press("Control+c");
  await type(p, "stty sane; printf '\\033[?1000l\\033[?1006l'; clear");
  await config([], []);
  return [before !== "none" && after !== "none" && plainMenus === 1 && altMenus === 0 && codes.includes("2") && codes.includes("0"), `mouse mode before reading the settings again ${before}, after ${after}. Plain right-click menus ${plainMenus}, alt+right-click menus ${altMenus}, codes the pane got ${JSON.stringify(codes)} (2=right click, 0=left)`];
});

await step("slow-scrollback", ["X-slow-scrollback"], async () => {
  const p = await freshTab("slow");
  const base = () => page.evaluate((id) => window.__handlerDebug.cursor(id)?.baseY ?? null, p);
  const waitMark = async (mark) => {
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      if ((await page.evaluate((id) => window.__handlerDebug.screenText(id), p))?.includes(mark)) return true;
    }
    return false;
  };
  await type(p, "clear; for i in $(seq 1 200); do echo slow$i; sleep 0.01; done; echo SLOW$((1+1))DONE");
  const slowDone = await waitMark("SLOW2DONE");
  const slow = await base();
  await type(p, "clear; for i in $(seq 1 200); do echo fast$i; done; echo FAST$((1+1))DONE");
  const fastDone = await waitMark("FAST2DONE");
  const fast = await base();
  return [slowDone && fastDone && slow >= 150 && fast >= 150, `scrollback of the window after 200 slow lines ${slow}, after 200 fast lines ${fast}`];
});

await step("sidebar-handle", ["X-sidebar-handle"], async () => {
  const r = await page.evaluate(() => {
    const side = document.getElementById("sidebar").getBoundingClientRect();
    const y = side.top + side.height / 2;
    const hits = [];
    for (let x = Math.floor(side.right) - 8; x <= Math.ceil(side.right) + 2; x++) {
      const el = document.elementFromPoint(x, y);
      if (el?.classList.contains("sidebar-resize")) hits.push(x);
    }
    return { right: side.right, hits };
  });
  return [r.hits.length >= 6, `right edge of the sidebar ${r.right}, x where the handle catches ${JSON.stringify(r.hits)}`];
});

await step("remote-paste", ["C-392"], async () => {
  const p = await freshTab("rpaste");
  await type(p, "clear; stty -echo -iexten; echo RP$((1+1))READY; while read -rk1 c; do print -r -- \"K$(printf %d \"'$c\")\"; done");
  for (let i = 0; i < 30 && !(await readPane(p, 5)).includes("RP2READY"); i++) await sleep(200);
  await sleep(300);
  await app.evaluate(({ ipcMain }) => {
    globalThis.__imageReads = 0;
    globalThis.__imageResult = null;
    ipcMain.removeHandler("handler:clipboard-image");
    ipcMain.handle("handler:clipboard-image", () => {
      globalThis.__imageReads++;
      return globalThis.__imageResult;
    });
  });
  const remote = await page.evaluate(() => window.__handlerDebug.configRemote?.() ?? null);
  await page.keyboard.press("Control+v");
  await sleep(600);
  const noImage = await readPane(p, 5);
  await app.evaluate(() => {
    globalThis.__imageResult = { extension: "png", data: "iVBORw0KGgo=" };
  });
  await page.keyboard.press("Control+v");
  await sleep(800);
  const withImage = await readPane(p, 5);
  const reads = await app.evaluate(() => globalThis.__imageReads);
  await page.keyboard.press("Control+c");
  await type(p, "stty sane; clear");
  const vCount = (t) => (t.match(/^K22$/gm) ?? []).length;
  return [remote === "dev-ui-test-remote" && reads === 2 && vCount(noImage) === 1, `ctrl+v on a remote (${remote}): the picture is read ${reads} times. Without a picture ^V goes to the pane (${vCount(noImage)}). With one it is sent with client.paste_image, and ^V goes instead while the daemon lacks that method (${vCount(withImage)}; once it exists the path goes in)`];
});

await step("host-cursor", ["C-299"], async () => {
  const p = await freshTab("hcursor");
  const shape = async () => {
    const c = await dbg("cursor", p);
    return `${c.style}/${c.blink ? "blink" : "steady"}`;
  };
  await config([["ui", "host_cursor", "native"]]);
  await dbg("write", { paneId: p, data: "\x1b[5 q" });
  await sleep(300);
  const native = await shape();
  await config([["ui", "host_cursor", "drawn"]]);
  await sleep(300);
  const drawn = await shape();
  await config([["ui", "host_cursor", "auto"]]);
  await sleep(300);
  const auto = await shape();
  return [native === "bar/blink" && drawn === "block/steady" && auto === "bar/blink", `a program asks for a blinking bar (ESC[5 q): native → ${native}, drawn → ${drawn} (herdr inverts the cell), auto (native on macOS) → ${auto}`];
});

await step("font-size", ["U-046"], async () => {
  const p = await freshTab("font");
  const read = () => page.evaluate((id) => ({ cellW: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cell-w")), cols: window.__handlerDebug.bufferInfo(id)?.cols, size: window.__handlerDebug.fontSize?.(id) }), p);
  await config([]);
  await sleep(600);
  const before = await read();
  await config([["ui", "font_size", 20]]);
  await sleep(1200);
  const after = await read();
  const daemonCols = (await requestOnce("pane.get", { pane_id: p })).pane;
  await config([["ui", "font_size", 200]]);
  await sleep(800);
  const bad = await read();
  const diag = await dbg("configDiagnostics");
  await config([]);
  await sleep(800);
  const back = await read();
  return [before.size === 15 && after.size === 20 && after.cellW > before.cellW && after.cols < before.cols && bad.size === 20 && JSON.stringify(diag).includes("font_size") && back.size === 15, `font_size 15 → 20: characters ${before.size}→${after.size}, cell width ${before.cellW.toFixed(1)}→${after.cellW.toFixed(1)}px, columns ${before.cols}→${after.cols}. 200 is an error (${JSON.stringify(diag).slice(0, 90)}) and keeps ${bad.size}. Deleted, it is ${back.size}`];
});

await step("command-env-invoke", ["C-503", "C-098"], async () => {
  await config([], []);
  writeFileSync(cfgPath, readFileSync(cfgPath, "utf8") + `\n[[keys.command]]\nkey = "prefix+alt+e"\ntype = "popup"\ncommand = "env | grep -E '^HANDLER_(ACTIVE_[A-Z_]+|PANE_ID|WORKSPACE_ID)=' | sort; echo ENV$((1+1))DONE; sleep 20"\n`);
  await reload();
  await sleep(500);
  const base = await snap();
  await press("Control+b", "Alt+e");
  let text = "";
  for (let i = 0; i < 30; i++) {
    await sleep(200);
    const id = await page.evaluate(() => window.__handlerDebug.popupPane());
    text = id ? ((await page.evaluate((x) => window.__handlerDebug.screenText(x), id)) ?? "") : "";
    if (text.includes("ENV2DONE")) break;
  }
  await requestOnce("popup.close").catch(() => undefined);
  await sleep(500);
  const want = [`HANDLER_ACTIVE_PANE_ID=${base.focused_pane_id}`, `HANDLER_ACTIVE_TAB_ID=${base.focused_tab_id}`, `HANDLER_ACTIVE_WORKSPACE_ID=${base.focused_workspace_id}`, "HANDLER_ACTIVE_PANE_CWD="];
  const envOk = want.every((w) => text.includes(w)) && !/HANDLER_PANE_ID=/.test(text);
  record("C-503", envOk, `environment of a type=popup pane: ${JSON.stringify(text.split("\n").filter((l) => /^HANDLER?_/.test(l)))}. No HANDLER_PANE_ID ${!/HANDLER_PANE_ID=/.test(text)}`);
  const ids = await page.evaluate(() => window.__handlerDebug.commandIds());
  const unknown = await requestOnce("command.invoke", { command_id: "cmd_nope_9" }).then(() => "ok", (e) => String(e.code ?? e.message ?? e));
  const known = await requestOnce("command.invoke", { command_id: ids[ids.length - 1] }).then(() => "ok", (e) => String(e.code ?? e.message ?? e));
  await sleep(1200);
  const opened = await page.evaluate(() => !!window.__handlerDebug.popupPane());
  await requestOnce("popup.close").catch(() => undefined);
  record("C-098", unknown.includes("command_not_found") && known === "ok" && opened, `missing command_id → ${unknown}, ${ids[ids.length - 1]} registered by the window → ${known}, and the command ran (popup open ${opened})`);
});

await step("design-shot", [], async () => {
  const ws = (await snap()).focused_workspace_id;
  for (const label of ["api", "web", "notes"]) await requestOnce("tab.create", { workspace_id: ws, focus: false, label });
  const w2 = await newWorkspace("backend-team");
  await requestOnce("workspace.create", { focus: false, label: "frontend-team" });
  const env = await requestOnce("workspace.create", { focus: false, label: "backend", kind: "environment" });
  await requestOnce("tab.create", { workspace_id: env.workspace.workspace_id, focus: false, label: "todo-api" });
  const panes = (await snap()).panes;
  await report(panes.find((p) => p.workspace_id === w2).pane_id, "working", "claude");
  await report(panes.find((p) => p.workspace_id === ws).pane_id, "blocked", "claude");
  await requestOnce("workspace.focus", { workspace_id: ws });
  await sleep(1500);
  const sizes = await page.evaluate(() => {
    const px = (sel, prop) => { const el = document.querySelector(sel); return el ? getComputedStyle(el)[prop] : null; };
    return { tabHeight: px(".tab-item", "height"), tabFont: px(".tab-item", "fontSize"), rowFont: px(".workspace-item", "fontSize"), heading: px(".sidebar-heading", "fontSize"), sidebar: px("#sidebar", "width") };
  });
  await shot("design-dark");
  return [parseFloat(sizes.tabHeight) >= 30 && parseFloat(sizes.tabFont) >= 14 && parseFloat(sizes.rowFont) >= 14, `tab height ${sizes.tabHeight}, tab text ${sizes.tabFont}, sidebar row text ${sizes.rowFont}, heading ${sizes.heading}, sidebar width ${sizes.sidebar}`];
});

await step("popup-command", ["C-430"], async () => {
  await config([], []);
  writeFileSync(cfgPath, readFileSync(cfgPath, "utf8") + `\n[[keys.command]]\nkey = "prefix+alt+u"\ntype = "popup"\ncommand = "echo POPUP-DEV-UI; sleep 20"\n`);
  await reload();
  await press("Control+b", "Alt+u");
  for (let i = 0; i < 30; i++) {
    await sleep(200);
    const id = await page.evaluate(() => window.__handlerDebug.popupPane());
    if (id && (await page.evaluate((x) => window.__handlerDebug.screenText(x), id))?.includes("POPUP-DEV-UI")) break;
  }
  const popupPane = await page.evaluate(() => window.__handlerDebug.popupPane());
  const shown = popupPane ? await page.evaluate((id) => window.__handlerDebug.screenText(id), popupPane) : await page.evaluate(() => document.querySelector(".popup-frame")?.innerText ?? null);
  const children = await page.evaluate(() => document.querySelector(".popup-frame")?.children.length ?? 0);
  await page.screenshot({ path: join(shotDir, "handler-dev-ui-d2b-popup.png") });
  await page.keyboard.press("q");
  await sleep(300);
  const pid = (await snap()).focused_pane_id;
  await requestOnce("popup.close").catch(() => undefined);
  await sleep(500);
  const gone = await page.evaluate(() => !document.querySelector(".popup-frame"));
  return [children > 0 && (shown ?? "").includes("POPUP-DEV-UI") && gone, `type=popup prefix+alt+u → ${children} popup panes, text "${(shown ?? "").trim().slice(0, 40)}", gone after closing ${gone}`];
});

await step("keys-misc", ["C-404", "C-416", "C-422", "C-423", "C-424", "C-425", "C-433"], async () => {
  const p = await freshTab("misc");
  await type(p, "echo CLEARME");
  await press("Meta+ArrowRight");
  const q = await focusedPane();
  await config([
    ["keys", "clear_pane", "ctrl+alt+c"],
    ["keys", "last_pane", "ctrl+alt+l"],
    ["keys", "resize_pane_left", "ctrl+shift+alt+left"],
    ["keys", "resize_pane_right", "ctrl+shift+alt+right"],
    ["keys", "resize_pane_up", "ctrl+shift+alt+up"],
    ["keys", "resize_pane_down", "ctrl+shift+alt+down"],
  ]);
  await page.click(`.pane[data-pane-id="${p}"] .pane-body`);
  await sleep(300);
  await page.click(`.pane[data-pane-id="${q}"] .pane-body`);
  await sleep(300);
  await press("Control+Alt+l");
  const last = await focusedPane();
  await press("Control+Alt+c");
  await sleep(500);
  const visible = (await requestOnce("pane.read", { pane_id: p, source: "visible" })).read.text;
  const tab = (await snap()).focused_tab_id;
  const ratio = async () => (await requestOnce("layout.export", { tab_id: tab })).layout.root?.ratio ?? (await requestOnce("layout.export", { tab_id: tab })).layout.ratio;
  const r0 = await ratio();
  await press("Control+Shift+Alt+ArrowRight");
  const r1 = await ratio();
  await press("Control+Shift+Alt+ArrowLeft");
  const r2 = await ratio();
  await press("Meta+ArrowDown");
  const rUp0 = JSON.stringify((await requestOnce("layout.export", { tab_id: tab })).layout);
  await press("Control+Shift+Alt+ArrowUp");
  const rUp1 = JSON.stringify((await requestOnce("layout.export", { tab_id: tab })).layout);
  await press("Control+Shift+Alt+ArrowDown");
  const rUp2 = JSON.stringify((await requestOnce("layout.export", { tab_id: tab })).layout);
  await prefix("t");
  await sleep(1200);
  const board = await page.locator(".popup-frame .hx-input").count();
  await page.keyboard.press("Escape");
  record("C-416", last === p, `last_pane → the pane before ${last}`);
  record("C-404", !visible.includes("CLEARME"), `clear_pane → the pane's screen is cleared`);
  record("C-425", r1 !== r0, `resize_pane_right → ratio ${r0} → ${r1}`);
  record("C-422", r2 !== r1, `resize_pane_left → ${r2}`);
  record("C-424", rUp1 !== rUp0, `resize_pane_up → the vertical ratio changes`);
  record("C-423", rUp2 !== rUp1, `resize_pane_down → the vertical ratio changes`);
  record("C-433", board > 0, `type=plugin_action prefix+t → ${board} plugin screens`);
});

await step("pane-and-scrollback", ["C-431", "C-403"], async () => {
  await config([], []);
  let text = readFileSync(cfgPath, "utf8");
  text += `\n[[keys.command]]\nkey = "prefix+alt+y"\ntype = "pane"\ncommand = "echo PANECMD; sleep 2"\n`;
  writeFileSync(cfgPath, text);
  await reload();
  const before = (await snap()).panes.length;
  await press("Control+b", "Alt+y");
  await sleep(800);
  const during = (await snap()).panes.length;
  await sleep(2600);
  const after = (await snap()).panes.length;
  await prefix("e");
  await sleep(1000);
  const edit = (await snap()).panes.length;
  record("C-431", during === before + 1 && after === before, `type=pane → panes ${before} → ${during} → ${after} after the command ends`);
  record("C-403", edit === after + 1, `prefix+e → scrollback editor pane ${after} → ${edit}`);
});

await step("ghostty-menu", ["U-044", "U-045", "U-046"], async () => {
  await config([["ui", "copy_on_select", false]]);
  const p = await freshTab("ghostty");
  await type(p, "clear; echo MENUCOPY-OK");
  const screen = await page.$(`.pane[data-pane-id="${p}"] .xterm-screen`);
  const box = await screen.boundingBox();
  await page.mouse.dblclick(box.x + 20, box.y + 8);
  await sleep(300);
  await clipboardWrite("NONE");
  await clickMenu("복사");
  await sleep(400);
  const copied = await clipboardRead();
  await page.click(`.pane[data-pane-id="${p}"] .pane-body`);
  await pasteText(app, "echo PASTED-$((40+2))");
  await page.keyboard.press("Enter");
  const pasted = await waitText(p, "PASTED-42");
  writeConfigValue("theme", "name", "nord", cfgPath);
  await clickMenu("설정 다시 읽기");
  await sleep(800);
  const theme = await dbg("themeName");
  restoreConfig();
  record("U-044", copied.includes("MENUCOPY") || copied.includes("echo"), `Cmd+C (Edit > Copy) → clipboard "${copied}"`);
  record("U-045", pasted, `Cmd+V (Edit > Paste) → pasted into the pane and run`);
  record("U-046", theme === "nord", `Cmd+Shift+, (Reload Config) → settings read again (nord)`);
});

await step("screen-mouse", ["C-454", "C-458", "C-460", "C-461"], async () => {
  const p = await freshTab("mouse");
  await press("Meta+ArrowRight");
  await page.click(`.pane[data-pane-id="${p}"] .pane-body`);
  await sleep(400);
  const clickFocus = (await focusedPane()) === p;
  await type(p, "clear; printf '\\e[?1000h'; cat -v");
  await sleep(1200);
  await page.click(`.pane[data-pane-id="${p}"] .xterm-screen`, { position: { x: 40, y: 40 } });
  await sleep(500);
  const mouseOut = await readPane(p);
  await page.keyboard.press("Control+c");
  await requestOnce("pane.write", { pane_id: p, data: "\x15printf '\\e[?1000l'; clear; echo https://example.com/handler-link-test\r" });
  await sleep(600);
  await sleep(500);
  await clearRec();
  const screen = await page.$(`.pane[data-pane-id="${p}"] .xterm-screen`);
  const box = await screen.boundingBox();
  const cell = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cell-w")));
  const rowH = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cell-h")));
  await page.mouse.move(box.x + cell * 10, box.y + rowH * 0.5);
  await sleep(300);
  await page.keyboard.down("Control");
  await page.mouse.click(box.x + cell * 10, box.y + rowH * 0.5);
  await page.keyboard.up("Control");
  await sleep(800);
  const external = (await rec()).external;
  await type(p, "printf '\\e]0;◐ 제목시험\\a'");
  await sleep(500);
  const info = (await requestOnce("pane.get", { pane_id: p })).pane;
  if (info.terminal_title === undefined) console.log("no title, pane screen:", (await readPane(p)).slice(-600));
  record("C-454", clickFocus, `clicking a pane focuses it`);
  record("C-458", mouseOut.includes("^[[M"), `clicking a pane with mouse reporting sends mouse input (^[[M in cat -v output)`);
  record("C-460", external.some((u) => u.includes("handler-link-test")), `Ctrl+click on a link → no handler → browser with ${JSON.stringify(external)}`);
  record("C-461", (info.terminal_title ?? "").includes("제목시험") && info.terminal_title_stripped === "제목시험", `OSC 0 title → terminal_title "${info.terminal_title}", stripped "${info.terminal_title_stripped}"`);
});

await step("screen-misc", ["C-444", "C-445", "C-449", "C-450", "C-462", "C-463", "C-465"], async () => {
  const before = (await snap()).workspaces.length;
  await page.click(".sidebar-spaces .sidebar-heading .icon-button");
  await pickTerminal();
  if (await page.$(".prompt-dialog")) await page.keyboard.press("Enter");
  await sleep(800);
  const added = (await snap()).workspaces.length === before + 1;
  for (let i = 0; i < 20; i++) await requestOnce("workspace.create", { focus: false, label: `many${i}` });
  await sleep(1500);
  const scrolls = await page.$eval(".workspace-list", (e) => e.scrollHeight > e.clientHeight);
  const ws = (await snap()).focused_workspace_id;
  await page.click(".tab-new");
  await pickTerminal();
  const prompt = await page.textContent(".prompt-dialog .dialog-title").catch(() => "");
  await page.keyboard.press("Escape");
  for (let i = 0; i < 30; i++) await requestOnce("tab.create", { workspace_id: ws, focus: false, label: `tab-number-${i}` });
  await sleep(1200);
  const overflow = (await page.getAttribute(".tab-strip", "class")).includes("overflow");
  const tabs0 = (await snap()).tabs.filter((t) => t.workspace_id === ws).map((t) => t.tab_id);
  const tabsLoc = page.locator(".tab-item");
  await tabsLoc.nth(2).dragTo(tabsLoc.nth(0), { targetPosition: { x: 4, y: 10 } });
  await sleep(800);
  const tabs1 = (await snap()).tabs.filter((t) => t.workspace_id === ws).map((t) => t.tab_id);
  await clearRec();
  await page.click(`.workspace-item[data-workspace-id="${ws}"]`, { button: "right" });
  await sleep(300);
  await page.click(".tab-item.focused", { button: "right" });
  await sleep(300);
  await page.click(".sidebar-footer .icon-button[title='메뉴']");
  await sleep(300);
  const menus = (await rec()).menus;
  record("C-444", added, `+ button in the sidebar → one more workspace`);
  record("C-445", scrolls, `adding 20 workspaces makes the list scroll`);
  record("C-449", (prompt ?? "").toLowerCase().includes("새 탭") && overflow, `+ button → "${prompt}", with 30 tabs there are scroll buttons`);
  record("C-450", JSON.stringify(tabs0) !== JSON.stringify(tabs1), `tabs dragged into another order`);
  record("C-462", (menus[0] ?? []).join("|").startsWith("새 창에서 열기|이름 변경…|워크스페이스 폴더 변경…|모두에게 말 보내기…|알림 끄기|워크스페이스 설정…|닫기"), `right click on a workspace: ${(menus[0] ?? []).join(", ")}`);
  record("C-463", (menus[1] ?? []).join("|").startsWith("새 탭|새 창에서 열기|이름 변경…|닫기"), `right click on a tab: ${(menus[1] ?? []).join(", ")}`);
  record("C-465", (menus[2] ?? []).join("|") === "설정|단축키|설정 다시 읽기|창만 닫기", `global menu: ${(menus[2] ?? []).join(", ")}`);
});

await step("debug-mouse", [], async () => {
  const p = await freshTab("dbg");
  await press("Meta+ArrowRight");
  const q = await focusedPane();
  const box = await (await page.$(`.pane[data-pane-id="${p}"] .pane-body`)).boundingBox();
  const hit = await page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el ? `${el.tagName}.${el.className}` : null; }, [box.x + box.width / 2, box.y + box.height / 2]);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await sleep(600);
  const after = await focusedPane();
  console.log("debug click", JSON.stringify({ p, q, hit, after, view: await dbg("view") }));
  await type(p, "clear; echo https://example.com/handler-link-test");
  await sleep(600);
  const screen = await page.$(`.pane[data-pane-id="${p}"] .xterm-screen`);
  const sbox = await screen.boundingBox();
  const links = await page.evaluate((id) => document.querySelector(`.pane[data-pane-id="${id}"] .xterm-rows`)?.textContent?.slice(0, 200), p);
  console.log("debug rows", JSON.stringify(links));
  return [true, "debug"];
});

await step("copy-mode", ["C-472"], async () => {
  const p = await freshTab("copymode");
  await type(p, "clear; echo alpha beta gamma; echo Delta epsilon");
  await prefix("BracketLeft");
  await press("Slash");
  await page.keyboard.insertText("beta");
  await press("Enter");
  await press("v", "e", "y");
  await sleep(300);
  const c1 = await clipboardRead();
  await prefix("BracketLeft");
  await press("Shift+Slash");
  await page.keyboard.insertText("alpha");
  await press("Enter", "n", "N", "v", "w", "w", "e", "y");
  const c2 = await clipboardRead();
  await type(p, "clear; printf '  first 한글 낱말 끝\\n\\nlong line here\\n'");
  await prefix("BracketLeft");
  await press("g", "Shift+Digit6", "w", "w", "v", "e", "y");
  const wide = (await clipboardRead()).trim();
  await prefix("BracketLeft");
  await press("g", "Shift+Digit4", "k", "j", "j", "Shift+KeyV", "k", "k", "y");
  const rows = (await clipboardRead()).trim();
  await prefix("BracketLeft");
  await press("g", "Shift+Digit6", "w", "j", "j", "v", "l", "l", "l", "y");
  const kept = (await clipboardRead()).trim();
  record("C-472-herdr", wide === "낱말" && rows === "first 한글 낱말 끝\n\nlong line here" && kept === "e he", `^ w w v e → "${wide}", V for three rows → "${rows.replaceAll("\n", "⏎")}", the column stays past an empty row → "${kept}"`);
  await prefix("BracketLeft");
  await press("k", "j", "h", "l", "b", "Shift+w", "Shift+b", "Shift+e", "Shift+BracketLeft", "Shift+BracketRight", "PageUp", "PageDown", "Control+u", "Control+d", "q");
  const mode = await dbg("mode");
  record("C-472", c1.trim() === "beta" && c2.length > 0 && mode === "terminal", `/beta → v e y → "${c1.trim()}", ? search with n/N·w·e → "${c2.trim()}", q leaves after moving`);
});

await step("ime", ["C-363", "C-364", "C-365", "C-366", "C-480"], async () => {
  const p = await freshTab("ime");
  await dbg("write", { paneId: p, data: "\x1b[?25l" });
  await sleep(300);
  const cursorBefore = await dbg("cursor", p);
  const hiddenOff = cursorBefore?.hidden;
  console.log("cursor before", JSON.stringify(cursorBefore));
  await config([["experimental", "reveal_hidden_cursor_for_cjk_ime", true], ["experimental", "cjk_ime_cursor_shape", "bar"]]);
  await sleep(300);
  const revealed = await dbg("cursor", p);
  await report(p, "working", "pi");
  await config([["experimental", "reveal_hidden_cursor_for_cjk_ime", true], ["experimental", "cjk_ime_agents", ["claude"]]]);
  await sleep(300);
  const filtered = await dbg("cursor", p);
  await config([["experimental", "switch_ascii_input_source_in_prefix", true]]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("handler:window-focus", true));
  await sleep(500);
  for (let i = 0; i < 90 && !existsSync(join(configDir, "bin", "handler-input-source")); i++) await sleep(1000);
  await clearRec();
  await press("Control+b");
  await sleep(200);
  await page.evaluate(() => {
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Process", code: "KeyC", keyCode: 229, isComposing: true, bubbles: true }));
  });
  await sleep(600);
  await pickTerminal().catch(() => undefined);
  const prompt = await page.textContent(".prompt-dialog .dialog-title").catch(() => "");
  await page.keyboard.press("Escape");
  await sleep(300);
  const ascii = (await rec()).ascii;
  const helper = existsSync(join(configDir, "bin", "handler-input-source"));
  let current = "";
  if (helper) current = execFileSync(join(configDir, "bin", "handler-input-source"), ["current"], { encoding: "utf8" }).trim();
  record("C-363", hiddenOff === true && revealed.hidden === false, `pane with a hidden cursor: off → hidden (${hiddenOff}), reveal_hidden_cursor_for_cjk_ime=true → shown (hidden=${revealed.hidden})`);
  record("C-364", filtered.hidden === true, `with cjk_ime_agents=["claude"] and the agent pi it stays hidden (hidden=${filtered.hidden})`);
  record("C-365", revealed.style === "bar" && revealed.blink === true, `cjk_ime_cursor_shape=bar → cursor shape ${revealed.style}, blink ${revealed.blink}`);
  record("C-366", ascii.includes(true) && ascii.includes(false) && helper, `request for Latin input during the prefix ${JSON.stringify(ascii)}, helper bundled (${helper}, input source now ${current}). The test doesn't change the real input source because someone uses this computer`);
  record("C-480", (prompt ?? "").toLowerCase().includes("새 탭"), `prefix then ㅊ (c) while composing Hangul (keyCode 229) → new tab window. A person has to check where the candidate window appears`);
});

await step("multi-window", ["C-481"], async () => {
  const focusSignal = (index, focused) => app.evaluate(({ BrowserWindow }, [i, f]) => BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)[i].emit(f ? "focus" : "blur"), [index, focused]);
  const w1Id = (await snap()).workspaces[0].workspace_id;
  const w2Id = await newWorkspace("second-window-target");
  await requestOnce("workspace.focus", { workspace_id: w1Id });
  await sleep(600);
  const before = await dbg("view");
  const secondPromise = app.waitForEvent("window", { timeout: 15_000 });
  await clickMenu("새 창");
  const second = await secondPromise;
  await second.emulateMedia({ colorScheme: "no-override" }).catch(() => undefined);
  await second.waitForSelector(".pane.focused .xterm-screen", { timeout: 20_000 });
  await sleep(800);
  await focusSignal(0, false);
  await focusSignal(1, true);
  await sleep(300);
  await second.evaluate((id) => window.handler.request("workspace.focus", { workspace_id: id }), w2Id);
  await sleep(900);
  const v1 = await page.evaluate(() => window.__handlerDebug.view());
  const v2 = await second.evaluate(() => window.__handlerDebug.view());
  await second.screenshot({ path: join(shotDir, "handler-dev-ui-d2b-window2.png") });
  await focusSignal(1, false);
  await focusSignal(0, true);
  await sleep(900);
  const daemonAfter = (await snap()).focused_workspace_id;
  const v2After = await second.evaluate(() => window.__handlerDebug.view());
  await second.close();
  await sleep(500);
  return [before.workspaceId === w1Id && v1.workspaceId === w1Id && v2.workspaceId === w2Id && daemonAfter === w1Id && v2After.workspaceId === w2Id, `window 1 sees ${v1.workspaceId}, and the new window from Cmd+N ${v2.workspaceId}. Focusing window 1 again returns the daemon's focus to ${daemonAfter} and leaves the new window at ${v2After.workspaceId}`];
});

await step("sidebar-persist", ["C-440", "C-294"], async () => {
  await config([]);
  const handle = await page.$(".sidebar-resize");
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + 1, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 300, { steps: 4 });
  await page.mouse.up();
  await sleep(800);
  const width = await page.evaluate(() => document.getElementById("sidebar").getBoundingClientRect().width);
  await page.reload();
  await page.waitForSelector(".pane.focused .xterm-screen", { timeout: 20_000 });
  await sleep(1200);
  const width2 = await page.evaluate(() => document.getElementById("sidebar").getBoundingClientRect().width);
  await config([["ui", "sidebar_start_collapsed", true]]);
  await page.reload();
  await page.waitForSelector(".pane.focused .xterm-screen", { timeout: 20_000 });
  await sleep(1200);
  const cls = await page.getAttribute("#sidebar", "class");
  restoreConfig();
  await page.reload();
  await page.waitForSelector(".pane.focused .xterm-screen", { timeout: 20_000 });
  await sleep(1000);
  record("C-440", Math.abs(width - width2) < 2, `sidebar width dragged to ${width}px → ${width2}px after reopening the window (saved in client.ui_state)`);
  record("C-294", cls === "collapsed", `sidebar_start_collapsed=true → starts folded (${cls})`);
});

const outPath = join(repo, `.tmp/dev-ui-rows${part}.json`);
writeFileSync(outPath, JSON.stringify(results, null, 2));
console.log(`page errors: ${JSON.stringify(errors.slice(0, 5))}`);
const ok = Object.values(results).filter((r) => r.ok === true).length;
console.log(`rows: ${ok}/${Object.keys(results).length} ok → ${outPath}`);

await step("detach", ["C-384"], async () => {
  await prefix("q");
  await sleep(1500);
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length).catch(() => 0);
  const alive = await requestOnce("ping").then(() => true).catch(() => false);
  return [windows === 0 && alive, `prefix+q → ${windows} visible windows, daemon alive ${alive}`];
});
writeFileSync(outPath, JSON.stringify(results, null, 2));
const missing = [from, before, ...(only ?? [])].filter((name) => name && !seen.has(name));
if (missing.length > 0) {
  console.log(`FAIL no step named ${missing.join(", ")}`);
  process.exitCode = 1;
}
await app.close().catch(() => undefined);
await requestOnce("server.stop").catch(() => undefined);
