import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sessionDataDir } from "@handler/shared";

const WRITE_TRIES = 3;

function prefsPath(): string {
  return join(sessionDataDir(), "app-prefs.json");
}

export function readPrefs(): Record<string, string> {
  try {
    const value = JSON.parse(readFileSync(prefsPath(), "utf8")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writePrefs(prefs: Record<string, string>): void {
  const path = prefsPath();
  mkdirSync(dirname(path), { recursive: true });
  putFile(path, JSON.stringify(prefs, null, 2));
}

export function putFile(path: string, text: string, move = renameSync): void {
  const next = `${path}.${process.pid}.tmp`;
  for (let left = WRITE_TRIES; ; left -= 1) {
    writeFileSync(next, text, { mode: 0o600 });
    try {
      return move(next, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (existsSync(path) && readFileSync(path, "utf8") === text) return;
      if (left <= 1) throw error;
    }
  }
}

export function writePref(key: string, value: string): void {
  writePrefs({ ...readPrefs(), [key]: value });
}

export function dropPrefs(keys: string[]): void {
  writePrefs(Object.fromEntries(Object.entries(readPrefs()).filter(([key]) => !keys.includes(key))));
}
