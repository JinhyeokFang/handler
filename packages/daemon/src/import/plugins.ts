import { existsSync, readFileSync, realpathSync } from "node:fs";
import { chmod, copyFile, cp, mkdir, readdir, readlink, rm, stat, symlink } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { tr } from "@handler/shared/i18n";
import type { HerdrImportPlugin } from "@handler/shared";
import type { Daemon } from "../daemon.js";
import { resolvePluginId } from "../plugins/aliases.js";
import { withCoreParts } from "../plugins/core-parts.js";
import { createInstallation } from "../plugins/installations.js";
import { loadPluginManifest } from "../plugins/manifest.js";
import { pluginConfigDir, pluginPathComponent, pluginStateDir } from "../plugins/paths.js";
import { readRegistry } from "../plugins/registry.js";
import type { InstalledPluginInfo, PluginSourceInfo } from "../plugins/types.js";
import { realFolder, type HerdrFolder } from "./folder.js";
import type { Undo } from "./undo.js";

const LIVE_FILE = /\.(pid|lock|sock)$/;

type HerdrPlugin = Pick<InstalledPluginInfo, "plugin_id" | "name" | "version" | "plugin_root" | "manifest_path" | "enabled"> & { source?: PluginSourceInfo };

export interface PluginPlan extends HerdrImportPlugin {
  entry: HerdrPlugin;
}

export function planPlugins(folder: HerdrFolder): { plugins: PluginPlan[]; problems: string[] } {
  const path = join(folder.dir, "plugins.json");
  if (!existsSync(path)) return { plugins: [], problems: [] };
  let entries: HerdrPlugin[];
  try {
    entries = JSON.parse(readFileSync(path, "utf8")) as HerdrPlugin[];
  } catch (error) {
    return { plugins: [], problems: [`${path}: ${(error as Error).message}`] };
  }
  const mine = withCoreParts(new Map(readRegistry().map((plugin) => [plugin.plugin_id, plugin])));
  const plugins = entries.map((entry): PluginPlan => {
    const plan = { id: entry.plugin_id, name: entry.name, version: entry.version, enabled: entry.enabled, entry, reason: null };
    if (mine.has(resolvePluginId(mine, entry.plugin_id))) return { ...plan, state: "present" };
    if (!existsSync(entry.plugin_root)) return { ...plan, state: "broken", reason: tr("herdr_import.no_folder", { path: entry.plugin_root }) };
    try {
      loadPluginManifest(entry.plugin_root, entry.enabled);
      return { ...plan, state: "new" };
    } catch (error) {
      return { ...plan, state: "broken", reason: (error as Error).message };
    }
  });
  return { plugins, problems: [] };
}

export async function addMissing(from: string, to: string, undo: Undo): Promise<void> {
  if (!existsSync(from)) return;
  if (!existsSync(to)) {
    undo.push(() => rm(to, { recursive: true, force: true }));
    await mkdir(to, { recursive: true });
    await chmod(to, (await stat(from)).mode | 0o700);
  }
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isDirectory()) await addMissing(source, target, undo);
    else if (existsSync(target) || LIVE_FILE.test(entry.name)) continue;
    else if (entry.isFile() || entry.isSymbolicLink()) {
      undo.push(() => rm(target, { force: true }));
      if (entry.isFile()) await copyFile(source, target);
      else await symlink(await readlink(source), target);
    }
  }
}

async function ownCopy(folder: HerdrFolder, entry: HerdrPlugin, undo: Undo): Promise<{ root: string; source: PluginSourceInfo }> {
  const root = realpathSync(entry.plugin_root);
  const source = entry.source ?? { kind: "local" };
  if (!root.startsWith(realFolder(folder.dir) + sep)) return { root: entry.plugin_root, source: { kind: "local" } };
  const managed = source.managed_path && existsSync(source.managed_path) ? realpathSync(source.managed_path) : root;
  const installation = createInstallation(entry.plugin_id);
  undo.push(() => rm(installation, { recursive: true, force: true }));
  const checkout = join(installation, "checkout");
  await cp(managed, checkout, { recursive: true, verbatimSymlinks: true });
  return { root: join(checkout, relative(managed, root)), source: source.kind === "github" ? { ...source, managed_path: checkout } : { kind: "local" } };
}

export async function addPlugin(daemon: Daemon, folder: HerdrFolder, { entry }: PluginPlan, undo: Undo): Promise<void> {
  const id = entry.plugin_id;
  const { root, source } = await ownCopy(folder, entry, undo);
  await addMissing(join(folder.dir, "plugins", "config", pluginPathComponent(id)), pluginConfigDir(id), undo);
  if (folder.stateDir) await addMissing(join(folder.stateDir, "plugins", pluginPathComponent(id)), pluginStateDir(id), undo);
  for (const dir of [pluginConfigDir(id), pluginStateDir(id)]) {
    if (existsSync(dir)) continue;
    undo.push(() => rm(dir, { recursive: true, force: true }));
    await mkdir(dirname(dir), { recursive: true });
  }
  undo.push(() => daemon.dispatch("plugin.unlink", { plugin_id: id }, { clientId: null }));
  await daemon.dispatch("plugin.link", { path: root, enabled: entry.enabled, source }, { clientId: null });
}

export function brokenPlugin(plugin: HerdrImportPlugin): { what: string; why: string } {
  return { what: tr("herdr_import.plugin", { name: plugin.name }), why: plugin.reason! };
}
