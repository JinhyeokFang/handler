import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { os } from "@handler/shared";

const KEPT_BEFORE = 1;
const CURRENT = "current";
const VERSIONS = "versions";

export const appFile = os.name === "windows" ? "Handler.exe" : "handler-app";

export function installBase(env: NodeJS.ProcessEnv = process.env): string {
  if (os.name === "windows") return join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Programs", "Handler");
  return join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "handler-app");
}

export function currentOf(folder: string): string | null {
  const versions = dirname(folder);
  const base = basename(folder) === CURRENT ? versions : dirname(versions);
  const current = join(base, CURRENT);
  const ours = basename(folder) === CURRENT || basename(versions) === VERSIONS;
  return ours && lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink() ? current : null;
}

export function versionsOf(current: string): string {
  return join(dirname(current), VERSIONS);
}

export function buildName(folder: string): string {
  const { version, build } = JSON.parse(readFileSync(join(folder, "resources", "app", "build.json"), "utf8")) as { version: string; build: string };
  return `${version}-${build}`;
}

export function pointTo(current: string, folder: string): void {
  const next = `${current}.new`;
  const there = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  if (there(next)) unlinkSync(next);
  symlinkSync(folder, next, os.name === "windows" ? "junction" : "dir");
  if (os.name === "windows" && there(current)) unlinkSync(current);
  renameSync(next, current);
}

function running(): string[] {
  if (os.name === "windows") return [];
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .flatMap((pid) => {
      try {
        return [readlinkSync(`/proc/${pid}/exe`)];
      } catch {
        return [];
      }
    });
}

export function dropOldVersions(current: string): void {
  const versions = versionsOf(current);
  const shown = basename(resolve(dirname(current), readlinkSync(current)));
  const used = running();
  const old = readdirSync(versions)
    .filter((name) => name !== shown)
    .map((name) => ({ path: join(versions, name), at: lstatSync(join(versions, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  for (const { path } of old.slice(KEPT_BEFORE)) {
    if (used.some((file) => file.startsWith(`${path}/`))) continue;
    const gone = `${path}.gone`;
    try {
      if (path !== gone) renameSync(path, gone);
      rmSync(gone, { recursive: true, force: true });
    } catch {
      if (existsSync(gone) && !existsSync(path)) renameSync(gone, path);
    }
  }
}
