import { tr } from "@handler/shared/i18n";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, screen, shell, session, systemPreferences, webContents, type Tray, type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type Rectangle, type WebContents } from "electron";
import { url as inspectorUrl } from "node:inspector";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve as resolvePath } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  ClientConnection,
  DEFAULT_KEYS,
  configDir,
  configPath,
  dropOwnTheme,
  adoptLoginShellEnvironment,
  ApiError,
  ensureDaemon,
  isDaemonRunning,
  loadConfig, pathFromConfig,
  maskText,
  os,
  parseConfigText,
  proveWindow,
  receivePass,
  requestOnce,
  readEnv,
  recordError,
  recordNotification,
  sessionPath,
  setConfigText,
  unmaskText,
  upgradeDaemon,
  usesFarDaemon,
  pluginTexts,
  useLanguage,
  windowEnvironment,
  userConfiguredKeyFields,
  writeConfigText,
  writeConfigValue,
  type EventEnvelope,
  type HandlerConfig,
} from "@handler/shared";
import { gitInfo, hostName, lastLine, parseGitInfo, runClaudeCommand, runShellDetached, runStatusCommand, type ActiveContext } from "./host.js";
import { desktop } from "./desktop.js";
import { inputSourceHelper, setAsciiInputSource } from "./input-source.js";
import { acceptBrowsers, browserInUse, hostBrowserIn, stopBrowsers } from "./browser.js";
import { dropPictures, keepPicture, readPicture, sweepPictures } from "./draft-pictures.js";
import { acceptUpdates, bundleBuild, finish, giveOver, handoffToken, stopAccepting, takeOver, updating, type AppShape, type HandoffSource } from "./handoff.js";
import { followThemes, listThemes, saveTheme, type ThemeDraft } from "./themes.js";
import { allowPluginScheme, servePluginFiles } from "./plugin-files.js";
import { initSafeMode, safeMode, safeQuery, setSafeMode, watchWindow } from "./safe-mode.js";
import { guardMicrophone, serveMicrophone } from "./microphone.js";
import { currentOf } from "./place.js";
import { dropPrefs, readPrefs, writePref } from "./prefs.js";
import { tellSeen, watchScreen } from "./seen.js";
import { readSheet } from "./sheet.js";
import { far, farAt, farOfContext, followMachines, hurryMachine, machineStates, MOST_SENT, stopMachines, withFar } from "./far.js";
import { farSeat, type FarSeat } from "@handler/shared/joined/connection";
import type { Peer } from "@handler/shared/joined/peer";
import { followVersions, installVersion, lookForVersion, type NewVersion } from "./updates.js";
import { storageFolders, trashOldFiles } from "./storage.js";
import { eventCombos, matchesCombo, type Combo } from "../renderer/keys.js";
import type { WindowPlace } from "../renderer/windows.js";
import { EDITOR_SCHEMES, LINE_LINK_SCHEMES } from "../link-schemes.js";

if (app.isPackaged && !app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", join(app.getPath("appData"), "handler"));
allowPluginScheme();

const here = dirname(fileURLToPath(import.meta.url));
const assetsDir = resolvePath(here, "..", "assets");

interface WindowClient {
  window: BrowserWindow;
  seat: string;
  looks: string[];
  shown: string[];
  far: FarSeat;
  connection: Peer | null;
  connecting: Promise<Peer> | null;
  pending: EventEnvelope[];
  flushScheduled: boolean;
  reconnecting: Promise<void> | null;
  held: { method: string; params: Record<string, unknown> }[];
  webviewKeys: Combo[];
}

const HELD_INPUT_LIMIT = 10_000;
const ANSWER_POLL_MS = 20;
const FAR_GIT_MS = 20_000;
const LANGUAGE_QUIET_MS = 800;
const LOCK_RETRY_MS = 500;
const LOCK_TRIES = 20;
const steered = () => app.isPackaged && (inspectorUrl() !== undefined || app.commandLine.hasSwitch("remote-debugging-port") || app.commandLine.hasSwitch("remote-debugging-pipe"));
process.on("SIGUSR1", () => undefined);
const arrivalToken = handoffToken(process.argv);
let arriving = arrivalToken !== null;
desktop.start();
if (arriving) desktop.background(true);
const sharesWindow = os.name !== "macos" && !readEnv("REMOTE") && !readEnv("SESSION");
const opensThroughDaemon = os.name !== "macos" && !usesFarDaemon() && app.isPackaged && !steered();
const start = opensThroughDaemon ? await receivePass() : null;
const pass = start?.pass ?? null;
if (start && !start.opened) await askDaemonToOpen();

async function askDaemonToOpen(): Promise<never> {
  if (sharesWindow && !app.requestSingleInstanceLock()) app.exit(0);
  app.releaseSingleInstanceLock();
  try {
    await ensureDaemon();
    await upgradeDaemon().catch((error: Error) => console.error(`Handler: daemon upgrade skipped: ${error.message}`));
    await requestOnce("app.open_window", { env: windowEnvironment(process.env), args: [] });
  } catch (error) {
    if (!(error instanceof ApiError && error.code === "window_opening")) {
      await app.whenReady();
      dialog.showErrorBox("Handler", (error as Error).message);
      app.exit(1);
    }
  }
  app.exit(0);
  return new Promise<never>(() => undefined);
}

if (sharesWindow && !arriving) {
  if (!app.requestSingleInstanceLock()) app.exit(0);
  app.on("second-instance", () => showPane(null));
}

async function holdWindow(): Promise<void> {
  if (!sharesWindow) return;
  for (let tries = 0; tries < LOCK_TRIES && !app.requestSingleInstanceLock(); tries += 1) await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
  app.on("second-instance", () => showPane(null));
}

const clients = new Map<number, WindowClient>();
let themeFolders: ReturnType<typeof followThemes> | null = null;
let current: { config: HandlerConfig; diagnostics: string[]; path: string } = loadConfig(null);
let spoken = useLanguage(current.config.ui.language);
const ONBOARDING_PREF = "handler.onboarding";
if (!existsSync(current.path) && !existsSync(sessionPath()) && !readEnv("REMOTE")) writePref(ONBOARDING_PREF, "pending");
const notifications = new Map<string, Notification>();
const SAME_NOTICE_MS = 3000;
let lastNotice = { text: "", at: 0 };

function noticeGroup(paneId: string): string {
  return `pane:${paneId}`;
}

function clearNotices(paneIds: string[]): void {
  for (const group of paneIds.map(noticeGroup)) {
    notifications.delete(group);
    desktop.clearNotice(group);
  }
}

function broadcast(channel: string, ...args: unknown[]): void {
  for (const client of clients.values()) if (!client.window.isDestroyed()) client.window.webContents.send(channel, ...args);
}

function focusedClient(): WindowClient | undefined {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused) return clients.get(focused.webContents.id);
  return clientAt(lead) ?? liveClients().at(-1);
}

function clientAt(seat: string): WindowClient | undefined {
  return liveClients().find((client) => client.seat === seat);
}

function clientLooking(paneId: string | null): WindowClient | undefined {
  const looking = liveClients().filter((client) => paneId !== null && client.looks.includes(paneId));
  return looking.find((client) => client.seat === lead) ?? looking[0] ?? focusedClient();
}

function clientOf(sender: WebContents): WindowClient | undefined {
  return clients.get(sender.id);
}

