import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sessionDataDir, setEnv } from "@handler/shared";
import type { TypedCommand } from "@handler/shared/plugin-daemon";

function runsDir(): string {
  return join(sessionDataDir(), "runs");
}

export function runFileEnv(paneId: string): Record<string, string> {
  const env: Record<string, string> = {};
  mkdirSync(runsDir(), { recursive: true, mode: 0o700 });
  setEnv(env, "RUN_FILE", join(runsDir(), paneId));
  return env;
}

export function parseTyped(text: string): TypedCommand | null {
  const [cwd, command, code] = text.split("\0");
  if (!cwd || !command?.trim()) return null;
  return { cwd, command: command.trim(), code: code ? Number(code) : null };
}

export function readTyped(paneId: string): TypedCommand | null {
  try {
    return parseTyped(readFileSync(join(runsDir(), paneId), "utf8"));
  } catch {
    return null;
  }
}
