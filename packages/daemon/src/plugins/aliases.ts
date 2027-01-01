import { linkTo } from "../os.js";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { isHerdrPlugin } from "./manifest.js";
import { managedPluginsDir, pluginConfigDir, pluginPathComponent, pluginStateDir, replacedPluginsDir } from "./paths.js";
import type { InstalledPluginInfo } from "./types.js";

export function aliasTable(plugins: ReadonlyMap<string, InstalledPluginInfo>): Map<string, string> {
  const table = new Map<string, string>();
  const add = (alias: string, id: string) => {
    if (!plugins.has(alias) && !table.has(alias)) table.set(alias, id);
  };
  for (const plugin of plugins.values()) for (const alias of plugin.aliases) add(alias, plugin.plugin_id);
  for (const plugin of plugins.values()) {
    if (!plugin.enabled) continue;
    for (const [alias, id] of Object.entries(plugin.plugin_aliases)) {
      const target = plugins.has(id) ? id : table.get(id);
      if (target) add(alias, target);
    }
  }
  return table;
}

export function resolvePluginId(plugins: ReadonlyMap<string, InstalledPluginInfo>, id: string): string {
  if (plugins.has(id)) return id;
  return aliasTable(plugins).get(id) ?? id;
}

function owned(plugins: ReadonlyMap<string, InstalledPluginInfo>, actionId: string): boolean {
  return [...plugins.values()].some((plugin) => plugin.enabled && plugin.actions.some((action) => `${plugin.plugin_id}.${action.id}` === actionId));
}

export function resolveActionId(plugins: ReadonlyMap<string, InstalledPluginInfo>, actionId: string): string {
  for (const plugin of plugins.values()) {
    const renamed = plugin.actions.find((action) => action.aliases?.includes(actionId));
    if (renamed && !owned(plugins, actionId)) return `${plugin.plugin_id}.${renamed.id}`;
  }
  for (const plugin of plugins.values()) if (plugin.enabled && plugin.plugin_aliases[actionId] && !owned(plugins, actionId)) return plugin.plugin_aliases[actionId];
  for (const [alias, id] of aliasTable(plugins)) if (actionId.startsWith(`${alias}.`)) return `${id}${actionId.slice(alias.length)}`;
  return actionId;
}

function isFolder(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

function linkFolder(from: string, to: string): void {
  if (lstatSync(from, { throwIfNoEntry: false }) !== undefined) return;
  linkTo(basename(to), from);
}

function moveUserFolder(from: string, to: string): void {
  if (from === to || !isFolder(from)) return;
  if (isFolder(to) && readdirSync(to).length === 0) rmdirSync(to);
  if (existsSync(to)) return;
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
  linkFolder(from, to);
}

export function keepReplaced(folder: string): void {
  const parent = replacedPluginsDir();
  mkdirSync(parent, { recursive: true });
  renameSync(folder, join(parent, `${basename(folder)}-${Date.now()}`));
}

function inManagedDir(path: string): boolean {
  try {
    return realpathSync(path).startsWith(realpathSync(managedPluginsDir()) + sep);
  } catch {
    return false;
  }
}

export function linkAliasFolders(plugins: ReadonlyMap<string, InstalledPluginInfo>): void {
  for (const plugin of plugins.values()) {
    if (!plugin.enabled) continue;
    for (const alias of Object.keys(plugin.plugin_aliases)) {
      const target = plugins.get(resolvePluginId(plugins, alias));
      if (!target || target.plugin_id === alias || !existsSync(target.plugin_root)) continue;
      const link = join(managedPluginsDir(), pluginPathComponent(alias));
      const found = lstatSync(link, { throwIfNoEntry: false });
      if (found?.isSymbolicLink() && !existsSync(link)) unlinkSync(link);
      else if (found) continue;
      linkTo(isDirectChild(target.plugin_root) ? basename(target.plugin_root) : target.plugin_root, link);
    }
  }
}

function isDirectChild(folder: string): boolean {
  try {
    return realpathSync(dirname(folder)) === realpathSync(managedPluginsDir());
  } catch {
    return false;
  }
}

function replaceable(old: InstalledPluginInfo): boolean {
  return !isHerdrPlugin(old) || isDirectChild(old.plugin_root);
}

export function adoptAliases(plugins: Map<string, InstalledPluginInfo>, plugin: InstalledPluginInfo): void {
  const aliases = plugin.aliases.filter((alias) => !plugins.has(alias) || replaceable(plugins.get(alias)!));
  const before = aliases.map((alias) => plugins.get(alias)).find((old) => old !== undefined);
  if (before && !plugins.has(plugin.plugin_id)) plugin.enabled = before.enabled;
  for (const alias of aliases) {
    const old = plugins.get(alias);
    plugins.delete(alias);
    moveUserFolder(pluginConfigDir(alias), pluginConfigDir(plugin.plugin_id));
    moveUserFolder(pluginStateDir(alias), pluginStateDir(plugin.plugin_id));
    const oldFolder = join(managedPluginsDir(), pluginPathComponent(alias));
    if (!old || !inManagedDir(plugin.plugin_root) || dirname(realpathSync(plugin.plugin_root)) !== realpathSync(managedPluginsDir())) continue;
    if (isFolder(oldFolder) && realpathSync(oldFolder) !== realpathSync(plugin.plugin_root)) keepReplaced(oldFolder);
    linkFolder(oldFolder, plugin.plugin_root);
  }
}
