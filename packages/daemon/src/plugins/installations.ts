import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { promisify } from "node:util";
import { processTable } from "../os.js";
import { ps as tablePs } from "../linux/ps.js";
import { ApiFailure } from "../state.js";
import { installationsDir, managedPathComponent, managedPluginsDir } from "./paths.js";
import { readRegistry } from "./registry.js";
import type { InstalledPluginInfo, PluginSourceInfo } from "./types.js";

const MARKER = ".in-use";
const HOLDER = /^\.in-use-(\d+)$/;
const PROCESS_LIST_MAX_BYTES = 256 * 1024 * 1024;
const run = promisify(execFile);

export function createInstallation(pluginId: string): string {
  const parent = join(installationsDir(), managedPathComponent(pluginId));
  mkdirSync(parent, { recursive: true });
  for (let generation = 0; ; generation += 1) {
    const path = join(parent, `${process.pid}-${generation}`);
    if (existsSync(path)) continue;
    mkdirSync(path);
    hold(path, process.pid);
    writeFileSync(join(path, MARKER), "");
    return path;
  }
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder + sep);
}

function hold(installation: string, pid: number): void {
  writeFileSync(join(installation, `${MARKER}-${pid}`), "");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function held(installation: string): boolean {
  const pids = readdirSync(installation).flatMap((name) => HOLDER.exec(name)?.[1] ?? []).map(Number);
  const ended = pids.filter((pid) => !alive(pid) && !alive(-pid));
  for (const pid of ended) rmSync(join(installation, `${MARKER}-${pid}`), { force: true });
  return ended.length < pids.length;
}

export function holdInstallation(pluginRoot: string, pid: number): void {
  const root = real(installationsDir());
  const folder = real(pluginRoot);
  if (!within(folder, root)) return;
  const [plugin, generation, checkout] = folder.slice(root.length + 1).split(sep);
  if (!plugin || !generation || checkout !== "checkout") return;
  const installation = join(root, plugin, generation);
  if (existsSync(join(installation, MARKER))) hold(installation, pid);
}

function trackedInstallations(): string[] {
  const root = installationsDir();
  if (!existsSync(root)) return [];
  const folders = (path: string) => readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(path, entry.name));
  return folders(root).flatMap(folders).filter((path) => existsSync(join(path, MARKER)) && existsSync(join(path, "checkout")));
}

async function workingFolders(): Promise<string[]> {
  if (processTable) return [...processTable.cwds(processTable.pids()).values()];
  const { stdout } = await run("/usr/sbin/lsof", ["-n", "-P", "-w", "-d", "cwd", "-Fn"], { maxBuffer: PROCESS_LIST_MAX_BYTES }).catch((err: Error & { stdout?: string }) => {
    if (err.stdout) return { stdout: err.stdout };
    throw err;
  });
  return stdout.split("\n").flatMap((line) => (line.startsWith("n/") ? [line.slice(1)] : []));
}

export async function cleanInstallations(usedFolders: string[] = []): Promise<string[]> {
  if (trackedInstallations().length === 0) return [];
  const asked = ["-A", "-E", "-ww", "-o", "command="];
  const stdout = processTable ? tablePs(asked, processTable) : (await run("ps", asked, { maxBuffer: PROCESS_LIST_MAX_BYTES })).stdout;
  const registered = readRegistry().map((plugin) => real(plugin.plugin_root));
  const used = [...registered, ...usedFolders.map(real), ...(await workingFolders())];
  const removed: string[] = [];
  for (const installation of trackedInstallations()) {
    if (held(installation)) continue;
    const folder = real(installation);
    if (used.some((path) => within(path, folder)) || stdout.includes(folder) || stdout.includes(installation)) continue;
    rmSync(installation, { recursive: true, force: true });
    removed.push(installation);
  }
  return removed;
}

export function checkedSource(plugin: InstalledPluginInfo, source: PluginSourceInfo): PluginSourceInfo {
  if (source.kind !== "github") return source;
  const refuse = (message: string) => new ApiFailure("invalid_plugin_source", message);
  if (!source.managed_path) throw refuse("GitHub plugin source requires managed_path");
  let managed: string;
  let root: string;
  try {
    managed = realpathSync(source.managed_path);
    root = realpathSync(plugin.plugin_root);
  } catch (err) {
    throw refuse((err as Error).message);
  }
  const names = [plugin.plugin_id, managedPathComponent(plugin.plugin_id)];
  const generation = managed.slice(real(installationsDir()).length + 1).split(sep);
  const current = within(managed, real(installationsDir())) && generation.length === 3 && names.includes(generation[0]!) && generation[2] === "checkout";
  const legacy = managed === real(join(managedPluginsDir(), "github", managedPathComponent(plugin.plugin_id)));
  if (!current && !legacy) throw refuse("GitHub plugin managed_path does not match the plugin id");
  if (!within(root, managed)) throw refuse("plugin manifest is not inside the managed checkout");
  return source;
}
