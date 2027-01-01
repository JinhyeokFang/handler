import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { readEnv } from "./env.js";
import { activeSessionName } from "./paths.js";

export const SERVICE_UNIT = "handler.service";
export const MANAGER_WAIT_MS = 5_000;

export const serviceUnitPath = (): string => join(homedir(), ".config", "systemd", "user", SERVICE_UNIT);

export async function hasUserSystemd(waitMs = 0): Promise<boolean> {
  if (process.platform !== "linux" || !existsSync("/run/systemd/system")) return false;
  process.env.XDG_RUNTIME_DIR ??= `/run/user/${process.getuid!()}`;
  const deadline = Date.now() + waitMs;
  do {
    if (spawnSync("systemctl", ["--user", "show-environment"], { stdio: "ignore" }).status === 0) return true;
    await sleep(250);
  } while (Date.now() < deadline);
  return false;
}

export function serviceEnvironment(name: string, value: string): string {
  return `Environment="${name}=${value.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%")}"`;
}

export function belongsToService(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, unit: string): boolean {
  if (platform !== "linux" || readEnv("SERVICE", env) || !existsSync(unit)) return false;
  const folder = readEnv("CONFIG_DIR", env);
  const lines = readFileSync(unit, "utf8").split("\n");
  return folder ? lines.includes(serviceEnvironment("HANDLER_CONFIG_DIR", folder)) : !lines.some((line) => line.startsWith('Environment="HANDLER_CONFIG_DIR='));
}

export async function startService(): Promise<boolean> {
  if (activeSessionName() !== null || !belongsToService(process.env, process.platform, serviceUnitPath()) || !(await hasUserSystemd())) return false;
  const started = spawnSync("systemctl", ["--user", "start", SERVICE_UNIT], { encoding: "utf8" });
  if (started.status !== 0) throw new Error(`systemctl --user start ${SERVICE_UNIT}: ${started.error?.message ?? started.stderr.trim()}`);
  return true;
}
