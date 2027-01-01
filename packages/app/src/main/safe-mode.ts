import { app, dialog, ipcMain, type BrowserWindow } from "electron";
import { tr } from "@handler/shared/i18n";
import { readPrefs, writePref } from "./prefs.js";
import { isSafeKey } from "./safe-key.js";

const SAFE_PREF = "handler.safe-mode";
const STARTING_PREF = "handler.starting";
const ANSWER_LIMIT_MS = 700;

type Why = "asked" | "covered" | "stopped" | "kept" | null;

interface Hooks {
  windows(): BrowserWindow[];
  load(window: BrowserWindow): void;
  menuChanged(): void;
}

let safe = false;
let why: Why = null;
let hooks: Hooks;
let quitting = false;
const frozen = new WeakSet<BrowserWindow>();
const asking = new WeakSet<BrowserWindow>();

export function safeMode(): boolean {
  return safe;
}

export function safeQuery(): Record<string, string> {
  return safe ? { safe: "1", why: why ?? "asked" } : {};
}

function answers(window: BrowserWindow): Promise<boolean> {
  if (frozen.has(window) || window.webContents.isCrashed()) return Promise.resolve(false);
  const asked = window.webContents.executeJavaScript("true").then(
    () => true,
    () => false,
  );
  return Promise.race([asked, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ANSWER_LIMIT_MS))]);
}

async function reopen(window: BrowserWindow): Promise<void> {
  if (window.isDestroyed()) return;
  if (!(await answers(window)) && !window.webContents.isCrashed()) {
    asking.add(window);
    window.webContents.forcefullyCrashRenderer();
  }
  frozen.delete(window);
  hooks.load(window);
}

export function setSafeMode(on: boolean, reason: Why = "asked"): void {
  if (safe === on) return;
  safe = on;
  why = on ? reason : null;
  writePref(SAFE_PREF, on ? "on" : "");
  hooks.menuChanged();
  for (const window of hooks.windows()) void reopen(window);
}

export function initSafeMode(value: Hooks, quiet: boolean): void {
  hooks = value;
  const prefs = readPrefs();
  if (process.argv.includes("--safe-mode")) [safe, why] = [true, "asked"];
  else if (prefs[STARTING_PREF] === "on" && !quiet) [safe, why] = [true, "stopped"];
  else if (prefs[SAFE_PREF] === "on") [safe, why] = [true, "kept"];
  if (safe) writePref(SAFE_PREF, "on");
  if (prefs[STARTING_PREF] === "on") writePref(STARTING_PREF, "");
  ipcMain.on("handler:safe-mode", (_event, on: boolean, reason: unknown) => setSafeMode(on === true, reason === "covered" ? "covered" : "asked"));
  ipcMain.on("handler:plugins-starting", () => writePref(STARTING_PREF, "on"));
  ipcMain.on("handler:plugins-started", () => writePref(STARTING_PREF, ""));
  app.on("before-quit", () => {
    quitting = true;
    if (readPrefs()[STARTING_PREF] === "on") writePref(STARTING_PREF, "");
  });
}

async function offer(window: BrowserWindow, title: string, again: string, run: () => void): Promise<void> {
  if (quitting || asking.has(window) || window.isDestroyed()) return;
  asking.add(window);
  const buttons = safe ? [again] : [again, tr("plugins.open_without_plugins")];
  const { response } = await dialog.showMessageBox(window, { type: "warning", message: title, detail: safe ? "" : tr("plugins.a_plugin_or_theme_may_be_why"), buttons, defaultId: 0, cancelId: 0 });
  asking.delete(window);
  if (window.isDestroyed()) return;
  if (response === 1) setSafeMode(true);
  else run();
}

export function watchWindow(window: BrowserWindow, mac: boolean): void {
  window.webContents.on("before-input-event", (event, input) => {
    if (!isSafeKey(input, mac)) return;
    event.preventDefault();
    if (!input.isAutoRepeat) setSafeMode(!safe);
  });
  window.on("unresponsive", () => {
    frozen.add(window);
    void offer(window, tr("plugins.the_window_stopped_answering"), tr("plugins.keep_waiting"), () => undefined);
  });
  window.on("responsive", () => frozen.delete(window));
  window.webContents.on("render-process-gone", (_event, { reason }) => {
    if (asking.delete(window) || quitting || reason === "clean-exit") return;
    void offer(window, tr("plugins.the_window_closed_unexpectedly"), tr("plugins.open_again"), () => hooks.load(window));
  });
}
