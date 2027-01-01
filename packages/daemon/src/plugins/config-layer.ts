import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mergeConfigTables, parseConfigText, pluginConfigKeysPath, pluginDefaultsPath, pluginTextsPath, textsOf, type PluginConfigKey } from "@handler/shared";
import { isTable, type Checked } from "./extension.js";
import type { InstalledPluginInfo } from "./types.js";

export const PLUGIN_CONFIG_SECTIONS = ["user", "links", "folders", "ui", "theme"] as const;
const OTHER_SECTIONS = new Set(["onboarding", "terminal", "session", "server", "update", "keys", "worktrees", "advanced", "experimental", "remote"]);
const PERMISSION_MODE = "session.new_agent_permission_mode";
const ALLOWED = new Set([PERMISSION_MODE, "session.continue_team_after_limit", "session.summarize_workspaces"]);
const UNGUARDED_MODES = new Set<unknown>(["bypassPermissions", "dontAsk"]);
const REFUSED = new Set(["ui.sound.path", "ui.sound.done_path", "ui.sound.request_path"]);

type Table = Record<string, unknown>;

function leaves(table: Table, path: string[] = []): { path: string[]; value: unknown }[] {
  return Object.entries(table).flatMap(([key, value]) => (isTable(value) ? leaves(value, [...path, key]) : [{ path: [...path, key], value }]));
}

function nested(path: string[], value: unknown): Table {
  return path.reduceRight<unknown>((inner, key) => ({ [key]: inner }), value) as Table;
}

function refusal(path: string[], value: unknown): string | null {
  const name = path.join(".");
  if (path.some((key) => ["__proto__", "constructor", "prototype"].includes(key))) return `${name} is not allowed`;
  if (OTHER_SECTIONS.has(path[0]!) && !ALLOWED.has(name)) return `[${path[0]}] cannot be set by a plugin`;
  if (REFUSED.has(name)) return `${name} cannot be set by a plugin`;
  if (name === PERMISSION_MODE && UNGUARDED_MODES.has(value)) return `${String(value)} cannot be set by a plugin`;
  if (!isOwnSection(path[0]!) && !ALLOWED.has(name)) return null;
  const parsed = parseConfigText("", null, nested(path, value), []);
  if ("error" in parsed) return parsed.error;
  if (parsed.config.ui.tab_bar_right.some((entry) => entry.type === "command")) return `${name} cannot run commands from a plugin`;
  const problem = parsed.diagnostics[0] ?? null;
  return problem?.startsWith("unknown config key") ? null : problem;
}

function isOwnSection(name: string): boolean {
  return (PLUGIN_CONFIG_SECTIONS as readonly string[]).includes(name);
}

function isOwnKey(path: string[], value: unknown): boolean {
  if (ALLOWED.has(path.join("."))) return true;
  if (!isOwnSection(path[0]!)) return false;
  const parsed = parseConfigText("", null, nested(path, value), []);
  return "error" in parsed || !parsed.diagnostics.some((line) => line.startsWith("unknown config key"));
}

export function unclaimedConfig(plugin: InstalledPluginInfo, claimed: PluginConfigKey[]): string[] {
  return leaves(plugin.config)
    .filter(({ path, value }) => !claimed.some(({ section, key }) => path[0] === section && path[1] === key) && !isOwnKey(path, value))
    .map(({ path }) => `[config] ${path.join(".")}: unknown config key; ignoring key`);
}

export function checkedConfig(value: unknown): Checked<Table> {
  if (value === undefined) return { value: {}, warnings: [] };
  if (!isTable(value)) return { value: {}, warnings: ["[config] must be a table"] };
  let kept: Table = {};
  const warnings: string[] = [];
  for (const leaf of leaves(value)) {
    const reason = refusal(leaf.path, leaf.value);
    if (reason) warnings.push(`[config] ${leaf.path.join(".")}: ${reason}`);
    else kept = mergeConfigTables(kept, nested(leaf.path, leaf.value));
  }
  return { value: kept, warnings };
}

export function pluginDefaults(plugins: InstalledPluginInfo[]): Table {
  return [...plugins]
    .filter((plugin) => plugin.enabled)
    .sort((a, b) => a.plugin_id.localeCompare(b.plugin_id))
    .reduce<Table>((under, plugin) => mergeConfigTables(under, plugin.config), {});
}

function writeJson(path: string, value: unknown, empty: boolean): boolean {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const before = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (before === text || (before === null && empty)) return false;
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, path);
  return true;
}

export function writePluginDefaults(plugins: InstalledPluginInfo[], path = pluginDefaultsPath()): boolean {
  const table = pluginDefaults(plugins);
  return writeJson(path, table, Object.keys(table).length === 0);
}

export function writePluginTexts(plugins: InstalledPluginInfo[], path = pluginTextsPath()): boolean {
  const texts = textsOf([...plugins].filter((plugin) => plugin.enabled).sort((a, b) => a.plugin_id.localeCompare(b.plugin_id)).map((plugin) => plugin.plugin_root));
  return writeJson(path, texts, Object.keys(texts).length === 0);
}

export function writePluginConfigKeys(plugins: InstalledPluginInfo[], path = pluginConfigKeysPath()): boolean {
  const rows = [...new Map([...plugins].sort((a, b) => b.plugin_id.localeCompare(a.plugin_id)).flatMap((plugin) => plugin.config_keys.map((row) => [`${row.section}.${row.key}`, row] as const))).values()];
  return writeJson(path, rows, rows.length === 0);
}