function flushEvents(client: WindowClient): void {
  client.flushScheduled = false;
  if (client.pending.length === 0 || client.window.isDestroyed()) {
    client.pending = [];
    return;
  }
  const batch = client.pending;
  client.pending = [];
  client.window.webContents.send("handler:events", batch);
}

function queueEvent(client: WindowClient, event: EventEnvelope): void {
  if (event.event === "app_shot_requested") {
    if (client === (focusedClient() ?? [...clients.values()][0])) void saveShot(client, event.data as { request_id: string; path: string });
    return;
  }
  if (event.event === "config_reloaded" && client === [...clients.values()][0]) reloadConfig(false);
  client.pending.push(event);
  if (!client.flushScheduled) {
    client.flushScheduled = true;
    setImmediate(() => flushEvents(client));
  }
}

let daemonReady: Promise<void> | null = null;

function prepareDaemon(): Promise<void> {
  daemonReady ??= (async () => {
    void adoptLoginShellEnvironment(20_000);
    await ensureDaemon();
    await upgradeDaemon().catch((err: Error) => console.error(`Handler: daemon upgrade skipped: ${err.message}`));
  })().catch((err: Error) => {
    daemonReady = null;
    throw err;
  });
  return daemonReady;
}

async function openConnection(): Promise<ClientConnection> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    try {
      const connection = await ClientConnection.open();
      if (pass) await proveWindow(connection, pass);
      return connection;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

async function connect(client: WindowClient): Promise<Peer> {
  if (client.reconnecting) await client.reconnecting;
  if (client.connection) return client.connection;
  if (client.connecting) return client.connecting;
  client.connecting = (async () => {
    await prepareDaemon();
    const opened = withFar(await openConnection(), client.far);
    if (steered()) opened.notify("client.steered", {});
    opened.on("event", (event: EventEnvelope) => {
      if (event.event === "plugins_changed") changeLanguage();
      queueEvent(client, event);
    });
    opened.on("close", () => {
      if (client.connection !== opened) return;
      client.connection = null;
      if (quitting || client.window.isDestroyed()) return;
      client.window.webContents.send("handler:disconnected");
      client.reconnecting = waitForDaemon(client).finally(() => {
        client.reconnecting = null;
        if (!quitting && !client.window.isDestroyed()) client.window.webContents.send("handler:reconnected");
      });
    });
    client.connection = opened;
    for (const { method, params } of client.held.splice(0)) opened.notify(method, params);
    if (!isDeepStrictEqual(loadConfig(current.config).config, current.config)) reloadConfig(false);
    return opened;
  })().finally(() => {
    client.connecting = null;
  });
  return client.connecting;
}

async function saveShot(client: WindowClient, request: { request_id: string; path: string }): Promise<void> {
  let result: { path?: string; error?: string };
  try {
    const image = await client.window.webContents.capturePage();
    await mkdir(dirname(request.path), { recursive: true });
    await writeFile(request.path, image.toPNG());
    result = { path: request.path };
  } catch (err) {
    result = { error: (err as Error).message };
  }
  await client.connection?.request("client.shot_result", { request_id: request.request_id, ...result }).catch(() => undefined);
}

async function waitForDaemon(client: WindowClient): Promise<void> {
  const started = Date.now();
  let restarted = false;
  while (!quitting && !client.window.isDestroyed()) {
    if (await isDaemonRunning()) return;
    if (!restarted && Date.now() - started > 10_000) {
      restarted = true;
      await ensureDaemon().catch((err: Error) => console.error(`Handler: daemon restart failed: ${err.message}`));
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, ANSWER_POLL_MS));
  }
}

function anyConnection(): Peer | null {
  for (const client of clients.values()) if (client.connection) return client.connection;
  return null;
}

function configPayload() {
  return {
    config: current.config,
    diagnostics: current.diagnostics,
    path: current.path,
    userFields: userConfiguredKeyFields(current.config.keys),
    defaultKeys: DEFAULT_KEYS,
    hostname: hostName(),
    systemAccent: `#${systemPreferences.getAccentColor().slice(0, 6)}`,
    remote: readEnv("REMOTE") ?? null,
    onboarding: current.config.onboarding ?? readPrefs()[ONBOARDING_PREF] === "pending",
  };
}

function prepareInputSourceHelper(): void {
  if (current.config.experimental.switch_ascii_input_source_in_prefix) void inputSourceHelper();
}

function reloadConfig(notifyDaemon: boolean): void {
  current = loadConfig(current.config);
  changeLanguage();
  prepareInputSourceHelper();
  buildMenu();
  broadcast("handler:config", configPayload());
  if (notifyDaemon) void anyConnection()?.request("server.reload_config").catch(() => undefined);
}

function changeLanguage(): void {
  const next = useLanguage(current.config.ui.language);
  if (next.language === spoken.language && JSON.stringify(next.messages) === JSON.stringify(spoken.messages)) return;
  spoken = next;
  trayKey = "";
  if (trayState && !arriving) showTray(trayState);
  buildDockMenu();
  for (const client of liveClients()) void redrawWindow(client).catch((err: Error) => console.error(`Handler: window language: ${err.message}`));
}

async function redrawWindow(client: WindowClient): Promise<void> {
  const { window } = client;
  const wanted = spoken;
  const ended = () => wanted !== spoken || window.isDestroyed() || updating();
  while (browserInUse() || Date.now() - (await askWindow(client, "lastInputAt")) < LANGUAGE_QUIET_MS) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (ended()) return;
  }
  const state = await askWindow(client, "capture");
  if (ended()) return;
  await window.loadFile(join(here, "index.html"), { query: windowQuery(client.seat) });
  await askWindow(client, "restore", state);
  tellWindows();
}

function command(name: string): () => void {
  return () => {
    const client = focusedClient();
    if (client && !client.window.isDestroyed()) client.window.webContents.send("handler:command", name);
  };
}

function history(name: "undo" | "redo"): () => void {
  return () => {
    webContents.getFocusedWebContents()?.[name]();
    command(name)();
  };
}

const ZOOM_PREF = "handler.zoom";
const ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5, 1.75, 2];

function savedZoom(): number {
  const zoom = Number(readPrefs()[ZOOM_PREF]);
  return ZOOM_STEPS.includes(zoom) ? zoom : 1;
}

function setZoom(zoom: number): void {
  writePref(ZOOM_PREF, String(zoom));
  for (const { window } of clients.values()) if (!window.isDestroyed()) window.webContents.setZoomFactor(zoom);
}

function stepZoom(step: 1 | -1): () => void {
  return () => setZoom(ZOOM_STEPS[ZOOM_STEPS.indexOf(savedZoom()) + step] ?? savedZoom());
}

let menuScreens: { key: string; title: string }[] = [];

ipcMain.on("handler:menu-screens", (_event, screens: { key: string; title: string }[]) => {
  if (JSON.stringify(screens) === JSON.stringify(menuScreens)) return;
  menuScreens = screens;
  buildMenu();
});

const separator: MenuItemConstructorOptions = { type: "separator" };
let menuBarItems: { id: string; label: string; key: string | null }[] = [];

ipcMain.on("handler:menu-bar-items", (_event, items: typeof menuBarItems) => {
  if (JSON.stringify(items) === JSON.stringify(menuBarItems)) return;
  menuBarItems = items;
  buildMenu();
});

