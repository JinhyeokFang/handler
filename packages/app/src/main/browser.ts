import { tr } from "@handler/shared/i18n";
import { rmSync } from "node:fs";
import type { Server, Socket } from "node:net";
import { ipcMain, session, type BrowserWindow, type OnBeforeRequestListenerDetails, type OnBeforeSendHeadersListenerDetails, type Session, type UploadData, type WebContents, type WebFrameMain } from "electron";
import { browserSocketPath, LineReader, type BrowserEndReason, type BrowserLogin, type BrowserOpen } from "@handler/shared";
import { belongsTo, bodyText, isGoogleLogin, isWebUrl, loginCookies, mayNavigate, mayRequest, parseOpen, PARTITION_PREFIX } from "./browser-rules.js";
import { openSocket } from "./handoff.js";

const PAGE_ANSWER_MS = 3_000;

export interface BrowserHost {
  window(): BrowserWindow | null;
  updating(): boolean;
}

interface Visit {
  id: number;
  open: BrowserOpen;
  partition: string;
  socket: Socket;
  window: BrowserWindow | null;
  guest: WebContents | null;
  asks: Map<number, (allow: boolean) => void>;
  bodies: Map<number, UploadData[]>;
  ended: boolean;
}

type Message = { type: string } & Record<string, unknown>;

const waiting: Visit[] = [];
const prepared = new Set<string>();
let current: Visit | null = null;
let count = 0;
let asked = 0;
let host: BrowserHost | null = null;
let server: Server | null = null;

function send(visit: Visit, message: Message): void {
  if (!visit.socket.destroyed) visit.socket.write(`${JSON.stringify(message)}\n`);
}

function end(visit: Visit, last: Message): void {
  if (visit.ended) return;
  visit.ended = true;
  for (const answer of visit.asks.values()) answer(false);
  visit.asks.clear();
  visit.bodies.clear();
  send(visit, last);
  visit.socket.end();
  if (current !== visit) {
    waiting.splice(waiting.indexOf(visit), 1);
    return;
  }
  current = null;
  if (visit.window && !visit.window.isDestroyed()) visit.window.webContents.send("handler:browser-close", visit.id);
  if (visit.guest) void session.fromPartition(visit.partition).cookies.flushStore().catch(() => undefined);
  const next = waiting.shift();
  if (next) void start(next);
}

function close(visit: Visit, reason: BrowserEndReason): void {
  end(visit, { type: "closed", reason });
}

function refuse(visit: Visit, code: "no_window" | "updating" | "failed", message: string): void {
  end(visit, { type: "error", code, message });
}

function ask(visit: Visit, details: OnBeforeRequestListenerDetails | OnBeforeSendHeadersListenerDetails, headers: Record<string, string>, body: string): Promise<boolean> {
  if (visit.ended) return Promise.resolve(false);
  const id = ++asked;
  const top = details.resourceType === "mainFrame";
  return new Promise((resolve) => {
    visit.asks.set(id, resolve);
    send(visit, { type: "request", id, request: { method: details.method, url: details.url.replace(/^ws/, "http"), headers, body, document: top || details.resourceType === "subFrame", top } });
  });
}

function prepare(ses: Session, partition: string): void {
  if (prepared.has(partition)) return;
  prepared.add(partition);
  ses.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on("will-download", (event) => event.preventDefault());
  const visitOf = (contents: number | undefined) => {
    if (!current || current.partition !== partition || current.ended) return null;
    return contents === undefined || !current.guest || contents === current.guest.id ? current : null;
  };
  ses.webRequest.onBeforeRequest((details, answer) => {
    const visit = visitOf(details.webContentsId);
    if (!visit || !mayRequest(details.url)) return answer({ cancel: true });
    if (details.resourceType === "mainFrame" && isGoogleLogin(details.url)) {
      answer({ cancel: true });
      close(visit, "google");
      return;
    }
    if (!visit.open.guard) return answer({ cancel: false });
    if (details.method.toUpperCase() === "POST") {
      visit.bodies.set(details.id, details.uploadData ?? []);
      return answer({ cancel: false });
    }
    void ask(visit, details, {}, "").then((allow) => answer({ cancel: !allow }));
  });
  ses.webRequest.onBeforeSendHeaders((details, answer) => {
    const visit = visitOf(details.webContentsId);
    if (!visit) return answer({ cancel: true });
    if (!visit.open.guard || details.method.toUpperCase() !== "POST") return answer({ cancel: false });
    const body = bodyText(visit.bodies.get(details.id));
    visit.bodies.delete(details.id);
    void ask(visit, details, details.requestHeaders, body).then((allow) => answer({ cancel: !allow }));
  });
}

