import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "./config.js";
import { readEnv } from "./env.js";
import { setCatalog, setCatalogSource, type Catalog, type Messages } from "./i18n.js";
import { osName } from "./os-name.js";
import { messagesFor } from "./os-text.js";
import { pluginTexts } from "./plugin-texts.js";

export const SPARE_LANGUAGE = "en";
const REGIONS: Record<string, string> = { ko: "ko-KR", en: "en-US" };

let system: string | null = null;

export function readMessages(folder: string, language: string): Messages {
  try {
    return JSON.parse(readFileSync(join(folder, `${language}.json`), "utf8")) as Messages;
  } catch {
    return {};
  }
}

function localesFolder(): string {
  for (let dir = import.meta.dirname; ; dir = dirname(dir)) {
    const found = [join(dir, "locales"), join(dir, "src", "locales")].find((folder) => existsSync(join(folder, `${SPARE_LANGUAGE}.json`)));
    if (found) return found;
    if (dir === dirname(dir)) return "";
  }
}

export function languages(folder = localesFolder()): string[] {
  try {
    return readdirSync(folder).flatMap((name) => (name.endsWith(".json") ? [name.slice(0, -".json".length)] : [])).sort();
  } catch {
    return [];
  }
}

export function setSystemLanguage(tag: string | undefined): void {
  if (tag) system = tag;
}

function systemLanguage(): string {
  if (system !== null) return system;
  if (osName === "windows") return (system = Intl.DateTimeFormat().resolvedOptions().locale);
  try {
    const answer = execFileSync("/usr/bin/defaults", ["read", "-g", "AppleLanguages"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2_000 });
    system = /[A-Za-z]{2,3}(-[A-Za-z0-9]+)*/.exec(answer)?.[0] ?? "";
  } catch {
    system = (process.env.LC_ALL || process.env.LANG || "").split(".")[0]!.replace("_", "-");
  }
  return system;
}

export function pickLanguage(setting: string, known: string[], own: string): { language: string; locale: string } {
  const wanted = setting === "auto" ? own : setting;
  const base = wanted.split("-")[0]!.toLowerCase();
  const language = known.find((each) => each.toLowerCase() === wanted.toLowerCase()) ?? known.find((each) => each === base) ?? SPARE_LANGUAGE;
  const same = own.split("-")[0]!.toLowerCase() === language.split("-")[0]!.toLowerCase();
  return { language, locale: REGIONS[language] === "ko-KR" ? "ko-KR" : same ? own : (REGIONS[language] ?? language) };
}

export function readCatalog(setting: string): Catalog {
  const folder = localesFolder();
  const picked = pickLanguage(readEnv("UI_LANGUAGE") ?? setting, languages(folder), systemLanguage());
  return { ...picked, messages: messagesFor({ ...readMessages(folder, SPARE_LANGUAGE), ...readMessages(folder, picked.language), ...pluginTexts(picked.language) }) };
}

export function useLanguage(setting: string): Catalog {
  const catalog = readCatalog(setting);
  setCatalog(catalog);
  return catalog;
}

setCatalogSource(() => readCatalog(loadConfig().config.ui.language));