function pluginMenu(): MenuItemConstructorOptions[] {
  if (menuBarItems.length === 0) return [];
  const send = (id: string) => () => {
    const client = focusedClient();
    if (client && !client.window.isDestroyed()) client.window.webContents.send("handler:menu-bar-item", id);
  };
  return [{ label: tr("menu.plugins"), submenu: menuBarItems.map(({ id, label, key }) => ({ label, ...(key ? { accelerator: key } : {}), click: send(id) })) }];
}

function buildMenu(): void {
  const checkForUpdates = { label: tr("menu.check_for_updates"), click: () => void updateFromMenu() };
  const settings = { label: tr("menu.settings"), accelerator: "CmdOrCtrl+,", click: command("settings") };
  const shortcuts = { label: tr("menu.keyboard_shortcuts"), click: command("help") };
  const reloadSettings = { label: tr("menu.reload_settings"), accelerator: "CmdOrCtrl+Shift+,", click: () => reloadConfig(true) };
  const closeWindow = { label: tr("menu.close_window_only"), click: command("detach") };
  const files = [{ label: tr("menu.new_window"), accelerator: desktop.menuInWindow ? "Ctrl+Shift+N" : "Cmd+N", click: () => openNewWindow() }, separator, { label: tr("menu.duplicate_session"), click: command("clone-session") }, { label: tr("menu.reopen_closed_tab"), click: command("reopen-tab") }];
  const edit: MenuItemConstructorOptions = {
    label: tr("menu.edit"),
    submenu: [
      { label: tr("menu.undo"), accelerator: "CmdOrCtrl+Z", click: history("undo") },
      { label: tr("menu.redo"), accelerator: "CmdOrCtrl+Shift+Z", click: history("redo") },
      separator,
      { role: "cut", label: tr("menu.cut"), accelerator: "CmdOrCtrl+X" },
      { label: tr("menu.copy"), accelerator: "CmdOrCtrl+C", click: command("copy") },
      { role: "paste", ...(desktop.menuInWindow ? { label: tr("menu.paste") } : {}), accelerator: "CmdOrCtrl+V" },
      { label: tr("menu.select_all"), accelerator: "CmdOrCtrl+A", click: command("select-all") },
      separator,
      { label: tr("menu.find"), accelerator: "CmdOrCtrl+F", click: command("find") },
    ],
  };
  const view: MenuItemConstructorOptions = {
    label: tr("menu.view"),
    submenu: [
      { label: tr("menu.dashboard"), click: command("dashboard") },
      ...menuScreens.map(({ key, title }) => ({ label: title, click: command(`screen:${key}`) })),
      { label: tr("menu.search"), click: command("search") },
      { label: tr("menu.find_conversation"), click: command("conversation-search") },
      { label: tr("menu.schedules"), click: command("schedules") },
      { label: tr("menu.show_or_hide_sidebar"), click: command("toggle-sidebar") },
      { label: tr("menu.go_to"), click: command("goto") },
      { label: tr("menu.claude_usage"), click: command("claude-usage") },
      separator,
      { label: tr("menu.zoom_in"), accelerator: "CmdOrCtrl+Plus", click: stepZoom(1) },
      { label: tr("menu.zoom_in"), accelerator: "CmdOrCtrl+=", visible: false, acceleratorWorksWhenHidden: true, click: stepZoom(1) },
      { label: tr("menu.zoom_out"), accelerator: "CmdOrCtrl+-", click: stepZoom(-1) },
      { label: tr("menu.actual_size"), click: () => setZoom(1) },
      separator,
      { role: "togglefullscreen", ...(desktop.menuInWindow ? { label: tr("menu.full_screen") } : {}) },
      { label: tr("menu.developer_tools"), click: () => focusedClient()?.window.webContents.toggleDevTools() },
      { label: tr("menu.inspect_parts"), click: command("inspect-parts") },
      { label: tr("menu.without_plugins"), type: "checkbox", checked: safeMode(), accelerator: "CmdOrCtrl+Shift+Alt+P", registerAccelerator: false, click: () => setSafeMode(!safeMode()) },
    ],
  };
  const nextWindow = { label: tr("menu.next_window"), accelerator: "CmdOrCtrl+`", click: focusNextWindow };
  const template: MenuItemConstructorOptions[] = desktop.menuInWindow
    ? [
        { label: tr("menu.file"), submenu: [...files, separator, settings, reloadSettings, separator, closeWindow, { label: tr("menu.exit"), click: () => app.quit() }] },
        edit,
        view,
        ...pluginMenu(),
        { label: tr("menu.window"), submenu: [nextWindow] },
        { label: tr("menu.help"), submenu: [shortcuts, checkForUpdates, separator, { role: "about", label: tr("menu.about") }] },
      ]
    : [
        {
          label: app.name,
          submenu: [{ role: "about" }, checkForUpdates, separator, settings, shortcuts, reloadSettings, separator, closeWindow, separator, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, separator, { role: "quit" }],
        },
        { label: tr("menu.file"), submenu: files },
        edit,
        view,
        ...pluginMenu(),
        { label: tr("menu.window"), role: "window", submenu: [{ role: "minimize", accelerator: "" }, { role: "zoom" }, separator, nextWindow, { role: "front" }] },
        { role: "help", submenu: [shortcuts] },
      ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.on("handler:menu-bar", (event) => {
  event.returnValue = desktop.menuInWindow ? Menu.getApplicationMenu()!.items.map(({ label }) => label) : [];
});

ipcMain.handle("handler:menu-open", (event, index: number, x: number, y: number) => {
  const zoom = event.sender.getZoomFactor();
  return new Promise<void>((resolve) => Menu.getApplicationMenu()!.items[index]!.submenu!.popup({ window: clientOf(event.sender)?.window, x: Math.round(x * zoom), y: Math.round(y * zoom), callback: resolve }));
});

function buildDockMenu(): void {
  app.dock?.setMenu(Menu.buildFromTemplate([{ label: tr("menu.new_window"), click: () => openNewWindow() }]));
}

let quitting = false;
let handedOver = false;
app.on("before-quit", () => {
  rememberWindows();
  quitting = true;
  anyConnection()?.notify("app.quitting", {});
});

let badge = 0;

ipcMain.on("handler:dock-badge", (_event, count: number) => {
  badge = count;
  if (!arriving) showBadge(count);
});

function showBadge(count: number): void {
  desktop.badge(Number.isInteger(count) ? count : 0, liveClients().map(({ window }) => window));
}

interface TrayPane {
  pane_id: string;
  label: string;
}

let tray: Tray | null = null;
let trayKey = "";
let trayState: { working: TrayPane[]; waiting: TrayPane[] } | null = null;

function showPane(paneId: string | null): void {
  const client = clientLooking(paneId);
  if (!client) return;
  if (client.window.isMinimized()) client.window.restore();
  client.window.show();
  client.window.focus();
  app.focus({ steal: true });
  if (paneId) client.window.webContents.send("handler:notification-click", paneId);
}

ipcMain.on("handler:pane-show", (_event, paneId: string) => showPane(paneId));

ipcMain.on("handler:tray", (_event, state: { working: TrayPane[]; waiting: TrayPane[] }) => {
  trayState = state;
  if (!arriving) showTray(state);
});

function showTray(state: { working: TrayPane[]; waiting: TrayPane[] }): void {
  const key = JSON.stringify(state);
  if (key === trayKey) return;
  trayKey = key;
  if (!tray) {
    tray = desktop.tray(assetsDir);
    if (desktop.menuInWindow) tray.on("click", () => showPane(null));
  }
  desktop.labelTray(tray, state.waiting.length ? tr("menu.tray_title_waiting", { working: state.working.length, waiting: state.waiting.length }) : `Handler ${state.working.length}`);
  tray.setToolTip(tr("menu.handler_working_waiting_for_you", { count: state.working.length, count2: state.waiting.length }));
  const item = (pane: TrayPane): MenuItemConstructorOptions => ({ label: pane.label, click: () => showPane(pane.pane_id) });
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: tr("menu.waiting_for_you", { count: state.waiting.length }), enabled: false },
      ...state.waiting.slice(0, 10).map(item),
      { type: "separator" },
      { label: tr("menu.working", { count: state.working.length }), enabled: false },
      ...state.working.slice(0, 10).map(item),
      { type: "separator" },
      { label: tr("menu.open_dashboard"), click: () => {
        showPane(null);
        command("dashboard")();
      } },
      { label: tr("menu.new_tab"), click: () => {
        showPane(null);
        command("new-tab")();
      } },
      { type: "separator" },
      { label: tr("menu.quit_handler"), click: () => app.quit() },
    ]),
  );
}

