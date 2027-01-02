import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sessionDataDir } from "@handler/shared";

const KEPT = 500;

let known: string[] | null = null;

const pathOf = (): string => join(sessionDataDir(), "aside-talks.json");

function all(): string[] {
  if (known) return known;
  try {
    known = JSON.parse(readFileSync(pathOf(), "utf8")) as string[];
  } catch {
    known = [];
  }
  return known;
}

export function rememberAside(sessionId: string): void {
  known = [...all(), sessionId].slice(-KEPT);
  mkdirSync(dirname(pathOf()), { recursive: true });
  writeFileSync(pathOf(), JSON.stringify(known), { mode: 0o600 });
}

export const isAside = (sessionId: string): boolean => all().includes(sessionId);
