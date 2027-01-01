import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";

type EventEnvelope = { event: string; data: Record<string, unknown> };

export function expose(prefix: string): void {
  const invoke = (name: string, ...args: unknown[]) => ipcRenderer.invoke(prefix + name, ...args);
  const send = (name: string, ...args: unknown[]) => ipcRenderer.send(prefix + name, ...args);
  const sendSync = (name: string, ...args: unknown[]) => ipcRenderer.sendSync(prefix + name, ...args) as unknown;
  const on = <T extends unknown[]>(name: string, listener: (...args: T) => void): (() => void) => {
    const wrapped = (_: IpcRendererEvent, ...args: unknown[]) => listener(...(args as T));
    ipcRenderer.on(prefix + name, wrapped);
    return () => ipcRenderer.off(prefix + name, wrapped);
  };

  contextBridge.exposeInMainWorld("handler", {
    home: process.env.HOME ?? process.env.USERPROFILE ?? "/",
    request: (method: string, params: Record<string, unknown> = {}) => invoke("request", method, params),
    notify: (method: string, params: Record<string, unknown>) => send("notify", method, params),
    attach: () => invoke("attach"),
    onEvent: (listener: (event: EventEnvelope) => void) =>
      on<[EventEnvelope[]]>("events", (events) => {
        for (const event of events) listener(event);
      }),
    onCommand: (listener: (command: string) => void) => on<[string]>("command", listener),
    onDisconnect: (listener: () => void) => on("disconnected", listener),
    onReconnect: (listener: () => void) => on("reconnected", listener),
    texts: () => sendSync("texts") as Record<string, string>,
    readPref: (key: string) => sendSync("pref-read", key) as string | null,
    prefKeys: (prefix: string) => sendSync("pref-keys", prefix) as string[],
    writePref: (key: string, value: string) => send("pref-write", key, value),
    onPref: (listener: (key: string, value: string) => void) => on<[string, string]>("pref", listener),
    writeClipboard: (text: string) => send("clipboard-write", text),
    readClipboard: () => invoke("clipboard-read"),
    readClipboardImage: () => invoke("clipboard-image"),
    paste: () => send("paste-here"),
    menuBar: () => sendSync("menu-bar") as string[],
    openMenu: (index: number, x: number, y: number) => invoke("menu-open", index, x, y),
    onSoundPlay: (listener: (url: string) => void) => on<[string]>("sound-play", listener),
    onPaste: (listener: (text: string) => void) => on<[string]>("paste", listener),
    getConfig: () => invoke("config-get"),
    reloadConfig: () => send("config-reload"),
    writeConfig: (section: string | null, key: string, value: unknown) => invoke("config-write", section, key, value),
    previewConfig: (changes: unknown[]) => invoke("config-preview", changes),
    applyConfig: (changes: unknown[], expected: string) => invoke("config-apply", changes, expected),
    machines: () => invoke("machines"),
    hurryMachine: (id: string) => send("machine-hurry", id),
    onMachines: (listener: (machines: unknown) => void) => on<[unknown]>("machines-changed", listener),
    storageFolders: (days: number) => invoke("storage", days),
    cleanStorage: (id: string, days: number) => invoke("storage-clean", id, days),
    onConfig: (listener: (payload: unknown) => void) => on<[unknown]>("config", (payload) => listener(payload)),
    runShell: (command: string, active: unknown) => send("shell-run", command, active),
    runStatus: (command: string, timeout: number, active: unknown, input?: string) => invoke("status-run", command, timeout, active, input),
    runClaudeCommand: (command: string, timeout: number, active: unknown, input?: string) => invoke("claude-run", command, timeout, active, input),
    gitInfo: (cwd: string) => invoke("git-info", cwd),
    fontData: (family: string) => invoke("font-data", family),
    setMenuScreens: (screens: { key: string; title: string }[]) => send("menu-screens", screens),
    setDockBadge: (count: number) => send("dock-badge", count),
    setTray: (state: { working: { pane_id: string; label: string }[]; waiting: { pane_id: string; label: string }[] }) => send("tray", state),
    openExternal: (url: string) => send("open-external", url),
    playSound: (kind: "done" | "request", custom: string | null) => send("sound", kind, custom),
    systemNotification: (title: string, body: string | null, paneId: string | null) => send("system-notification", title, body, paneId),
    recordNotification: (title: string, body: string | null, result: string, reason: string) => send("notification-record", title, body, result, reason),
    onNotificationClick: (listener: (paneId: string) => void) => on<[string]>("notification-click", listener),
    onWindowFocus: (listener: (focused: boolean) => void) => on<[boolean]>("window-focus", listener),
    onSeen: (listener: (seen: boolean) => void) => on<[boolean]>("seen", listener),
    detach: () => send("detach"),
    webviewKeys: (combos: unknown[]) => send("webview-keys", combos),
    onWebviewKey: (listener: (init: unknown) => void) => on<[unknown]>("webview-key", listener),
    asciiInput: (wanted: boolean) => send("ascii-input", wanted),
    onWindows: (listener: (state: unknown) => void) => on<[unknown]>("windows", listener),
    openWindow: (place: unknown, point: { x: number; y: number } | null) => send("window-open", place, point),
    leadWindows: () => send("window-lead"),
    lookAt: (paneIds: string[]) => send("window-looks", paneIds),
    showPane: (paneId: string) => send("pane-show", paneId),
    onShowTab: (listener: (tabId: string) => void) => on<[string]>("tab-show", listener),
    contextMenu: (items: unknown[], x: number, y: number) => invoke("context-menu", items, x, y),
    confirm: (title: string, detail: string, confirmLabel: string) => invoke("confirm", title, detail, confirmLabel),
    pathForFile: (file: File) => webUtils.getPathForFile(file),
    resolvePaths: (paths: string[], cwd: string | null) => invoke("resolve-paths", paths, cwd),
    findFiles: (paths: string[], cwd: string | null) => invoke("find-files", paths, cwd),
    openPath: (path: string, line: number | null, column: number | null) => invoke("open-path", path, line, column),
    stageDrop: (files: { path: string; name: string; data: Uint8Array | null }[]) => invoke("stage-drop", files),
    pickFiles: () => invoke("pick-files"),
    sendFiles: (paneId: string, paths: string[]) => invoke("send-files", paneId, paths),
    onNewVersion: (listener: (version: unknown, asked: boolean) => void) => on<[unknown, boolean]>("new-version", listener),
    onVersionShare: (listener: (share: number) => void) => on<[number]>("version-share", listener),
    installNewVersion: () => invoke("version-install"),
    pickFolder: (from: string | null) => invoke("pick-folder", from),
    readFileData: (path: string) => invoke("read-file-data", path),
    readSheet: (path: string, sheet: number) => invoke("read-sheet", path, sheet),
    savePaste: (paneId: string, text: string) => invoke("save-paste", paneId, text),
    keepPicture: (name: string, data: string) => invoke("keep-picture", name, data),
    readPicture: (name: string) => invoke("read-picture", name),
    dropPictures: (names: string[]) => invoke("drop-pictures", names),
    sweepPictures: (used: string[]) => invoke("sweep-pictures", used),
    askMicrophone: () => invoke("microphone"),
    openMicrophoneSettings: () => send("microphone-settings"),
    onBrowserOpen: (listener: (visit: unknown) => void) => on<[unknown]>("browser-open", listener),
    onBrowserClose: (listener: (id: number) => void) => on<[number]>("browser-close", listener),
    endBrowser: (id: number, reason: "user" | "chrome") => send("browser-end", id, reason),
  });
}