async function forget(ses: Session, open: BrowserOpen): Promise<void> {
  if (open.fresh?.storage) await ses.clearStorageData({ storages: ["localstorage", "indexdb", "serviceworkers", "cachestorage"] });
  const names = open.fresh?.cookies ?? [];
  if (names.length === 0) return;
  for (const cookie of await ses.cookies.get({})) {
    if (!cookie.domain || !names.includes(cookie.name) || !belongsTo(cookie.domain, open.domains ?? [])) continue;
    await ses.cookies.remove(`${cookie.secure ? "https" : "http"}://${cookie.domain.replace(/^\./, "")}${cookie.path ?? "/"}`, cookie.name);
  }
}

async function start(visit: Visit): Promise<void> {
  current = visit;
  try {
    if (host!.updating()) return refuse(visit, "updating", tr("app.handler_is_updating"));
    const window = host!.window();
    if (!window) return refuse(visit, "no_window", tr("app.no_handler_window_is_open"));
    visit.window = window;
    const ses = session.fromPartition(visit.partition);
    prepare(ses, visit.partition);
    await forget(ses, visit.open);
    if (visit.ended) return;
    if (window.isDestroyed()) return refuse(visit, "no_window", tr("app.the_handler_window_was_closed"));
    window.webContents.send("handler:browser-open", { id: visit.id, tool: visit.open.tool, reason: visit.open.reason, url: visit.open.url, partition: visit.partition });
  } catch (error) {
    refuse(visit, "failed", (error as Error).message);
  }
}

function watch(visit: Visit, guest: WebContents): void {
  visit.guest = guest;
  guest.setWindowOpenHandler(({ url }) => {
    if (isGoogleLogin(url)) setImmediate(() => close(visit, "google"));
    else if (isWebUrl(url)) setImmediate(() => void (guest.isDestroyed() ? undefined : guest.loadURL(url).catch(() => undefined)));
    return { action: "deny" };
  });
  guest.on("will-frame-navigate", (event) => {
    if (!mayNavigate(event.url)) event.preventDefault();
  });
  guest.on("will-prevent-unload", (event) => event.preventDefault());
  guest.on("select-client-certificate", (event, _url, _list, choose) => {
    event.preventDefault();
    choose(undefined as never);
  });
  guest.once("destroyed", () => close(visit, "user"));
  send(visit, { type: "opened" });
}

export function hostBrowserIn(window: BrowserWindow): void {
  window.webContents.on("will-attach-webview", (event, preferences, params) => {
    if (!params.partition?.startsWith(PARTITION_PREFIX)) return;
    if (!current || current.ended || current.guest || current.window !== window || current.partition !== params.partition) return event.preventDefault();
    delete preferences.preload;
    Object.assign(preferences, {
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      focusOnNavigation: false,
      navigateOnDragDrop: false,
      disableDialogs: true,
    });
  });
  window.webContents.on("did-attach-webview", (_event, guest) => {
    if (!current || current.ended || current.guest || current.window !== window) return;
    if (guest.session.storagePath === session.fromPartition(current.partition).storagePath) watch(current, guest);
  });
}

async function evaluate(frame: WebFrameMain, code: string): Promise<unknown> {
  return Promise.race([frame.executeJavaScript(code).catch(() => null), new Promise((resolve) => setTimeout(() => resolve(null), PAGE_ANSWER_MS))]);
}

