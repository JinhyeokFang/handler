import { app, BrowserWindow, powerMonitor } from "electron";
import { desktop } from "./desktop.js";

let locked = false;
let displayOff = false;
let changes = 0;

function seen(): boolean {
  return app.commandLine.hasSwitch("disable-renderer-backgrounding") || (!locked && !displayOff);
}

function set(next: { locked?: boolean; displayOff?: boolean }): void {
  changes += 1;
  locked = next.locked ?? locked;
  displayOff = next.displayOff ?? displayOff;
  for (const window of BrowserWindow.getAllWindows()) tellSeen(window);
}

function readLocked(): void {
  const asked = changes;
  desktop.readLocked((found) => {
    if (asked === changes) set({ locked: found });
  });
}

export function tellSeen(window: BrowserWindow): void {
  window.webContents.send("handler:seen", seen());
}

export function watchScreen(): void {
  readLocked();
  powerMonitor.on("lock-screen", () => set({ locked: true }));
  powerMonitor.on("unlock-screen", () => set({ locked: false, displayOff: false }));
  desktop.watchDisplay(set);
  app.on("browser-window-focus", () => {
    if (!locked && !displayOff) return;
    set({ displayOff: false });
    readLocked();
  });
}