const WINDOWS_PREF = "handler.windows";
const PLACE_PREF = "handler.place";
const KEPT_WHEN_CLOSED = "handler.agentDrafts@";
const NEXT_WINDOW_PX = 28;
const FOCUS_SETTLE_MS = 50;
const REMEMBER_MS = 500;

interface SavedWindow {
  seat: string;
  bounds: Rectangle;
  minimized: boolean;
  fullscreen: boolean;
  lead: boolean;
}

interface WindowOptions {
  seat?: string;
  saved?: SavedWindow;
  bounds?: Partial<Rectangle>;
  askPaneKind?: boolean;
  arriving?: boolean;
}

let lead = "main";
let openingSeats: string[] = [];
let rememberTimer: ReturnType<typeof setTimeout> | undefined;

const newSeat = () => randomUUID().slice(0, 8);
const placeKey = (seat: string) => (seat === "main" ? PLACE_PREF : `${PLACE_PREF}@${seat}`);

const openSeats = () => [...new Set([...openingSeats, ...liveClients().map(({ seat }) => seat)])];

function tellWindows(): void {
  if (quitting) return;
  const live = liveClients();
  const open = openSeats();
  const focused = live.some(({ window }) => window.isFocused());
  for (const client of live) client.window.webContents.send("handler:windows", { lead, focused, open, shown: live.flatMap((other) => (other === client ? [] : other.shown)) });
}

function rememberWindows(): void {
  clearTimeout(rememberTimer);
  if (arriving || quitting || handedOver) return;
  const windows = liveClients().map(({ seat, window }): SavedWindow => ({ seat, bounds: window.getNormalBounds(), minimized: window.isMinimized(), fullscreen: window.isFullScreen(), lead: seat === lead }));
  if (windows.length > 0) writePref(WINDOWS_PREF, JSON.stringify(windows));
}

function rememberSoon(): void {
  clearTimeout(rememberTimer);
  rememberTimer = setTimeout(rememberWindows, REMEMBER_MS);
}

function savedWindows(): SavedWindow[] {
  try {
    return JSON.parse(readPrefs()[WINDOWS_PREF] ?? "[]") as SavedWindow[];
  } catch {
    return [];
  }
}

function onScreen(bounds: Rectangle): boolean {
  const { workArea } = screen.getDisplayMatching(bounds);
  return bounds.x < workArea.x + workArea.width && bounds.x + bounds.width > workArea.x && bounds.y >= workArea.y && bounds.y < workArea.y + workArea.height;
}

function openSavedWindows(): void {
  const saved = savedWindows();
  if (saved.length === 0) return void createWindow({ seat: "main" });
  const front = saved.find((each) => each.lead) ?? saved.at(-1)!;
  lead = front.seat;
  openingSeats = saved.map(({ seat }) => seat);
  for (const each of saved) if (each !== front) createWindow({ seat: each.seat, saved: each });
  createWindow({ seat: front.seat, saved: front });
  openingSeats = [];
}

function openWindow(place: WindowPlace, options: WindowOptions = {}): void {
  const seat = newSeat();
  writePref(placeKey(seat), JSON.stringify(place));
  createWindow({ ...options, seat });
}

function openNewWindow(): void {
  const from = readPrefs()[placeKey(focusedClient()?.seat ?? lead)];
  const place = from ? (JSON.parse(from) as WindowPlace) : { workspaceId: null, tabId: null };
  openWindow({ ...place, screen: "dashboard" }, { askPaneKind: true });
}

function focusNextWindow(): void {
  const live = liveClients();
  const next = live[(live.findIndex(({ seat }) => seat === lead) + 1) % live.length];
  if (next?.window.isMinimized()) next.window.restore();
  next?.window.focus();
}

function forgetSeat(seat: string): void {
  dropPrefs(Object.keys(readPrefs()).filter((key) => key.endsWith(`@${seat}`) && !key.startsWith(KEPT_WHEN_CLOSED)));
}

ipcMain.on("handler:window-looks", (event, paneIds: string[]) => {
  const client = clientOf(event.sender);
  if (client) client.looks = paneIds;
});

ipcMain.on("handler:window-lead", (event) => {
  lead = clientOf(event.sender)?.seat ?? lead;
  tellWindows();
});

ipcMain.on("handler:window-open", (event, place: WindowPlace, point: { x: number; y: number } | null) => {
  if (!point) return openWindow(place);
  const own = clientOf(event.sender);
  const over = liveClients().filter(({ window }) => {
    const { x, y, width, height } = window.getBounds();
    return window.isVisible() && !window.isMinimized() && point.x >= x && point.x < x + width && point.y >= y && point.y < y + height;
  });
  if (own && over.includes(own)) return;
  const onto = over[0];
  if (!onto) return openWindow(place, { bounds: { x: Math.round(point.x - 160), y: Math.round(point.y - 20) } });
  onto.window.focus();
  onto.window.webContents.send("handler:tab-show", place.tabId);
});

const windowQuery = (seat: string) => ({ window: seat, lead, open: openSeats().join(","), language: spoken.language, locale: spoken.locale, ...(process.env.HANDLER_OPEN_APPROVALS ? { "open-approvals": "1" } : {}), ...safeQuery() });

function loadWindow(window: BrowserWindow): void {
  const seat = clientOf(window.webContents)?.seat;
  if (seat) void window.loadFile(join(here, "index.html"), { query: windowQuery(seat) });
}

