import { homedir } from "node:os";
import { resolve } from "node:path";

export function homePath(path: string): string {
  const trimmed = path.trim();
  if (trimmed === "~") return homedir();
  return resolve(homedir(), trimmed.startsWith("~/") ? trimmed.slice(2) : trimmed);
}
