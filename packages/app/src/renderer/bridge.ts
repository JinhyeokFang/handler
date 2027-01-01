import type { Combo } from "./keys.js";
import type { ThemeDraft } from "../main/themes.js";
import type { ThemeEntry } from "@handler/shared/theme-file";
import type { StorageFolder } from "../main/storage.js";
import type { NewVersion } from "../main/updates.js";
import { tr } from "@handler/shared/i18n";
import { intercepted, intercepting } from "./intercepts.js";
import { leads, type WindowPlace, type WindowsState } from "./windows.js";
import type { EventEnvelope, HandlerConfig, ResponseResult, MachineState } from "@handler/shared";

export type { NewVersion };

export interface ConfigPayload {
  config: HandlerConfig;
  diagnostics: string[];
  path: string;
  userFields: string[];
  defaultKeys: Record<string, unknown>;
  hostname: string;
  systemAccent: string;
  remote: string | null;
  onboarding?: boolean;
}

export type ConfigChange = { section: string | null; key: string; value: unknown } | { content: string };

export interface ActiveContext {
  workspace_id: string | null;
  tab_id: string | null;
  pane_id: string | null;
  pane_cwd: string | null;
}

export interface GitInfo {
  branch: string | null;
  ahead: number;
  behind: number;
}

export interface HandlerBridge {
  readonly home: string;
  request(method: string, params?: Record<string, unknown>): Promise<ResponseResult>;
  notify(method: string, params: Record<string, unknown>): void;
  attach(): Promise<ResponseResult>;
  onEvent(listener: (event: EventEnvelope) => void): () => void;
  onCommand(listener: (command: string) => void): () => void;
  onDisconnect(listener: () => void): () => void;
  onReconnect(listener: () => void): () => void;
  texts(): Record<string, string>;
  readPref(key: string): string | null;
  prefKeys(prefix: string): string[];
  writePref(key: string, value: string): void;
  onPref(listener: (key: string, value: string) => void): () => void;
  writeClipboard(text: string): void;
  readClipboard(): Promise<string>;
  readClipboardImage(): Promise<{ extension: string; data: string } | null>;
  paste(): void;
  menuBar(): string[];
  openMenu(index: number, x: number, y: number): Promise<void>;
  onSoundPlay(listener: (url: string) => void): () => void;
  onPaste(listener: (text: string) => void): () => void;
  getConfig(): Promise<ConfigPayload>;
  reloadConfig(): void;
  writeConfig(section: string | null, key: string, value: unknown): Promise<void>;
  previewConfig(changes: ConfigChange[]): Promise<{ path: string; before: string; after: string } | { error: string }>;
  applyConfig(changes: ConfigChange[], expected: string): Promise<{ path: string } | { error: string }>;
  themes(): Promise<ThemeEntry[]>;
  saveTheme(draft: ThemeDraft): Promise<{ id: string } | { error: string }>;
  onThemes(listener: () => void): () => void;
  redrawWindow(): void;
  titleSymbols(color: string): void;
  machines(): Promise<MachineState[]>;
  hurryMachine(id: string): void;
  onMachines(listener: (machines: MachineState[]) => void): () => void;
  storageFolders(days: number): Promise<StorageFolder[]>;
  cleanStorage(id: string, days: number): Promise<{ count: number; bytes: number; failed: number }>;
  onConfig(listener: (payload: ConfigPayload) => void): () => void;
  runShell(command: string, active: ActiveContext): void;
  runStatus(command: string, timeout: number, active: ActiveContext, input?: string): Promise<string | null>;
  runClaudeCommand(command: string, timeout: number, active: ActiveContext, input?: string): Promise<string | null>;
  gitInfo(cwd: string): Promise<GitInfo | null>;
  fontData(family: string): Promise<ArrayBuffer | null>;
  setMenuScreens(screens: { key: string; title: string }[]): void;
  setDockBadge(count: number): void;
  setTray(state: { working: { pane_id: string; label: string }[]; waiting: { pane_id: string; label: string }[] }): void;
  openExternal(url: string): void;
  playSound(kind: "done" | "request", custom: string | null): void;
  systemNotification(title: string, body: string | null, paneId: string | null): void;
  recordNotification(title: string, body: string | null, result: "shown" | "skipped", reason: string): void;
  onNotificationClick(listener: (paneId: string) => void): () => void;
  onWindowFocus(listener: (focused: boolean) => void): () => void;
  onSeen(listener: (seen: boolean) => void): () => void;
  detach(): void;
  webviewKeys(combos: Combo[]): void;
  onWebviewKey(listener: (init: KeyboardEventInit) => void): () => void;
  asciiInput(wanted: boolean): void;
  onWindows(listener: (state: WindowsState) => void): () => void;
  openWindow(place: WindowPlace, point: { x: number; y: number } | null): void;
  leadWindows(): void;
  lookAt(paneIds: string[]): void;
  showPane(paneId: string): void;
  onShowTab(listener: (tabId: string) => void): () => void;
  contextMenu(items: { label?: string; separator?: boolean; disabled?: boolean; checked?: boolean }[], x: number, y: number): Promise<number>;
  confirm(title: string, detail: string, confirmLabel: string): Promise<boolean>;
  pathForFile(file: File): string;
  resolvePaths(paths: string[], cwd: string | null): Promise<(string | null)[]>;
  findFiles(paths: string[], cwd: string | null): Promise<(FoundFile | null)[]>;
  openPath(path: string, line: number | null, column: number | null): Promise<string>;
  stageDrop(files: { path: string; name: string; data: Uint8Array | null }[]): Promise<string[]>;
  pickFiles(): Promise<string[]>;
  sendFiles(paneId: string, paths: string[]): Promise<string[]>;
  onNewVersion(listener: (version: NewVersion, asked: boolean) => void): () => void;
  onVersionShare(listener: (share: number) => void): () => void;
  installNewVersion(): Promise<string | null>;
  pickFolder(from: string | null): Promise<string | null>;
  readFileData(path: string): Promise<{ media_type: string; data: string } | null>;
  savePaste(paneId: string, text: string): Promise<string>;
  keepPicture(name: string, data: string): Promise<void>;
  readPicture(name: string): Promise<string | null>;
  dropPictures(names: string[]): Promise<void>;
  sweepPictures(used: string[]): Promise<void>;
  readSheet(path: string, sheet: number): Promise<{ sheets: string[]; sheet: string; rows: string[][]; truncated: boolean } | { error: string }>;
  setSafeMode(on: boolean, reason?: "covered"): void;
  pluginsStarting(): void;
  pluginsStarted(): void;
  setMenuBar(menus: { id: string; label: string; key: string | null }[]): void;
  onMenuBarItem(listener: (id: string) => void): void;
  askMicrophone(): Promise<"granted" | "denied">;
  openMicrophoneSettings(): void;
  onBrowserOpen(listener: (visit: BrowserVisit) => void): void;
  onBrowserClose(listener: (id: number) => void): void;
  endBrowser(id: number, reason: "user" | "chrome"): void;
}

