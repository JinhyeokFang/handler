import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { readEnv } from "./env.js";
import { os } from "./os/index.js";

export const DEFAULT_SESSION_NAME = "default";

export function configDir(): string {
  return readEnv("CONFIG_DIR") || join(homedir(), ".config", "handler");
}

export function stateHome(): string {
  return join(homedir(), ".local", "state", "handler");
}

export function worktreeHome(): string {
  return join(homedir(), ".handler", "worktrees");
}

export function activeSessionName(): string | null {
  const name = readEnv("SESSION");
  return name && name !== DEFAULT_SESSION_NAME ? name : null;
}

export function sessionDataDir(name: string | null = activeSessionName()): string {
  return name ? join(configDir(), "sessions", name) : configDir();
}

export function apiSocketPathFor(name: string | null): string {
  return join(sessionDataDir(name), "handler.sock");
}

export function apiSocketPath(): string {
  const override = readEnv("SOCKET_PATH");
  const isolatedDir = readEnv("CONFIG_DIR");
  if (override && (!isolatedDir || isWithin(override, isolatedDir))) return os.name === "windows" ? resolve(override) : override;
  return apiSocketPathFor(activeSessionName());
}

export function socketToReach(path: string): string {
  return os.socketInUse(path);
}

function isWithin(path: string, dir: string): boolean {
  const child = resolve(path);
  const parent = resolve(dir);
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

export function clientSocketPath(): string {
  const api = apiSocketPath();
  return api.endsWith(".sock") ? `${api.slice(0, -".sock".length)}-client.sock` : `${api}-client`;
}

export function sessionPath(): string {
  return join(sessionDataDir(), "session.json");
}

export function daemonLogPath(): string {
  return join(sessionDataDir(), "daemon.log");
}

export function daemonPidPath(): string {
  return join(sessionDataDir(), "daemon.pid");
}

export function holderSocketPath(): string {
  const api = apiSocketPath();
  return api.endsWith(".sock") ? `${api.slice(0, -".sock".length)}-holder.sock` : `${api}-holder`;
}

export function appSocketPath(): string {
  const api = apiSocketPath();
  return api.endsWith(".sock") ? `${api.slice(0, -".sock".length)}-app.sock` : `${api}-app`;
}

export function browserSocketPath(): string {
  const api = apiSocketPath();
  return api.endsWith(".sock") ? `${api.slice(0, -".sock".length)}-browser.sock` : `${api}-browser`;
}

export function holderPidPath(): string {
  return join(sessionDataDir(), "holder.pid");
}

export function errorLogPath(): string {
  return join(sessionDataDir(), "errors.jsonl");
}

export function notificationLogPath(): string {
  return join(sessionDataDir(), "notifications.jsonl");
}

export function stayAwakePath(): string {
  return join(sessionDataDir(), "stay-awake.json");
}

export function madePath(): string {
  return join(sessionDataDir(), "made.json");
}

export function pullsPath(): string {
  return join(sessionDataDir(), "pulls.json");
}

export function schedulesDir(): string {
  return join(sessionDataDir(), "schedules");
}
