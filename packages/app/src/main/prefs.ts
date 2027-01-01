import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sessionDataDir } from "@handler/shared";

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
  const next = `${path}.${process.pid}.tmp`;
  writeFileSync(next, JSON.stringify(prefs, null, 2), { mode: 0o600 });
  renameSync(next, path);
}

export function writePref(key: string, value: string): void {
  writePrefs({ ...readPrefs(), [key]: value });
}

export function dropPrefs(keys: string[]): void {
  writePrefs(Object.fromEntries(Object.entries(readPrefs()).filter(([key]) => !keys.includes(key))));
}
