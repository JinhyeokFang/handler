import { envName, HERDR_ENV_PREFIX } from "@handler/shared";
import { isTable, type Checked } from "./extension.js";
import type { InstalledPluginInfo, PluginManifestPaneAdditions } from "./types.js";

const NAME = /^[A-Z_][A-Z0-9_]*$/;
const FLAG = /^--handler-[a-z-]+$/;
const TAKEN = new Set(["PATH", "HOME", "SHELL", "TERM", "ZDOTDIR", "CLAUDE_CONFIG_DIR"]);

let env: [string, string][] = [];
let flags = new Map<string, string>();

function kept(value: unknown, table: string, fits: (key: string, item: string) => boolean): Checked<Record<string, string>> {
  if (value === undefined) return { value: {}, warnings: [] };
  if (!isTable(value)) return { value: {}, warnings: [`[pane.${table}] must be a table`] };
  const usable = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string" && fits(entry[0], entry[1]));
  const names = new Set(usable.map(([key]) => key));
  return { value: Object.fromEntries(usable), warnings: Object.keys(value).filter((key) => !names.has(key)).map((key) => `[pane.${table}] ${key} cannot be set by a plugin`) };
}

export function paneSection(value: unknown): Checked<PluginManifestPaneAdditions> {
  if (value !== undefined && !isTable(value)) return { value: { env: {}, claude_flags: {} }, warnings: ["[pane] must be a table"] };
  const given = kept(value?.env, "env", (key) => NAME.test(key) && !TAKEN.has(key) && envName(key) === null && !key.startsWith(HERDR_ENV_PREFIX));
  const renamed = kept(value?.claude_flags, "claude_flags", (from, to) => FLAG.test(from) && FLAG.test(to));
  return { value: { env: given.value, claude_flags: renamed.value }, warnings: [...given.warnings, ...renamed.warnings] };
}

export function setPaneAdditions(plugins: InstalledPluginInfo[]): void {
  const on = plugins.filter((plugin) => plugin.enabled);
  env = on.flatMap((plugin) => Object.entries(plugin.pane.env));
  flags = new Map(plugins.flatMap((plugin) => Object.entries(plugin.pane.claude_flags)));
}

export function withPaneAdditions(given: Record<string, string>): Record<string, string> {
  const next = { ...given };
  for (const [name, text] of env) {
    const wanted = [...text.matchAll(/\$\{(\w+)\}/g)].map((match) => match[1]!);
    if (wanted.every((key) => given[key] !== undefined)) next[name] = text.replace(/\$\{(\w+)\}/g, (_, key: string) => given[key]!);
  }
  return next;
}

export const claudeFlag = (flag: string): string => flags.get(flag) ?? flag;