function createWindow(options: WindowOptions = {}): BrowserWindow {
  const previous = options.arriving || options.saved ? undefined : focusedClient()?.window;
  const { width, height, x, y } = previous?.getNormalBounds() ?? { width: 1400, height: 900 };
  const beside = previous ? { x: x! + NEXT_WINDOW_PX, y: y! + NEXT_WINDOW_PX } : {};
  const { saved } = options;
  const bounds = saved ? (onScreen(saved.bounds) ? saved.bounds : { width: saved.bounds.width, height: saved.bounds.height }) : { width, height, ...beside, ...options.bounds };
  const seat = options.seat ?? newSeat();
  if (!options.arriving && !saved) lead = seat;
  const window = new BrowserWindow({
    ...bounds,
    title: "Handler",
    ...desktop.frame,
    ...(options.arriving ? { show: false, opacity: 0 } : {}),
    webPreferences: {
      preload: join(here, "window.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: true,
      autoplayPolicy: "no-user-gesture-required",
      zoomFactor: savedZoom(),
    },
  });
  if (saved?.fullscreen) window.setFullScreen(true);
  if (saved?.minimized) window.minimize();
  const id = window.webContents.id;
  const client: WindowClient = { window, seat, looks: [], shown: [], far: farSeat(), connection: null, connecting: null, pending: [], flushScheduled: false, reconnecting: null, held: [], webviewKeys: [] };
  clients.set(id, client);
  window.on("close", (event) => {
    if (quitting || !desktop.staysWithoutWindows || BrowserWindow.getAllWindows().length > 1) return;
    event.preventDefault();
    app.hide();
  });
  window.on("closed", () => {
    client.connection?.close();
    clients.delete(id);
    if (quitting || arriving) return;
    forgetSeat(seat);
    if (lead === seat) lead = liveClients().at(-1)?.seat ?? lead;
    tellWindows();
    rememberWindows();
  });
  window.webContents.on("did-finish-load", () => {
    window.webContents.setZoomFactor(savedZoom());
    tellSeen(window);
    if (options.arriving && !window.isFocused()) window.webContents.send("handler:window-focus", false);
    tellWindows();
  });
  hostBrowserIn(window);
  watchWindow(window, process.platform === "darwin");
  window.webContents.on("did-attach-webview", (_event, guest) => {
    guest.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || window.isDestroyed()) return;
      const key = { key: input.key, code: input.code, ctrlKey: input.control, altKey: input.alt, shiftKey: input.shift, metaKey: input.meta };
      const combos = eventCombos(key as KeyboardEvent);
      if (!client.webviewKeys.some((combo) => matchesCombo(combo, combos))) return;
      event.preventDefault();
      window.webContents.send("handler:webview-key", key);
    });
  });
  window.on("focus", () => {
    if (quitting) return;
    lead = seat;
    tellWindows();
    window.webContents.send("handler:window-focus", true);
    rememberSoon();
  });
  for (const change of ["move", "resize", "minimize", "restore", "enter-full-screen", "leave-full-screen"] as const) window.on(change as "move", rememberSoon);
  window.on("blur", () => {
    if (!window.isDestroyed()) window.webContents.send("handler:window-focus", false);
    setAsciiInputSource(false);
    setTimeout(tellWindows, FOCUS_SETTLE_MS);
  });
  tellWindows();
  rememberSoon();
  void window.loadFile(join(here, "index.html"), { query: { ...windowQuery(seat), ...(options.askPaneKind ? { new: "1" } : {}) } });
  return window;
}

function playSound(kind: "done" | "request", custom: string | null): void {
  const chosen = custom ? pathFromConfig(custom) : null;
  const path = chosen && existsSync(chosen) ? chosen : join(assetsDir, "sounds", `${kind}.mp3`);
  desktop.sound(path, clientAt(lead)?.window ?? liveClients()[0]?.window);
}

function senderClient(event: IpcMainEvent | IpcMainInvokeEvent): WindowClient {
  const client = clientOf(event.sender);
  if (!client) throw new Error("unknown window");
  return client;
}

ipcMain.handle("handler:request", async (event, method: string, params: Record<string, unknown>) => {
  const client = senderClient(event);
  const conn = await connect(client);
  const result = await conn.request(method, params);
  flushEvents(client);
  return result;
});

ipcMain.handle("handler:attach", async (event) => {
  const client = senderClient(event);
  const conn = await connect(client).catch((err: Error) => {
    recordError("app:attach", err);
    throw err;
  });
  const result = await conn.request("client.attach");
  flushEvents(client);
  return result;
});

ipcMain.on("handler:notify", (event, method: string, params: Record<string, unknown>) => {
  const client = clientOf(event.sender);
  if (!client) return;
  if (method === "client.shown_panes.set") {
    client.shown = params.pane_ids as string[];
    clearNotices(client.shown);
    tellWindows();
  }
  if (client.connection) client.connection.notify(method, params);
  else if (method === "pane.write" && client.held.length < HELD_INPUT_LIMIT) client.held.push({ method, params });
});

ipcMain.on("handler:clipboard-write", (_event, text: string) => {
  clipboard.writeText(text);
});

ipcMain.on("handler:texts", (event) => {
  event.returnValue = pluginTexts(spoken.language);
});
ipcMain.on("handler:pref-read", (event, key: string) => {
  event.returnValue = readPrefs()[key] ?? null;
});

ipcMain.on("handler:pref-keys", (event, prefix: string) => {
  event.returnValue = Object.entries(readPrefs()).flatMap(([key, value]) => (value && key.startsWith(prefix) ? [key] : []));
});

ipcMain.on("handler:pref-write", (_event, key: string, value: string) => {
  if (!handedOver) writePref(key, value);
  broadcast("handler:pref", key, value);
});

ipcMain.on("handler:paste-here", (event) => event.sender.paste());

ipcMain.handle("handler:clipboard-read", () => clipboard.readText());

const CLIPBOARD_IMAGE_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/bmp": "bmp" };

ipcMain.handle("handler:clipboard-image", async () => {
  for (const item of await clipboard.read()) {
    const type = item.types.find((t) => t in CLIPBOARD_IMAGE_TYPES);
    if (!type) continue;
    const blob = (await item.getType(type)) as Blob;
    const bytes = Buffer.from(await blob.arrayBuffer());
    if (bytes.length === 0 || bytes.length > 16 * 1024 * 1024) return null;
    return { extension: CLIPBOARD_IMAGE_TYPES[type]!, data: bytes.toString("base64") };
  }
  return null;
});

ipcMain.handle("handler:config-get", () => configPayload());

ipcMain.on("handler:config-reload", () => reloadConfig(true));

ipcMain.handle("handler:config-write", (_event, section: string | null, key: string, value: unknown) => {
  writeConfigValue(section, key, value, configPath());
  reloadConfig(true);
});

type ConfigChange = { section: string | null; key: string; value: unknown } | { content: string };

function planConfig(changes: ConfigChange[]): { path: string; before: string; after: string } {
  const path = configPath();
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  const after = changes.reduce((text, change) => ("content" in change ? unmaskText(change.content) : setConfigText(text, change.section, change.key, change.value)), before);
  if (changes.length === 0) return { path, before, after };
  const parsed = parseConfigText(after, null);
  if ("error" in parsed) throw new Error(parsed.error);
  const previous = parseConfigText(before, null);
  const known = "error" in previous ? [] : previous.diagnostics;
  const problem = parsed.diagnostics.find((line) => !known.includes(line));
  if (problem) throw new Error(problem);
  return { path, before, after };
}

ipcMain.handle("handler:config-preview", (_event, changes: ConfigChange[]) => {
  try {
    const { path, before, after } = planConfig(changes);
    return { path, before: maskText(before), after: maskText(after) };
  } catch (error) {
    return { error: (error as Error).message };
  }
});

ipcMain.handle("handler:config-apply", (_event, changes: ConfigChange[], expected: string) => {
  try {
    const { path, before, after } = planConfig(changes);
    if (maskText(before) !== expected) return { error: tr("menu.changed_after_you_previewed_it_review", { path }) };
    writeConfigText(after, path);
  } catch (error) {
    return { error: (error as Error).message };
  }
  reloadConfig(true);
  return { path: configPath() };
});

