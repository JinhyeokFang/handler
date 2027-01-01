import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { claudeSdkReady, listSessions } from "../claude-sdk.js";
import type { AgentUiFolder } from "@handler/shared";
import { gitSpace } from "../../methods/worktrees.js";

const SESSION_SCAN = 400;

export function userPath(path: string): string {
  const trimmed = path.trim();
  const expanded = trimmed === "~" ? homedir() : trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(2)) : trimmed;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(homedir(), expanded);
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

async function describe(path: string, lastUsed: number | null): Promise<AgentUiFolder> {
  const space = await gitSpace(path);
  return { path, name: basename(path) || path, last_used: lastUsed, repo: space?.repo_name ?? null, worktree: space?.is_linked_worktree ?? false };
}

export function orderFolders(sessions: { cwd?: string; lastModified: number }[], openFolders: string[], first: string | null): { path: string; lastUsed: number | null }[] {
  const used = new Map<string, number | null>();
  for (const session of sessions) if (session.cwd) used.set(session.cwd, Math.max(used.get(session.cwd) ?? 0, session.lastModified));
  for (const path of openFolders) if (!used.has(path)) used.set(path, null);
  if (first !== null && !used.has(first)) used.set(first, null);
  return [...used]
    .map(([path, lastUsed]) => ({ path, lastUsed }))
    .sort((a, b) => Number(b.path === first) - Number(a.path === first) || (b.lastUsed ?? 0) - (a.lastUsed ?? 0));
}

export async function recentFolders(openFolders: string[], cwd: string | null, limit: number): Promise<AgentUiFolder[]> {
  const sessions = claudeSdkReady() ? await listSessions({ limit: SESSION_SCAN }) : [];
  const folders = orderFolders(sessions, openFolders, cwd).filter(({ path }) => isDirectory(path));
  return await Promise.all(folders.slice(0, limit).map(({ path, lastUsed }) => describe(path, lastUsed)));
}