async function look(guest: WebContents, selector: unknown): Promise<{ url: string; visible: boolean }> {
  if (typeof selector !== "string") return { url: guest.getURL(), visible: false };
  const visible = await evaluate(
    guest.mainFrame,
    `(() => { const found = document.querySelector(${JSON.stringify(selector)}); const box = found?.getBoundingClientRect(); return !!box && box.width > 0 && box.height > 0 && getComputedStyle(found).visibility === "visible"; })()`,
  );
  return { url: guest.getURL(), visible: visible === true };
}

async function take(visit: Visit, guest: WebContents): Promise<BrowserLogin> {
  const origins: BrowserLogin["origins"] = [];
  for (const { origin, keys } of visit.open.storage ?? []) {
    const frame = guest.mainFrame.framesInSubtree.find((candidate) => candidate.origin === origin);
    if (!frame) continue;
    const text = await evaluate(frame, `JSON.stringify(Object.entries(localStorage).filter(([name]) => ${keys ? `${JSON.stringify(keys)}.includes(name)` : "true"}))`);
    if (typeof text !== "string") continue;
    const entries = JSON.parse(text) as [string, string][];
    origins.push({ origin, localStorage: entries.map(([name, value]) => ({ name: String(name), value: String(value) })) });
  }
  return { cookies: loginCookies(await guest.session.cookies.get({}), visit.open.domains ?? []), origins };
}

async function answer(visit: Visit, message: Message): Promise<unknown> {
  const { guest } = visit;
  if (!guest || guest.isDestroyed()) throw new Error(tr("app.the_browser_isnt_open_yet"));
  if (message.type === "look") return look(guest, message.selector);
  if (message.type === "take") return take(visit, guest);
  if (message.type === "go") {
    if (typeof message.url !== "string" || !isWebUrl(message.url)) throw new Error(tr("app.only_http_and_https_urls_can"));
    void guest.loadURL(message.url).catch(() => undefined);
    return null;
  }
  throw new Error(tr("app.unknown_request", { type: message.type }));
}

function receive(visit: Visit, message: Message): void {
  if (message.type === "answer") {
    visit.asks.get(message.id as number)?.(message.allow === true);
    visit.asks.delete(message.id as number);
    return;
  }
  void answer(visit, message).then(
    (result) => send(visit, { type: "reply", id: message.id, result }),
    (error: Error) => send(visit, { type: "reply", id: message.id, error: error.message }),
  );
}

function connected(socket: Socket): void {
  let visit: Visit | null = null;
  const reader = new LineReader((line) => {
    try {
      const message = JSON.parse(line) as Message;
      if (visit) return receive(visit, message);
      if (message.type !== "open") throw new Error(tr("app.send_open_first"));
      const open = parseOpen(message);
      visit = { id: ++count, open, partition: `${PARTITION_PREFIX}${open.tool}`, socket, window: null, guest: null, asks: new Map(), bodies: new Map(), ended: false };
      if (current) waiting.push(visit);
      else void start(visit);
    } catch (error) {
      if (!socket.destroyed) socket.end(`${JSON.stringify({ type: "error", code: "invalid", message: (error as Error).message })}\n`);
    }
  });
  socket.on("data", (chunk) => reader.push(chunk));
  socket.on("error", () => undefined);
  socket.on("close", () => {
    if (visit) close(visit, "gone");
  });
}

ipcMain.on("handler:browser-end", (event, id: number, reason: "user" | "chrome") => {
  if (current?.id !== id || current.window?.webContents !== event.sender) return;
  close(current, reason === "chrome" ? "chrome" : "user");
});

export function browserInUse(): string | null {
  return current ? current.open.reason : null;
}

export async function acceptBrowsers(from: BrowserHost): Promise<void> {
  host = from;
  server = await openSocket(browserSocketPath(), connected);
}

export function stopBrowsers(): void {
  if (!server) return;
  server = null;
  rmSync(browserSocketPath(), { force: true });
}
