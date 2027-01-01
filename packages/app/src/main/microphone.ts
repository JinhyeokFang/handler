import { ipcMain, type Session } from "electron";
import { pathToFileURL } from "node:url";
import { desktop } from "./desktop.js";

export function guardMicrophone(session: Session, page: string): void {
  const own = pathToFileURL(page).href;
  const ours = (url: string | undefined) => url?.split(/[?#]/)[0] === own;
  session.setPermissionRequestHandler((_contents, permission, answer, details) => {
    if (permission !== "media") return answer(true);
    const kinds = ("mediaTypes" in details && details.mediaTypes) || [];
    answer(details.isMainFrame && ours(details.requestingUrl) && kinds.every((kind) => kind === "audio"));
  });
  session.setPermissionCheckHandler((_contents, permission, _origin, details) => permission !== "media" || (details.isMainFrame && ours(details.requestingUrl) && details.mediaType !== "video"));
}

export function serveMicrophone(): void {
  ipcMain.handle("handler:microphone", () => desktop.microphone());
  ipcMain.on("handler:microphone-settings", () => desktop.openMicrophoneSettings());
}
