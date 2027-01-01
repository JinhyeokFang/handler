import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { bundledPluginsDir } from "@handler/shared";
import { adoptAliases, keepReplaced } from "./aliases.js";
import { isHerdrPlugin, loadPluginManifest, MANIFEST_FILES } from "./manifest.js";
import { ensurePluginUserDirs, managedPluginsDir, pluginPathComponent, registryPath } from "./paths.js";
import { readRegistry, updateRegistry } from "./registry.js";
import type { InstalledPluginInfo } from "./types.js";

type BundledRecord = Record<string, string>;

const SKIPPED = new Set(["__pycache__", ".DS_Store"]);

function hasManifest(folder: string): boolean {
  return MANIFEST_FILES.some((name) => existsSync(join(folder, name)));
}

function recordPath(): string {
  return join(managedPluginsDir(), ".bundled.json");
}

function readRecord(): BundledRecord {
  try {
    const value = JSON.parse(readFileSync(recordPath(), "utf8")) as unknown;
    return value && typeof value === "object" ? (value as BundledRecord) : {};
  } catch {
    return {};
  }
}

function writeRecord(record: BundledRecord): void {
  const temp = `${recordPath()}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, recordPath());
}

function files(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => !SKIPPED.has(entry.name))
    .flatMap((entry) => (entry.isDirectory() ? files(join(folder, entry.name)) : [join(folder, entry.name)]))
    .sort();
}

export function folderHash(folder: string): string {
  const hash = createHash("sha256");
  for (const file of files(folder)) {
    const stat = lstatSync(file);
    hash.update(`${relative(folder, file)}\0${stat.mode & 0o111 ? "x" : "-"}\0`);
    hash.update(stat.isSymbolicLink() ? readlinkSync(file) : readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function replaceFolder(source: string, target: string, untouched: boolean): void {
  const temp = join(managedPluginsDir(), `.new-${basename(target)}-${process.pid}`);
  rmSync(temp, { recursive: true, force: true });
  cpSync(source, temp, { recursive: true, verbatimSymlinks: true, filter: (path) => !SKIPPED.has(basename(path)) });
  if (untouched) rmSync(target, { recursive: true, force: true });
  else if (lstatSync(target, { throwIfNoEntry: false }) !== undefined) keepReplaced(target);
  renameSync(temp, target);
}

function realFolder(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function installOne(source: string, record: BundledRecord, installed: ReadonlyMap<string, InstalledPluginInfo>): InstalledPluginInfo | null {
  const bundled = loadPluginManifest(source, true);
  const id = bundled.plugin_id;
  const target = join(managedPluginsDir(), pluginPathComponent(id));
  const own = installed.get(id);
  const entry = own ?? bundled.aliases.map((alias) => installed.get(alias)).find((found) => found !== undefined && !isHerdrPlugin(found));
  if (!entry && record[id] !== undefined) return null;
  if (own && realFolder(own.plugin_root) !== realFolder(target) && existsSync(own.manifest_path)) return null;
  const hash = folderHash(source);
  const current = hasManifest(target) ? folderHash(target) : null;
  const fresh = current !== null && (record[id] === hash || current === hash);
  if (!fresh) replaceFolder(source, target, current !== null && current === record[id]);
  record[id] = hash;
  if (fresh && own) return null;
  return loadPluginManifest(target, entry?.enabled ?? bundled.enabled_by_default);
}

export function forgetBundled(ids: string[]): void {
  const record = readRecord();
  const known = ids.filter((id) => record[id] !== undefined);
  if (known.length === 0) return;
  for (const id of known) delete record[id];
  writeRecord(record);
}

export function installBundledPlugins(folder = bundledPluginsDir()): string[] {
  if (!folder) return [];
  mkdirSync(managedPluginsDir(), { recursive: true });
  const record = existsSync(registryPath()) ? readRecord() : {};
  const before = JSON.stringify(record);
  const installed = new Map(readRegistry().map((plugin) => [plugin.plugin_id, plugin]));
  const fresh: InstalledPluginInfo[] = [];
  for (const name of readdirSync(folder).sort()) {
    const source = join(folder, name);
    if (!hasManifest(source)) continue;
    try {
      const plugin = installOne(source, record, installed);
      if (plugin) fresh.push(plugin);
    } catch (err) {
      console.error(`bundled plugin ${name}: ${(err as Error).message}`);
    }
  }
  if (fresh.length > 0) {
    updateRegistry((plugins) => {
      for (const plugin of fresh) {
        try {
          adoptAliases(plugins, plugin);
          ensurePluginUserDirs(plugin.plugin_id);
        } catch (err) {
          console.error(`bundled plugin ${plugin.plugin_id}: ${(err as Error).message}`);
        }
        plugins.set(plugin.plugin_id, plugin);
      }
    });
  }
  if (JSON.stringify(record) !== before) writeRecord(record);
  return fresh.map((plugin) => plugin.plugin_id);
}
