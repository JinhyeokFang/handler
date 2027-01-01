import { decodePublicNumber, paneId as makePaneId } from "@handler/shared";
import type { Daemon, Params } from "../daemon.js";
import { ApiFailure, type PaneState, type TabState, type WorkspaceState } from "../state.js";

export function clientGone(): ApiFailure {
  return new ApiFailure("client_gone", "the waiting client disconnected");
}

function missing(key: string): ApiFailure {
  return new ApiFailure("invalid_request", `invalid request: missing field \`${key}\``);
}

function invalidType(key: string, expected: string): ApiFailure {
  return new ApiFailure("invalid_request", `invalid request: invalid type for \`${key}\`, expected ${expected}`);
}

export function reqStr(params: Params, key: string): string {
  const value = params[key];
  if (value === undefined || value === null) throw missing(key);
  if (typeof value !== "string") throw invalidType(key, "a string");
  return value;
}

export function optStr(params: Params, key: string): string | null {
  const value = params[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalidType(key, "a string");
  return value;
}

export function optBool(params: Params, key: string, fallback = false): boolean {
  const value = params[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") throw invalidType(key, "a boolean");
  return value;
}

export function reqNum(params: Params, key: string): number {
  const value = params[key];
  if (value === undefined || value === null) throw missing(key);
  if (typeof value !== "number") throw invalidType(key, "a number");
  return value;
}

export function optNum(params: Params, key: string): number | null {
  const value = params[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "number") throw invalidType(key, "a number");
  return value;
}

export function reqEnum<T extends string>(params: Params, key: string, values: readonly T[]): T {
  const value = params[key];
  if (value === undefined || value === null) throw missing(key);
  if (typeof value !== "string" || !values.includes(value as T)) {
    throw new ApiFailure("invalid_request", `invalid request: unknown variant \`${String(value)}\`, expected one of ${values.map((v) => `\`${v}\``).join(", ")}`);
  }
  return value as T;
}

export function optEnum<T extends string>(params: Params, key: string, values: readonly T[], fallback: T): T {
  const value = params[key];
  if (value === undefined || value === null) return fallback;
  return reqEnum(params, key, values);
}

export function strArray(params: Params, key: string, required = false): string[] {
  const value = params[key];
  if (value === undefined || value === null) {
    if (required) throw missing(key);
    return [];
  }
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) throw invalidType(key, "a sequence of strings");
  return value as string[];
}

export function launchEnv(params: Params, key = "env"): Record<string, string> {
  const value = params[key];
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw invalidType(key, "a map");
  const env: Record<string, string> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw !== "string") throw invalidType(key, "a map of strings");
    if (name.length === 0) throw new ApiFailure("invalid_env", "env key must not be empty");
    if (name.includes("=")) throw new ApiFailure("invalid_env", `env key ${name} must not contain '='`);
    if (name.includes("\0")) throw new ApiFailure("invalid_env", "env key must not contain NUL bytes");
    if (raw.includes("\0")) throw new ApiFailure("invalid_env", `env value for ${name} must not contain NUL bytes`);
    env[name] = raw;
  }
  return env;
}

export function findWorkspace(daemon: Daemon, id: string): WorkspaceState | null {
  const workspaces = daemon.state.workspaces;
  const exact = workspaces.find((w) => w.id === id);
  if (exact) return exact;
  const legacy = id.startsWith("w_") ? Number(id.slice(2)) : /^\d+$/.test(id) ? Number(id) : NaN;
  if (Number.isInteger(legacy) && legacy >= 1 && legacy <= workspaces.length) return workspaces[legacy - 1]!;
  return null;
}

export function findTab(daemon: Daemon, id: string): TabState | null {
  if (id.startsWith("t_")) {
    const rest = id.slice(2);
    const cut = rest.lastIndexOf("_");
    if (cut < 0) return null;
    const workspace = findWorkspace(daemon, rest.slice(0, cut));
    const index = Number(rest.slice(cut + 1));
    return workspace && Number.isInteger(index) && index >= 1 ? (workspace.tabs[index - 1] ?? null) : null;
  }
  const cut = id.lastIndexOf(":");
  if (cut < 0) return null;
  const workspace = findWorkspace(daemon, id.slice(0, cut));
  if (!workspace) return null;
  const raw = id.slice(cut + 1);
  if (raw.startsWith("t")) {
    const number = decodePublicNumber(raw.slice(1));
    return number === undefined ? null : (workspace.tabs.find((t) => t.number === number) ?? null);
  }
  const index = Number(raw);
  return Number.isInteger(index) && index >= 1 ? (workspace.tabs[index - 1] ?? null) : null;
}

export function findPane(daemon: Daemon, id: string): PaneState | null {
  const direct = daemon.state.panes.get(id);
  if (direct) return direct;
  const alias = daemon.paneAliases.get(id);
  if (alias) return daemon.state.panes.get(alias) ?? null;
  const colon = id.lastIndexOf(":p");
  if (colon >= 0) {
    const workspace = findWorkspace(daemon, id.slice(0, colon));
    const number = decodePublicNumber(id.slice(colon + 2));
    if (!workspace || number === undefined) return null;
    return daemon.state.panes.get(makePaneId(workspace.id, number)) ?? null;
  }
  const dash = id.lastIndexOf("-");
  if (dash >= 0) {
    const workspace = findWorkspace(daemon, id.slice(0, dash));
    const number = Number(id.slice(dash + 1));
    if (!workspace || !Number.isInteger(number) || number < 1) return null;
    return daemon.state.panes.get(makePaneId(workspace.id, number)) ?? null;
  }
  return null;
}

export function workspaceNotFound(id: string): ApiFailure {
  return new ApiFailure("workspace_not_found", `workspace ${id} not found`);
}

export function tabNotFound(id: string): ApiFailure {
  return new ApiFailure("tab_not_found", `tab ${id} not found`);
}

export function paneNotFound(id: string): ApiFailure {
  return new ApiFailure("pane_not_found", `pane ${id} not found`);
}

export function requireWorkspace(daemon: Daemon, id: string): WorkspaceState {
  const found = findWorkspace(daemon, id);
  if (!found) throw workspaceNotFound(id);
  return found;
}

export function requireTab(daemon: Daemon, id: string): TabState {
  const found = findTab(daemon, id);
  if (!found) throw tabNotFound(id);
  return found;
}

export function requirePane(daemon: Daemon, id: string): PaneState {
  const found = findPane(daemon, id);
  if (!found) throw paneNotFound(id);
  return found;
}

export function optionalPane(daemon: Daemon, id: string | null): PaneState {
  if (id !== null) {
    const found = findPane(daemon, id);
    if (!found) throw new ApiFailure("pane_not_found", "pane not found");
    return found;
  }
  const workspace = daemon.state.focusedWorkspace();
  const focused = workspace ? daemon.state.panes.get(daemon.focusedPaneIn(workspace)) : undefined;
  if (!focused) throw new ApiFailure("pane_not_found", "pane not found");
  return focused;
}
