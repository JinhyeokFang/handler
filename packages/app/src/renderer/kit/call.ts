import { nameOf } from "@handler/shared/talk/home";
import { formatDate, formatTime, hourCycle, tr } from "@handler/shared/i18n";
import type { EventEnvelope, PaneInfo, SessionSnapshot } from "@handler/shared";
import type { HostApi, InvocationContext } from "@handler/shared/plugin-api";

export async function ext<T>(host: HostApi, method: string, params: Record<string, unknown> = {}): Promise<T> {
  return (await host.bridge.request(method, params)) as unknown as T;
}

export function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : error && typeof error === "object" && "message" in error ? String((error as { message: unknown }).message) : String(error);
  return raw.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, "");
}

export function basename(path: string): string {
  const name = nameOf(path);
  return name === "/" ? "" : name;
}

export function paneOf(snapshot: SessionSnapshot | null, paneId: string | null | undefined): PaneInfo | null {
  if (!snapshot || !paneId) return null;
  return snapshot.panes.find((pane) => pane.pane_id === paneId) ?? null;
}

export function paneCwd(snapshot: SessionSnapshot | null, paneId: string | null | undefined): string | null {
  const pane = paneOf(snapshot, paneId);
  return pane?.foreground_cwd ?? pane?.cwd ?? null;
}

export async function openPopup(host: HostApi, pluginId: string, entrypointId: string, width: number | string, height: number | string, params: unknown): Promise<void> {
  await host.bridge.request("popup.open", { width, height, plugin: { plugin_id: pluginId, entrypoint_id: entrypointId, params } });
}

