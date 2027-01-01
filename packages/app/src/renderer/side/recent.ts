import { prefs } from "../prefs.js";

const KEY = "handler.recentFiles";
const KEEP = 40;

export function recentFiles(): string[] {
  try {
    const saved = JSON.parse(prefs.getItem(KEY) || "[]") as unknown;
    return Array.isArray(saved) ? saved.filter((path): path is string => typeof path === "string") : [];
  } catch {
    return [];
  }
}

function save(paths: string[]): void {
  prefs.setItem(KEY, JSON.stringify(paths.slice(0, KEEP)));
}

export function rememberFile(path: string): void {
  const before = recentFiles();
  if (before[0] !== path) save([path, ...before.filter((other) => other !== path)]);
}

export function moveRecent(from: string, to: string | null): void {
  save(
    recentFiles().flatMap((path) => {
      if (path !== from && !path.startsWith(`${from}/`)) return [path];
      return to === null ? [] : [to + path.slice(from.length)];
    }),
  );
}
