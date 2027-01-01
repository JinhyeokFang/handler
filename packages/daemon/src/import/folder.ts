import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { os } from "@handler/shared";
import { loadHistory, parseSnapshot, type SessionHistorySnapshot, type SessionSnapshot } from "../persist.js";

export interface HerdrFolder {
  dir: string;
  configFile: string;
  stateDir: string | null;
}

export interface HerdrSession {
  name: string | null;
  running: boolean;
  snapshot: SessionSnapshot;
  history: SessionHistorySnapshot | null;
}

export function herdrFolder(from: string | null): HerdrFolder {
  if (from !== null) {
    const dir = resolve(from.replace(/^~(?=[\\/]|$)/, homedir()));
    return { dir, configFile: join(dir, "config.toml"), stateDir: null };
  }
  const windows = os.name === "windows";
  const dir = join(process.env.XDG_CONFIG_HOME || (windows ? process.env.APPDATA || join(homedir(), "AppData", "Roaming") : join(homedir(), ".config")), "herdr");
  return {
    dir,
    configFile: process.env.HERDR_CONFIG_PATH || join(dir, "config.toml"),
    stateDir: join(process.env.XDG_STATE_HOME || (windows ? process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local") : join(homedir(), ".local", "state")), "herdr"),
  };
}

export function realFolder(path: string): string {
  return existsSync(path) ? realpathSync(path) : path;
}

export async function readSessions(folder: HerdrFolder): Promise<{ sessions: HerdrSession[]; problems: string[] }> {
  const named = join(folder.dir, "sessions");
  const names = existsSync(named) ? readdirSync(named, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort() : [];
  const sessions: HerdrSession[] = [];
  const problems: string[] = [];
  for (const name of [null, ...names]) {
    const dir = name === null ? folder.dir : join(named, name);
    const path = join(dir, "session.json");
    if (!existsSync(path)) continue;
    try {
      sessions.push({ name, running: existsSync(join(dir, "herdr.sock")), snapshot: parseSnapshot(readFileSync(path, "utf8")), history: await loadHistory(join(dir, "session-history.json")) });
    } catch (error) {
      problems.push(`${path}: ${(error as Error).message}`);
    }
  }
  return { sessions, problems };
}