export async function openPane(host: HostApi, pluginId: string, entrypoint: string, placement: "overlay" | "split" | "tab" | "zoomed", context: InvocationContext, params: unknown, extra: Record<string, unknown> = {}): Promise<string | null> {
  const request: Record<string, unknown> = { plugin_id: pluginId, entrypoint, placement, focus: true, params, ...extra };
  if (placement === "split" || placement === "zoomed") request.target_pane_id = context.focused_pane_id;
  if (placement === "tab") request.workspace_id = context.workspace_id;
  const result = await host.bridge.request("plugin.pane.open", request);
  const opened = (result as { plugin_pane?: { pane?: { pane_id?: string } } }).plugin_pane;
  return opened?.pane?.pane_id ?? null;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export { shortenHome } from "../home.js";

export function keyName(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("ctrl");
  if (event.altKey) parts.push("alt");
  if (event.metaKey) parts.push("cmd");
  let key = event.key;
  const named: Record<string, string> = { Escape: "esc", Enter: "enter", Backspace: "backspace", Delete: "delete", Tab: "tab", ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", PageUp: "pgup", PageDown: "pgdn", Home: "home", End: "end", " ": "space" };
  if (named[key]) {
    if (event.shiftKey) parts.push("shift");
    key = named[key]!;
  } else if (key.length === 1 && (event.ctrlKey || event.altKey || event.metaKey)) {
    if (event.shiftKey && /[a-z]/i.test(key)) parts.push("shift");
    key = key.toLowerCase();
  }
  parts.push(key);
  return parts.join("+");
}

export interface CallResult {
  exit_code: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

export async function callData(host: HostApi, pluginId: string, entrypoint: string, args: string[], paneId?: string | null): Promise<CallResult> {
  const result = (await host.bridge.request("plugin.pane.call", { plugin_id: pluginId, entrypoint, args, wait: true, ...(paneId ? { pane_id: paneId } : {}) })) as unknown as CallResult;
  return { exit_code: result.exit_code ?? null, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error ?? null };
}

export interface CallOptions {
  input?: string;
  paneId?: string | null;
  onStdout?: (chunk: string) => void;
}

let counter = 0;

export function pluginCall(host: HostApi, pluginId: string, entrypoint: string, args: string[], options: CallOptions = {}): Promise<CallResult> {
  const callId = `call-${Date.now().toString(36)}-${++counter}`;
  return new Promise((resolve, reject) => {
    const off = host.bridge.onEvent((event: EventEnvelope) => {
      const data = event.data as Record<string, unknown>;
      if (data.call_id !== callId) return;
      if (event.event === "plugin_pane_call_output" && data.stream === "stdout") options.onStdout?.(String(data.data ?? ""));
      if (event.event === "plugin_pane_call_finished") {
        off();
        resolve({ exit_code: (data.exit_code as number | null) ?? null, stdout: String(data.stdout ?? ""), stderr: String(data.stderr ?? ""), error: (data.error as string | null) ?? null });
      }
    });
    host.bridge
      .request("plugin.pane.call", {
        plugin_id: pluginId,
        entrypoint,
        args,
        call_id: callId,
        input: options.input ?? null,
        pane_id: options.paneId ?? null,
        stream: options.onStdout !== undefined,
      })
      .catch((err: unknown) => {
        off();
        reject(err);
      });
  });
}

export async function pluginJson<T>(host: HostApi, pluginId: string, entrypoint: string, args: string[], options: CallOptions = {}): Promise<T> {
  const result = await pluginCall(host, pluginId, entrypoint, args, options);
  if (result.error) throw new Error(result.error);
  try {
    return JSON.parse(result.stdout) as T;
  } catch {
    throw new Error(result.stderr.trim() || `exit ${result.exit_code}`);
  }
}

export function lineReader(onLine: (line: string) => void): (chunk: string) => void {
  let buffer = "";
  return (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.trim()) onLine(line);
      index = buffer.indexOf("\n");
    }
  };
}

export function usageBar(used: number, warn = 50, hot = 80): HTMLElement {
  const bar = el("div", "hx-bar");
  const track = el("div", "hx-bar-track");
  const fill = el("div", `hx-bar-fill${used >= hot ? " hx-hot" : used >= warn ? " hx-warn" : ""}`);
  fill.style.width = `${Math.max(0, Math.min(100, used))}%`;
  const tick = el("div", "hx-bar-tick");
  tick.style.left = `${hot}%`;
  track.append(fill, tick);
  bar.append(track, el("span", undefined, `${String(Math.round(used)).padStart(3)}%`));
  return bar;
}

export function relTime(epochSeconds: number): string {
  let delta = Math.max(0, Math.floor(epochSeconds - Date.now() / 1000));
  if (delta >= 86400) return tr("common.d_h", { days: Math.floor(delta / 86400), hours: Math.floor((delta % 86400) / 3600) });
  if (delta >= 3600) return tr("common.h_m", { hours: Math.floor(delta / 3600), minutes: Math.floor((delta % 3600) / 60) });
  delta = Math.floor(delta / 60);
  return tr("common.m", { minutes: delta });
}

export function agoText(seconds: number): string {
  if (seconds < 60) return tr("common.just_now");
  if (seconds < 3600) return tr("common.m_ago", { minutes: Math.floor(seconds / 60) });
  if (seconds < 86400) return tr("common.h_ago", { hours: Math.floor(seconds / 3600) });
  return tr("common.d_ago", { days: Math.floor(seconds / 86400) });
}

export function absTime(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  const time = formatTime(date);
  return date.toDateString() === new Date().toDateString() ? time : `${formatDate(date, { weekday: "long" })} ${time}`;
}

export function emptyText(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  const time = date.toDateString() === new Date().toDateString() ? formatTime(date) : formatDate(date, { weekday: "long", hour: "numeric", hourCycle: hourCycle() });
  return tr("common.at_this_rate_youll_reach_the", { time });
}

export async function freshCwd(host: HostApi, context: InvocationContext): Promise<string | null> {
  if (context.focused_pane_id) {
    try {
      const result = (await host.bridge.request("pane.get", { pane_id: context.focused_pane_id })) as unknown as { pane?: PaneInfo };
      const cwd = result.pane?.foreground_cwd ?? result.pane?.cwd ?? null;
      if (cwd) return cwd;
    } catch {
      return paneCwd(host.snapshot(), context.focused_pane_id) ?? context.focused_pane_cwd ?? context.workspace_cwd ?? null;
    }
  }
  return paneCwd(host.snapshot(), context.focused_pane_id) ?? context.focused_pane_cwd ?? context.workspace_cwd ?? null;
}