ipcMain.handle("handler:themes", () => listThemes());

ipcMain.handle("handler:theme-save", (_event, draft: ThemeDraft) => saveTheme(draft));

ipcMain.on("handler:redraw", (event) => {
  const client = clientOf(event.sender);
  if (client) void redrawWindow(client).catch((err: Error) => console.error(`Handler: window theme: ${err.message}`));
});

ipcMain.on("handler:title-symbols", (event, color: string) => desktop.titleSymbols(BrowserWindow.fromWebContents(event.sender), color));

ipcMain.handle("handler:machines", () => machineStates());

ipcMain.on("handler:machine-hurry", (_event, id: string) => hurryMachine(id));

ipcMain.handle("handler:storage", (_event, days: number) => storageFolders(days));

ipcMain.handle("handler:storage-clean", (_event, id: string, days: number) => trashOldFiles(id, days));

ipcMain.on("handler:shell-run", (_event, commandText: string, active: ActiveContext) => {
  const place = farOfContext(active);
  void (place ? far.run(place, commandText, active) : runShellDetached(commandText, active));
});

ipcMain.handle("handler:status-run", async (_event, commandText: string, timeout: number, active: ActiveContext, input?: string) => {
  const place = farOfContext(active);
  return place ? lastLine((await far.run(place, commandText, active, { input, timeout: timeout * 1000 })).out) : runStatusCommand(commandText, timeout, active, input);
});

ipcMain.handle("handler:claude-run", (_event, commandText: string, timeout: number, active: ActiveContext, input?: string) => runClaudeCommand(commandText, timeout, active, input));

const farGit = new Map<string, { at: number; info: Promise<ReturnType<typeof parseGitInfo> | null> }>();

ipcMain.handle("handler:git-info", (_event, cwd: string) => {
  const place = farAt(cwd);
  if (!place) return gitInfo(cwd);
  if (place.info.status !== "online") return farGit.get(cwd)?.info ?? null;
  const known = farGit.get(cwd);
  if (known && Date.now() - known.at < FAR_GIT_MS) return known.info;
  const info = far.git(place, cwd).then((said) => (said === null ? null : parseGitInfo(said)));
  farGit.set(cwd, { at: Date.now(), info });
  return info;
});

const fontFiles = new Map<string, Promise<ArrayBuffer | null>>();

ipcMain.handle("handler:font-data", (_event, family: string) => {
  const name = family.split(",")[0]!.trim().replace(/^['"]|['"]$/g, "");
  if (!name) return null;
  let loading = fontFiles.get(name);
  if (!loading) {
    loading = (async () => {
      try {
        const finder = (await import("font-finder")) as unknown as { listVariants(name: string): Promise<{ path: string; style: string; weight: number }[]> };
        const variants = await finder.listVariants(name);
        const regular = variants.find((v) => v.style === "normal" && v.weight === 400) ?? variants[0];
        if (!regular || !/\.(ttf|otf)$/i.test(regular.path)) return null;
        const bytes = await readFile(regular.path);
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      } catch {
        return null;
      }
    })();
    fontFiles.set(name, loading);
  }
  return loading;
});


const EXTERNAL_URL = new RegExp(`^(https?|mailto|file|${EDITOR_SCHEMES.join("|")}):`, "i");

ipcMain.on("handler:open-external", (_event, url: string) => {
  if (!EXTERNAL_URL.test(url)) return;
  if (!/^file:/i.test(url)) return void shell.openExternal(url);
  try {
    void openLocal(fileURLToPath(new URL(url)));
  } catch (err) {
    console.error(`open ${url}: ${(err as Error).message}`);
  }
});

function gitRoot(cwd: string): string | null {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dir === dirname(dir)) return null;
  }
}

function findFiles(paths: string[], cwd: string | null): Promise<({ path: string; folder: boolean } | null)[]> {
  const places = paths.map((path) => farAt(path, cwd));
  if (places.some(Boolean)) return far.findApart(paths, places, cwd, farAt(cwd), findFiles);
  const bases = cwd ? [...new Set([cwd, gitRoot(cwd) ?? cwd])] : [];
  return Promise.all(
    paths.map(async (path) => {
      const expanded = path === "~" || /^~[\\/]/.test(path) ? join(homedir(), path.slice(1)) : path;
      const options = isAbsolute(expanded) ? [expanded] : bases.map((base) => join(base, expanded));
      for (const option of options) {
        const found = await stat(option).catch(() => null);
        if (found) return { path: option, folder: found.isDirectory() };
      }
      return null;
    }),
  );
}

ipcMain.handle("handler:find-files", (_event, paths: string[], cwd: string | null) => findFiles(paths, cwd));

ipcMain.handle("handler:resolve-paths", async (_event, paths: string[], cwd: string | null) => (await findFiles(paths, cwd)).map((file) => file?.path ?? null));

const OPENABLE = new Set(
  [
    "pdf doc docx ppt pptx xls xlsx xlsm csv tsv txt md markdown mdx rtf html htm key pages numbers hwp hwpx epub",
    "png jpg jpeg gif webp svg heic tif tiff bmp ico mov mp4 m4v webm mp3 m4a wav aac caf",
    "js mjs cjs jsx ts mts cts tsx json jsonl yaml yml toml xml css scss sql log diff patch ini conf swift go rs java kt c h cpp hpp drawio",
  ]
    .join(" ")
    .split(" "),
);
const RUNS_WHEN_OPENED = new Set(os.name === "windows" ? ["js", "xlsm"] : []);
const BUNDLES = new Set(["app", "workflow", "action", "scptd", "prefpane", "kext", "bundle", "plugin", "saver", "qlgenerator", "osax", "pkg", "mpkg", "xpc", "appex", "framework"]);

async function safeToOpen(path: string): Promise<boolean> {
  const extension = extname(path).slice(1).toLowerCase();
  const found = await stat(path);
  if (found.isDirectory()) return !BUNDLES.has(extension) && !existsSync(join(path, "Contents"));
  return OPENABLE.has(extension) && !RUNS_WHEN_OPENED.has(extension) && (found.mode & 0o111) === 0;
}

async function openLocal(path: string): Promise<string> {
  const real = await realpath(path).catch(() => null);
  if (!real) return tr("menu.couldnt_find_the_file");
  if (await safeToOpen(real)) return shell.openPath(real);
  shell.showItemInFolder(real);
  return "";
}

function farRefusal(refused: "kind" | "missing" | "large"): string {
  if (refused === "large") return tr("app.far_too_large", { mb: MOST_SENT / 1024 / 1024 });
  return tr(refused === "kind" ? "app.far_open_kind" : "menu.couldnt_find_the_file");
}

