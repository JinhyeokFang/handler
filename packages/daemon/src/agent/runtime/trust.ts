import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

type ClaudeJson = { projects?: Record<string, Record<string, unknown>> } & Record<string, unknown>;

const claudeJsonIn = (folder: string): string => join(folder, ".claude.json");

function readClaudeJson(folder: string): ClaudeJson {
  const path = claudeJsonIn(folder);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as ClaudeJson) : {};
}

function trusted(data: ClaudeJson, cwd: string): boolean {
  let dir = cwd;
  for (;;) {
    if (data.projects?.[dir]?.hasTrustDialogAccepted === true) return true;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

export function folderTrusted(cwd: string): boolean {
  try {
    return trusted(readClaudeJson(homedir()), cwd);
  } catch {
    return false;
  }
}

export function acceptFolderTrust(cwd: string, folder = homedir()): void {
  const data = readClaudeJson(folder);
  if (trusted(data, cwd)) return;
  const projects = (data.projects ??= {});
  projects[cwd] = { ...(projects[cwd] ?? {}), hasTrustDialogAccepted: true };
  const path = claudeJsonIn(folder);
  const temp = `${path}.handler-${process.pid}`;
  writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}