export interface FoundFile {
  path: string;
  folder: boolean;
}

export interface BrowserVisit {
  id: number;
  tool: string;
  reason: string;
  url: string;
  partition: string;
}

declare global {
  interface Window {
    handler: HandlerBridge;
  }
}

type RequestListener = (method: string, params: Record<string, unknown> | undefined, answer: Promise<unknown>) => void;

const FOCUSING = new Set(["pane.focus", "tab.focus", "workspace.focus"]);
const ANSWERS = new Set(["agent.ui.respond", "agent.ui.trust"]);
const OPENING = new Set(["workspace.create", "tab.create", "tab.reopen", "pane.split", "agent.ui.open", "agent.ui.fork", "plugin.pane.open", "popup.open", "worktree.create", "worktree.open"]);
const requestListeners = new Set<RequestListener>();

function answered(given: unknown, method: string): Promise<ResponseResult> {
  return Promise.resolve(given).then((answer) => {
    if (answer === undefined) throw Object.assign(new Error(tr("plugins.a_plugin_stopped_this", { method })), { code: "stopped_by_plugin" });
    return answer as ResponseResult;
  });
}

function send(method: string, params: Record<string, unknown> = {}, from?: string): Promise<ResponseResult> {
  const last = (value: { method: string; params: Record<string, unknown> }) => window.handler.request(value.method, value.params);
  if (ANSWERS.has(method) || !(intercepting("request") || (intercepting("pane.open") && OPENING.has(method)))) return last({ method, params });
  const open = (value: { method: string; params: Record<string, unknown> }) => (OPENING.has(value.method) ? intercepted("pane.open", value, last, from) : last(value));
  return answered(intercepted("request", { method, params }, open, from), method);
}

export function onRequest(listener: RequestListener): void {
  requestListeners.add(listener);
}

export function requestFrom(from: string | undefined, method: string, params?: Record<string, unknown>): Promise<ResponseResult> {
  if (FOCUSING.has(method) && !leads()) window.handler.leadWindows();
  const answer = send(method, params, from);
  for (const listener of requestListeners) listener(method, params, answer);
  return answer;
}

export const bridge: HandlerBridge = {
  ...window.handler,
  request: (method, params) => requestFrom(undefined, method, params),
};