ipcMain.handle("handler:open-path", async (_event, path: string, line: number | null, column: number | null) => {
  const place = farAt(path);
  if (place) {
    const copy = await far.copy(place, path, app.getPath("temp"));
    return "path" in copy ? shell.openPath(copy.path) : farRefusal(copy.refused);
  }
  const scheme = line ? LINE_LINK_SCHEMES.find((name) => app.getApplicationNameForProtocol(`${name}://`) !== "") : undefined;
  if (!scheme) return openLocal(path);
  const encoded = (os.name === "windows" ? `/${path.replaceAll("\\", "/")}` : path).split("/").map((part) => (/^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join("/");
  await shell.openExternal(`${scheme}://file${encoded}:${line}${column ? `:${column}` : ""}`);
  return "";
});

ipcMain.handle("handler:stage-drop", (event, files: { path: string; name: string; data: Uint8Array | null }[]) => {
  app.focus({ steal: true });
  clientOf(event.sender)?.window.focus();
  return Promise.all(
    files.map(async ({ path, name, data }) => {
      if (path && !/\/TemporaryItems\/NSIRD_[^/]*\//.test(path)) return path;
      const bytes = path ? await readFile(path) : data!;
      const target = join(await mkdtemp(join(app.getPath("temp"), "handler-drop-")), basename(path || name));
      await writeFile(target, bytes);
      return target;
    }),
  );
});

ipcMain.on("handler:sound", (_event, kind: "done" | "request", custom: string | null) => {
  if (!arriving) playSound(kind, custom);
});

ipcMain.on("handler:ascii-input", (event, wanted: boolean) => {
  const client = clientOf(event.sender);
  if (!client || (wanted && !client.window.isFocused())) return;
  setAsciiInputSource(wanted);
});

ipcMain.on("handler:notification-record", (_event, title: string, body: string | null, result: "shown" | "skipped", reason: string) => recordNotification("app", title, body, result, reason));

ipcMain.on("handler:system-notification", (_event, title: string, body: string | null, paneId: string | null) => {
  if (arriving) return;
  if (!Notification.isSupported()) {
    recordNotification("app", title, body, "skipped", "Notification.isSupported=false");
    return;
  }
  const text = JSON.stringify([title, body, paneId]);
  if (text === lastNotice.text && Date.now() - lastNotice.at < SAME_NOTICE_MS) return;
  lastNotice = { text, at: Date.now() };
  const group = paneId ? noticeGroup(paneId) : null;
  const notification = new Notification({ title, body: body ?? "", silent: true, ...(group ? desktop.noticeGroup(group) : {}) });
  const key = group ?? notification.id;
  const forget = () => {
    if (notifications.get(key) === notification) notifications.delete(key);
  };
  notifications.get(key)?.close();
  notifications.set(key, notification);
  notification.on("click", () => {
    showPane(paneId);
    forget();
  });
  notification.on("close", forget);
  notification.on("show", () => recordNotification("app", title, body, "shown"));
  notification.on("failed", (_event, error) => recordNotification("app", title, body, "failed", String(error).slice(0, 200)));
  notification.show();
});

interface NativeMenuItem {
  label?: string;
  separator?: boolean;
  disabled?: boolean;
  checked?: boolean;
}

ipcMain.handle("handler:context-menu", (event, items: NativeMenuItem[], x: number, y: number) => {
  const client = clientOf(event.sender);
  return new Promise<number>((resolve) => {
    let chosen = -1;
    const menu = Menu.buildFromTemplate(
      items.map((item, index) =>
        item.separator
          ? { type: "separator" as const }
          : {
              label: item.label ?? "",
              enabled: !item.disabled,
              type: item.checked === undefined ? ("normal" as const) : ("checkbox" as const),
              checked: item.checked,
              click: () => {
                chosen = index;
              },
            },
      ),
    );
    menu.popup({
      window: client?.window,
      x: Math.round(x),
      y: Math.round(y),
      callback: () => setImmediate(() => resolve(chosen)),
    });
  });
});

ipcMain.handle("handler:confirm", async (event, title: string, detail: string, confirmLabel: string) => {
  const client = clientOf(event.sender);
  const options = { type: "warning" as const, buttons: [confirmLabel, tr("menu.cancel")], defaultId: 0, cancelId: 1, message: title, detail };
  const result = client ? await dialog.showMessageBox(client.window, options) : await dialog.showMessageBox(options);
  return result.response === 0;
});

const IMAGE_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

ipcMain.handle("handler:pick-files", async (event) => {
  const client = clientOf(event.sender);
  const options = { properties: ["openFile" as const, "multiSelections" as const] };
  const result = client ? await dialog.showOpenDialog(client.window, options) : await dialog.showOpenDialog(options);
  return result.canceled ? [] : result.filePaths;
});

ipcMain.handle("handler:pick-folder", async (event, from: string | null) => {
  const client = clientOf(event.sender);
  const options = { properties: ["openDirectory" as const, "createDirectory" as const], ...(from ? { defaultPath: from } : {}) };
  const result = client ? await dialog.showOpenDialog(client.window, options) : await dialog.showOpenDialog(options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
});

ipcMain.handle("handler:read-file-data", async (_event, path: string) => {
  const mime = IMAGE_MIME[extname(path).toLowerCase()];
  if (!mime) return null;
  const place = farAt(path);
  if (place) return far.read(place, path).then((bytes) => (bytes && bytes !== "large" ? { media_type: mime, data: bytes.toString("base64") } : null));
  const info = await stat(path).catch(() => null);
  if (!info || !info.isFile() || info.size > 20 * 1024 * 1024) return null;
  return { media_type: mime, data: (await readFile(path)).toString("base64") };
});

ipcMain.handle("handler:send-files", async (_event, paneId: string, paths: string[]) => {
  const place = farAt(paneId);
  return place ? Promise.all(paths.map(async (path) => far.send(place, basename(path), await readFile(path)))) : paths;
});

ipcMain.handle("handler:save-paste", async (_event, paneId: string, text: string) => {
  const place = farAt(paneId);
  if (place) return far.send(place, "paste.txt", Buffer.from(text));
  const dir = join(configDir(), "agent-pastes", paneId.replace(/[^A-Za-z0-9]/g, "-"));
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 6)}.txt`);
  await writeFile(file, text);
  return file;
});

ipcMain.handle("handler:keep-picture", (_event, name: string, data: string) => keepPicture(name, data));

ipcMain.handle("handler:read-picture", (_event, name: string) => readPicture(name));

ipcMain.handle("handler:drop-pictures", (_event, names: string[]) => dropPictures(names));

ipcMain.handle("handler:sweep-pictures", (_event, used: string[]) => sweepPictures(used));

async function sheetAt(path: string, sheet: number) {
  const place = farAt(path);
  if (!place) return readSheet(path, sheet);
  const copy = await far.copy(place, path, app.getPath("temp"));
  if (!("path" in copy)) throw new Error(farRefusal(copy.refused));
  return readSheet(copy.path, sheet).finally(() => rm(dirname(copy.path), { recursive: true, force: true }));
}

ipcMain.handle("handler:read-sheet", (_event, path: string, sheet: number) => sheetAt(path, sheet).catch((error: Error) => ({ error: error.message })));

ipcMain.on("handler:webview-keys", (event, combos: Combo[]) => {
  const client = clientOf(event.sender);
  if (client) client.webviewKeys = combos;
});

ipcMain.on("handler:detach", (event) => {
  const client = clientOf(event.sender);
  if (!client) return;
  client.connection?.close();
  client.connection = null;
  client.window.close();
});

systemPreferences.on("accent-color-changed", () => broadcast("handler:config", configPayload()));

function runningBundle(): string {
  if (os.name === "macos") return resolvePath(process.execPath, "..", "..", "..");
  return currentOf(dirname(process.execPath)) ?? dirname(process.execPath);
}

const bundlePath = app.isPackaged ? runningBundle() : null;

interface Handover {
  capture(): unknown;
  restore(state: unknown): Promise<void>;
  lastInputAt(): number;
}

function askWindow<K extends keyof Handover>(client: WindowClient, name: K, ...args: Parameters<Handover[K]>): Promise<Awaited<ReturnType<Handover[K]>>> {
  return client.window.webContents.executeJavaScript(`window.__handlerHandover.then((handover) => handover.${name}(${args.map((arg) => JSON.stringify(arg)).join(", ")}))`) as Promise<Awaited<ReturnType<Handover[K]>>>;
}

function liveClients(): WindowClient[] {
  return [...clients.values()].filter((client) => !client.window.isDestroyed());
}

const handoffSource: HandoffSource = {
  build: bundlePath ? bundleBuild(bundlePath) : null,
  bundle: bundlePath,
  inUse: browserInUse,
  async shape() {
    const focused = BrowserWindow.getFocusedWindow();
    const windows = await Promise.all(
      liveClients().map(async (client) => ({
        key: client.window.webContents.id,
        seat: client.seat,
        bounds: client.window.getNormalBounds(),
        source: client.window.isVisible() && !client.window.isMinimized() ? client.window.getMediaSourceId() : null,
        minimized: client.window.isMinimized(),
        fullscreen: client.window.isFullScreen(),
        state: await askWindow(client, "capture"),
      })),
    );
    return { windows, lead, front: focused?.webContents.id ?? null, active: focused !== null };
  },
  async lastInputAt() {
    return Math.max(0, ...(await Promise.all(liveClients().map((client) => askWindow(client, "lastInputAt")))));
  },
  handing(on) {
    handedOver = on;
  },
  finish() {
    quitting = true;
    tray?.destroy();
    app.exit(0);
  },
};

function acceptTools(): void {
  void acceptUpdates(handoffSource).catch((err: Error) => console.error(`Handler: updates cannot be received: ${err.message}`));
  void acceptBrowsers({ window: () => focusedClient()?.window ?? null, updating }).catch((err: Error) => console.error(`Handler: browsers cannot be opened: ${err.message}`));
}

const updates = {
  packaged: app.isPackaged,
  bundle: bundlePath && (os.name === "macos" || currentOf(bundlePath)) ? bundlePath : null,
  config: () => current.config.update,
  tell: (version: NewVersion, asked: boolean) => (asked ? focusedClient()?.window.webContents.send("handler:new-version", version, true) : broadcast("handler:new-version", version, false)),
  share: (share: number) => broadcast("handler:version-share", share),
  async hand() {
    if ((await giveOver(handoffSource, null)) === "done") finish(handoffSource);
  },
};

ipcMain.handle("handler:version-install", () => installVersion(updates));

async function updateFromMenu(): Promise<void> {
  const tell = (message: string, detail = "") => {
    const window = focusedClient()?.window;
    const options = { type: "info" as const, buttons: [tr("menu.ok")], message, detail };
    return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
  };
  try {
    if ((await giveOver(handoffSource, null)) === "done") finish(handoffSource);
    else {
      const looked = await lookForVersion(updates, true);
      const { releases } = updates.config();
      if (looked === "latest") await tell(tr("menu.you_have_the_latest_version"));
      if (looked === "nowhere") await tell(tr("menu.couldnt_check_for_a_new_version"), releases ? tr("menu.no_releases_at", { address: releases }) : tr("menu.no_address_for_new_versions"));
    }
  } catch (error) {
    await tell(tr("menu.couldnt_update"), (error as Error).message);
  }
}

const arrivals = new Map<number, WindowClient>();
let arrivedShape: AppShape | null = null;

function placeAbove(client: WindowClient, source: string | null): void {
  if (!source) return;
  try {
    client.window.moveAbove(source);
  } catch {
    client.window.showInactive();
  }
}

async function drawArrival(shape: AppShape): Promise<void> {
  arrivedShape = shape;
  lead = shape.lead ?? "main";
  openingSeats = shape.windows.flatMap(({ seat }) => seat ?? []);
  for (const [key, client] of arrivals) {
    if (shape.windows.some((window) => window.key === key)) continue;
    arrivals.delete(key);
    client.window.destroy();
  }
  await Promise.all(
    shape.windows.map(async (from) => {
      let client = arrivals.get(from.key);
      if (!client) {
        const window = createWindow({ arriving: true, seat: from.seat ?? (clientAt("main") ? newSeat() : "main") });
        client = clientOf(window.webContents)!;
        arrivals.set(from.key, client);
        window.setIgnoreMouseEvents(true);
        window.setBounds(from.bounds);
        placeAbove(client, from.source);
      } else if (JSON.stringify(client.window.getBounds()) !== JSON.stringify(from.bounds)) client.window.setBounds(from.bounds);
      await askWindow(client, "restore", from.state);
    }),
  );
  openingSeats = [];
}

async function showArrival(): Promise<void> {
  const shape = arrivedShape!;
  arriving = false;
  desktop.background(false);
  for (const from of shape.windows) {
    const { window } = arrivals.get(from.key)!;
    window.setIgnoreMouseEvents(false);
    placeAbove(arrivals.get(from.key)!, from.source);
    if (from.minimized) window.minimize();
    window.setOpacity(1);
    if (!from.minimized && !window.isVisible()) window.showInactive();
    if (from.fullscreen) window.setFullScreen(true);
  }
  if (trayState) showTray(trayState);
  showBadge(badge);
  tellWindows();
  if (shape.active) {
    app.focus({ steal: true });
    (shape.front === null ? undefined : arrivals.get(shape.front))?.window.focus();
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
}

function arrive(token: string): void {
  takeOver(token, {
    draw: drawArrival,
    show: showArrival,
    settled: () => {
      const front = arrivedShape?.active && arrivedShape.front !== null ? arrivals.get(arrivedShape.front) : undefined;
      if (front && !front.window.isDestroyed() && !front.window.isFocused()) {
        app.focus({ steal: true });
        front.window.focus();
      }
      arrivals.clear();
      rememberWindows();
      acceptTools();
      void holdWindow();
    },
    refused: () => {
      quitting = true;
      app.exit(1);
    },
  });
}

app.on("will-quit", () => {
  themeFolders?.stop();
  stopMachines();
  stopAccepting();
  stopBrowsers();
});

app.whenReady().then(() => {
  nativeTheme.themeSource = "dark";
  dropOwnTheme(process.env);
  servePluginFiles();
  initSafeMode({ windows: () => liveClients().map(({ window }) => window), load: loadWindow, menuChanged: () => {
    if (safeMode()) menuBarItems = [];
    buildMenu();
  } }, arrivalToken !== null);
  themeFolders = followThemes(() => broadcast("handler:themes-changed"));
  guardMicrophone(session.defaultSession, join(here, "index.html"));
  serveMicrophone();
  watchScreen();
  followMachines((machines) => broadcast("handler:machines-changed", machines));
  followVersions(updates);
  void adoptLoginShellEnvironment(20_000);
  prepareInputSourceHelper();
  buildMenu();
  buildDockMenu();
  if (arrivalToken) arrive(arrivalToken);
  else {
    openSavedWindows();
    acceptTools();
  }
  app.on("activate", () => {
    if (arriving) return;
    const windows = BrowserWindow.getAllWindows();
    if (windows.length === 0) createWindow();
    else if (!windows.some((w) => w.isVisible())) focusedClient()?.window.show();
  });
});

app.on("window-all-closed", () => {
  setAsciiInputSource(false);
  app.quit();
});
