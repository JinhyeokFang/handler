import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { unclaimedConfig } from "./config-layer.js";
import { loadPluginManifest } from "./manifest.js";
import { registryPath } from "./paths.js";
import type { InstalledPluginInfo } from "./types.js";

const MANIFEST_GONE = "manifest unavailable: ";
const MAX_LINKS = 40;

export function readRegistry(path = registryPath()): InstalledPluginInfo[] {
  if (!existsSync(path)) return [];
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  return Array.isArray(parsed) ? (parsed as InstalledPluginInfo[]).map(withExtension) : [];
}

function withExtension(entry: InstalledPluginInfo): InstalledPluginInfo {
  return {
    ...entry,
    aliases: entry.aliases ?? [],
    plugin_aliases: entry.plugin_aliases ?? {},
    requires: entry.requires ?? [],
    app: entry.app ?? null,
    methods: entry.methods ?? [],
    settings: entry.settings ?? [],
    config: entry.config ?? {},
    daemon: entry.daemon ?? null,
    commands: entry.commands ?? [],
    config_keys: entry.config_keys ?? [],
    pane: entry.pane ?? { env: {}, claude_flags: {} },
    tables: entry.tables ?? {},
    enabled_by_default: entry.enabled_by_default ?? true,
  };
}

function linkedFile(path: string): string {
  let target = path;
  for (let links = 0; links < MAX_LINKS; links += 1) {
    if (!lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return target;
    target = resolve(dirname(target), readlinkSync(target));
  }
  throw new Error("too many plugin registry symlinks");
}

export function writeRegistry(entries: InstalledPluginInfo[], link = registryPath()): void {
  const path = linkedFile(link);
  mkdirSync(dirname(path), { recursive: true });
  const sorted = [...entries].sort((a, b) => a.plugin_id.localeCompare(b.plugin_id));
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(sorted, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

export function reloadManifests(entries: InstalledPluginInfo[]): InstalledPluginInfo[] {
  return entries.map((entry) => {
    try {
      const fresh = loadPluginManifest(existsSync(entry.manifest_path) ? entry.manifest_path : dirname(entry.manifest_path), entry.enabled);
      return { ...fresh, source: entry.source ?? { kind: "local" } };
    } catch (err) {
      const warning = `${MANIFEST_GONE}${(err as Error).message}`;
      const warnings = (entry.warnings ?? []).filter((w) => !w.startsWith(MANIFEST_GONE));
      return { ...entry, warnings: [...warnings, warning] };
    }
  });
}

export function manifestAvailable(plugin: InstalledPluginInfo): boolean {
  return existsSync(plugin.manifest_path) && !(plugin.warnings ?? []).some((w) => w.startsWith(MANIFEST_GONE));
}

export function loadRegistry(path = registryPath()): Map<string, InstalledPluginInfo> {
  const plugins = reloadManifests(readRegistry(path));
  const published = plugins.flatMap((plugin) => plugin.daemon?.events ?? []).map((name) => `unknown event '${name}'`);
  const claimed = plugins.flatMap((plugin) => plugin.config_keys);
  return new Map(plugins.map((plugin) => [plugin.plugin_id, { ...plugin, warnings: [...plugin.warnings.filter((warning) => !published.includes(warning)), ...unclaimedConfig(plugin, claimed)] }]));
}

export function updateRegistry<T>(mutate: (plugins: Map<string, InstalledPluginInfo>) => T, path = registryPath()): T {
  const plugins = new Map(readRegistry(path).map((plugin) => [plugin.plugin_id, plugin]));
  const result = mutate(plugins);
  writeRegistry([...plugins.values()], path);
  return result;
}
