import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, nativeImage, Notification, shell, systemPreferences, Tray, type BrowserWindow, type BrowserWindowConstructorOptions, type NativeImage } from "electron";
import { os } from "@handler/shared";

export const APP_ID = "local.handler.app";
const TOAST_ID = "{8D6E9D90-EF0E-43BD-A0AC-32ACC4BBD863}";
const TITLE_BAR_PX = 34;
const TITLE_SYMBOLS = "#d8d3ca";
const BADGE_PX = 16;
const BADGE_BGRA = [0x5c, 0x6a, 0xff, 0xff];

interface ScreenState {
  locked?: boolean;
  displayOff?: boolean;
}

interface Desktop {
  menuInWindow: boolean;
  staysWithoutWindows: boolean;
  frame: BrowserWindowConstructorOptions;
  start(): void;
  background(on: boolean): void;
  badge(count: number, windows: BrowserWindow[]): void;
  tray(assets: string): Tray;
  labelTray(tray: Tray, title: string): void;
  sound(path: string, window: BrowserWindow | undefined): void;
  titleSymbols(window: BrowserWindow | null, color: string): void;
  noticeGroup(group: string): { groupId?: string };
  clearNotice(group: string): void;
  readLocked(told: (locked: boolean) => void): void;
  watchDisplay(told: (state: ScreenState) => void): void;
  microphone(): Promise<"granted" | "denied">;
  openMicrophoneSettings(): void;
}

function dot(): NativeImage {
  const middle = (BADGE_PX - 1) / 2;
  const pixels = Buffer.alloc(BADGE_PX * BADGE_PX * 4);
  for (let y = 0; y < BADGE_PX; y += 1) for (let x = 0; x < BADGE_PX; x += 1) if (Math.hypot(x - middle, y - middle) <= middle) pixels.set(BADGE_BGRA, (y * BADGE_PX + x) * 4);
  return nativeImage.createFromBitmap(pixels, { width: BADGE_PX, height: BADGE_PX });
}

const macos: Desktop = {
  menuInWindow: false,
  staysWithoutWindows: true,
  frame: { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 17 }, vibrancy: "sidebar", visualEffectState: "followWindow", backgroundColor: "#00000000" },
  start: () => undefined,
  background: (on) => app.setActivationPolicy(on ? "accessory" : "regular"),
  badge: (count) => app.dock?.setBadge(count > 0 ? String(count) : ""),
  tray: () => new Tray(nativeImage.createEmpty()),
  labelTray: (tray, title) => tray.setTitle(title),
  sound(path) {
    const child = spawn("afplay", [path], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  },
  titleSymbols: () => undefined,
  noticeGroup: (group) => ({ groupId: group }),
  clearNotice: (group) => Notification.removeGroup(group),
  readLocked: (told) => void execFile("/usr/sbin/ioreg", ["-n", "Root", "-d1", "-a"], { timeout: 5_000 }, (_err, stdout) => told(/<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(stdout ?? ""))),
  watchDisplay(told) {
    systemPreferences.subscribeWorkspaceNotification("NSWorkspaceScreensDidSleepNotification", () => told({ displayOff: true }));
    systemPreferences.subscribeWorkspaceNotification("NSWorkspaceScreensDidWakeNotification", () => told({ displayOff: false }));
  },
  async microphone() {
    const status = systemPreferences.getMediaAccessStatus("microphone");
    if (status === "granted") return "granted";
    if (status !== "not-determined") return "denied";
    return (await systemPreferences.askForMediaAccess("microphone")) ? "granted" : "denied";
  },
  openMicrophoneSettings: () => void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"),
};

const elsewhere: Omit<Desktop, "start" | "badge" | "microphone" | "openMicrophoneSettings"> = {
  menuInWindow: true,
  staysWithoutWindows: false,
  frame: { titleBarStyle: "hidden", titleBarOverlay: { color: "#00000000", symbolColor: TITLE_SYMBOLS, height: TITLE_BAR_PX }, backgroundColor: "#141312" },
  background: () => undefined,
  tray: (assets) => new Tray(nativeImage.createFromPath(join(assets, "icon.png")).resize({ width: 32, height: 32, quality: "best" })),
  labelTray: () => undefined,
  sound: (path, window) => window?.webContents.send("handler:sound-play", pathToFileURL(path).href),
  titleSymbols: (window, color) => window?.setTitleBarOverlay({ color: "#00000000", symbolColor: color || TITLE_SYMBOLS, height: TITLE_BAR_PX }),
  noticeGroup: () => ({}),
  clearNotice: () => undefined,
  readLocked: (told) => told(false),
  watchDisplay: () => undefined,
};

const windows: Desktop = {
  ...elsewhere,
  start() {
    app.setAppUserModelId(APP_ID);
    app.setToastActivatorCLSID(TOAST_ID);
    const link = join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", "Handler.lnk");
    if (!app.isPackaged || !existsSync(link)) return;
    const { target, appUserModelId, toastActivatorClsid } = shell.readShortcutLink(link);
    if (appUserModelId !== APP_ID || toastActivatorClsid?.toUpperCase() !== TOAST_ID) shell.writeShortcutLink(link, "update", { target, appUserModelId: APP_ID, toastActivatorClsid: TOAST_ID });
  },
  badge(count, open) {
    for (const window of open) window.setOverlayIcon(count > 0 ? dot() : null, count > 0 ? String(count) : "");
  },
  microphone: async () => (systemPreferences.getMediaAccessStatus("microphone") === "denied" ? "denied" : "granted"),
  openMicrophoneSettings: () => void shell.openExternal("ms-settings:privacy-microphone"),
};

const linux: Desktop = {
  ...elsewhere,
  start: () => undefined,
  badge: (count) => void app.setBadgeCount(count),
  microphone: async () => "granted",
  openMicrophoneSettings: () => undefined,
};

export const desktop: Desktop = { macos, windows, linux }[os.name];
