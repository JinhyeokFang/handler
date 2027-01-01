import { tr } from "@handler/shared/i18n";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { os, readEnv, shimTarget } from "@handler/shared";

const SHIM_MARKER = "agent ui-open";

export const claudeMissing = (): string => tr("agent.claude_missing");
export const loginNeeded = (): string => tr("agent.login_needed");

function isShim(path: string): boolean {
  try {
    if (statSync(path).size > 64 * 1024) return false;
    return readFileSync(path, "utf8").includes(SHIM_MARKER);
  } catch {
    return false;
  }
}

function usable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return !isShim(path);
  } catch {
    return false;
  }
}

export function asksLogin(text: string): boolean {
  return /run \/login\b/i.test(text);
}

export function findClaudeExecutable(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = readEnv("CLAUDE_EXECUTABLE", env);
  if (explicit) return usable(explicit) ? explicit : null;
  const skip = new Set([readEnv("SHELL_BIN", env)].filter((p): p is string => !!p));
  if (os.name === "windows") {
    const dirs = (env.PATH ?? "").split(delimiter).filter((dir) => dir !== "" && !skip.has(dir));
    const found = os.findProgram("claude", { ...env, PATH: [...dirs, join(homedir(), ".local", "bin")].join(delimiter) });
    return found && (shimTarget(found) ?? found);
  }
  const candidates = [
    ...(env.PATH ?? "").split(":").filter((dir) => dir.length > 0 && !skip.has(dir)).map((dir) => join(dir, "claude")),
    join(homedir(), ".local", "bin", "claude"),
    join(homedir(), ".claude", "local", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
  ];
  return candidates.find(usable) ?? null;
}
