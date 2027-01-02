import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readEnv } from "./env.js";
import type { Messages } from "./i18n.js";
import { configDir } from "./paths.js";
import { isLockedText } from "./theme-file.js";

export const TEXTS_FOLDER = "app-locales";
const MANIFEST = "handler-plugin.toml";
const LEVELS = 4;

export type PluginTexts = Record<string, Messages>;

export const pluginTextsPath = (): string => join(configDir(), "plugin-texts.json");

export function bundledPluginsDir(from = import.meta.dirname): string | null {
  const given = readEnv("BUNDLED_PLUGINS_DIR");
  if (given !== undefined) return given && existsSync(given) ? given : null;
  for (let dir = dirname(from), level = 0; level < LEVELS; dir = dirname(dir), level += 1) {
    const folder = join(dir, "plugins");
    if (existsSync(folder) && readdirSync(folder).some((name) => existsSync(join(folder, name, MANIFEST)))) return folder;
  }
  return null;
}

function unlocked(messages: Messages): Messages {
  return Object.fromEntries(Object.entries(messages).filter(([key]) => !isLockedText(key)));
}

function textsIn(path: string): Messages {
  const found = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(found).filter((entry): entry is [string, string] => typeof entry[1] === "string" && !isLockedText(entry[0])));
}

export function textsOf(pluginRoots: string[]): PluginTexts {
  const all: PluginTexts = {};
  for (const root of pluginRoots) {
    const folder = join(root, TEXTS_FOLDER);
    if (!existsSync(folder)) continue;
    for (const name of readdirSync(folder).filter((each) => each.endsWith(".json"))) {
      const language = name.slice(0, -".json".length);
      try {
        all[language] = { ...all[language], ...textsIn(join(folder, name)) };
      } catch (error) {
        console.error(`${join(folder, name)}: ${(error as Error).message}`);
      }
    }
  }
  return all;
}

export function pluginTexts(language: string): Messages {
  try {
    const path = pluginTextsPath();
    if (existsSync(path)) return unlocked((JSON.parse(readFileSync(path, "utf8")) as PluginTexts)[language] ?? {});
    const folder = bundledPluginsDir();
    return folder ? (textsOf(readdirSync(folder).sort().map((name) => join(folder, name)))[language] ?? {}) : {};
  } catch {
    return {};
  }
}
