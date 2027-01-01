import { createHash } from "node:crypto";
import { readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { dirname, join } from "node:path";
import type { PluginAppEntry } from "@handler/shared/plugin-api";
import { options } from "../options.js";
import { aliasTable } from "./aliases.js";
import { fileInside } from "./extension.js";
import { pluginMessages } from "./locales.js";
import { isHerdrPlugin, platformSupported } from "./manifest.js";
import { pluginSettings } from "./settings.js";
import { missingTools } from "./tools.js";
import { eventKind, type InstalledPluginInfo } from "./types.js";

const SETTLE_MS = 400;
const WATCHED = /\.(js|mjs|css|json|toml|svg)$/;

const WATCHED_BELOW = /\.(js|mjs|css|svg|png|jpe?g|webp|gif|wasm|glsl|wgsl|glb|woff2?|ttf|otf|wav|mp3|ogg)$/;
const MOST_DEEP = 5;
const MOST_FILES = 2_000;

export function watchedFiles(folder: string, below = "", depth = 0): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(folder, below), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = below ? join(below, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (depth < MOST_DEEP && !entry.name.startsWith(".") && entry.name !== "node_modules") found.push(...watchedFiles(folder, path, depth + 1));
    } else if (WATCHED_BELOW.test(entry.name) || ((depth === 0 || below === "locales") && WATCHED.test(entry.name))) found.push(path);
    if (found.length >= MOST_FILES) break;
  }
  return found;
}

export function folderStamp(folder: string): string {
  const hash = createHash("sha256");
  for (const path of watchedFiles(folder)) {
    const stat = statSync(join(folder, path), { throwIfNoEntry: false });
    if (stat) hash.update(`${path}\0${stat.size}\0${stat.mtimeMs}\0`);
  }
  return hash.digest("hex").slice(0, 16);
}

function appFolders(plugin: InstalledPluginInfo): string[] {
  const files = [plugin.app?.script, plugin.app?.style, plugin.daemon?.script].filter((file) => typeof file === "string");
  const folders = files.flatMap((file) => {
    const path = fileInside(plugin.plugin_root, file);
    return path ? [dirname(path)] : [];
  });
  return [...new Set(folders)];
}

function revision(plugin: InstalledPluginInfo): string {
  return appFolders(plugin).map(folderStamp).join("-");
}

function actionKeys(key: string | null, configKeys: string[]): { key: string | string[] | null; key_from_user: boolean } {
  const given = configKeys.map((name) => options().plugins.keys?.[name] as string | string[] | null | undefined).find((value) => value !== null && value !== undefined);
  return given === undefined ? { key, key_from_user: false } : { key: given, key_from_user: true };
}

export function appEntries(plugins: InstalledPluginInfo[], aliases: ReadonlyMap<string, string> = aliasTable(new Map(plugins.map((plugin) => [plugin.plugin_id, plugin])))): PluginAppEntry[] {
  const renamed = plugins.filter((plugin) => plugin.enabled).flatMap((plugin) => Object.entries(plugin.plugin_aliases));
  const named = (actionId: string) => renamed.filter(([, id]) => id === actionId).map(([alias]) => alias);
  return plugins
    .map((plugin) => ({ plugin, missing: missingTools(plugin) }))
    .map(({ plugin, missing }) => ({
      plugin_id: plugin.plugin_id,
      aliases: [...aliases].filter(([, id]) => id === plugin.plugin_id).map(([alias]) => alias),
      terminal: isHerdrPlugin(plugin),
      missing_tools: missing,
      name: plugin.name,
      version: plugin.version,
      script: plugin.app?.script ?? null,
      style: plugin.app?.style ?? null,
      revision: revision(plugin),
      settings: pluginSettings(plugin),
      config_keys: plugin.config_keys.filter(({ title }) => title !== null),
      events: plugin.daemon?.events.map(eventKind) ?? [],
      messages: plugin.app ? pluginMessages(plugin.plugin_root) : {},
      actions: plugin.actions.filter((action) => missing.length === 0 && platformSupported(action.platforms, plugin.platforms)).map(({ id, title, key, config_key, old_config_keys, aliases }) => ({ id, title, aliases: [...(aliases ?? []), ...named(`${plugin.plugin_id}.${id}`)], config_key: config_key ?? null, default_key: key ?? null, ...actionKeys(key ?? null, config_key ? [config_key, ...(old_config_keys ?? [])] : []) })),
    }))
    .sort((a, b) => a.plugin_id.localeCompare(b.plugin_id));
}

export class PluginFolders {
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly stamps = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly changed: () => void) {}

  watch(plugins: InstalledPluginInfo[]): void {
    const folders = new Set(plugins.filter((plugin) => plugin.enabled).flatMap((plugin) => [plugin.plugin_root, ...appFolders(plugin)]));
    for (const [folder, watcher] of this.watchers) {
      if (folders.has(folder)) continue;
      watcher.close();
      this.watchers.delete(folder);
      this.stamps.delete(folder);
    }
    for (const folder of folders) {
      try {
        this.stamps.set(folder, folderStamp(folder));
        if (this.watchers.has(folder)) continue;
        const watcher = watch(folder, { persistent: false, recursive: true }, () => this.settle());
        watcher.on("error", () => {
          watcher.close();
          this.watchers.delete(folder);
        });
        this.watchers.set(folder, watcher);
      } catch {
        this.stamps.delete(folder);
      }
    }
  }

  private settle(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      for (const [folder, stamp] of this.stamps) {
        let now = "";
        try {
          now = folderStamp(folder);
        } catch {
          now = "";
        }
        if (now !== stamp) {
          this.changed();
          return;
        }
      }
    }, SETTLE_MS);
    this.timer.unref();
  }
}
