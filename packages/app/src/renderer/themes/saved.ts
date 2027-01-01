import type { ThemeLook } from "@handler/shared/theme-file";

const KEY = "handler.themeLook";

export interface SavedLook {
  ids: string[];
  look: ThemeLook;
  words: Record<string, string>;
}

export const SAFE_MODE = new URLSearchParams(location.search).get("safe") === "1";

let kept: SavedLook | null | undefined;

export function savedLook(): SavedLook | null {
  if (SAFE_MODE) return null;
  if (kept !== undefined) return kept;
  try {
    kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as SavedLook | null;
  } catch {
    kept = null;
  }
  return kept;
}

export function savedWords(): Record<string, string> {
  return savedLook()?.words ?? {};
}

export function keepLook(saved: SavedLook | null): void {
  kept = saved;
  if (saved) localStorage.setItem(KEY, JSON.stringify(saved));
  else localStorage.removeItem(KEY);
}
