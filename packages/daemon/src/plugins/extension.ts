import { existsSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { PLUGIN_CONFIG_KEY_TYPES, pluginConfigValue, type PluginConfigKey } from "@handler/shared";
import { PLUGIN_SETTING_TYPES, type PluginManifestApp, type PluginManifestMethod, type PluginManifestSetting, type PluginSettingOption, type PluginSettingType, type PluginSettingValue } from "@handler/shared/plugin-api";
import type { PluginManifestAction, PluginManifestCommand, PluginManifestDaemon } from "./types.js";

export const METHOD_TIMEOUT_MS = 15_000;
const METHOD_TIMEOUT_MIN_MS = 100;
const METHOD_TIMEOUT_MAX_MS = 600_000;

export interface Checked<T> {
  value: T;
  warnings: string[];
}

export type Raw = Record<string, unknown>;

export function isTable(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

export function named(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function fileInside(root: string, path: string): string | null {
  try {
    const base = realpathSync(root);
    const real = realpathSync(join(base, path));
    return real.startsWith(base + sep) ? real : null;
  } catch {
    return null;
  }
}

export function appSection(value: unknown, root: string): Checked<PluginManifestApp | null> {
  if (value === undefined) return { value: null, warnings: [] };
  if (!isTable(value)) return { value: null, warnings: ["[app] must be a table"] };
  const script = named(value.script);
  if (!script) return { value: null, warnings: ["[app] needs script"] };
  if (!existsSync(join(root, script))) return { value: null, warnings: [`[app] script '${script}' does not exist`] };
  if (!fileInside(root, script)) return { value: null, warnings: [`[app] script '${script}' is outside the plugin folder`] };
  const style = named(value.style);
  if (style && !fileInside(root, style)) return { value: { script, style: null }, warnings: [`[app] style '${style}' does not exist inside the plugin folder`] };
  return { value: { script, style }, warnings: [] };
}

export function rows<T>(value: unknown, name: string, read: (raw: Raw) => T, idOf: (row: T) => string): Checked<T[]> {
  if (value === undefined) return { value: [], warnings: [] };
  if (!Array.isArray(value)) return { value: [], warnings: [`${name} must be an array of tables`] };
  const kept = new Map<string, T>();
  const warnings: string[] = [];
  value.forEach((raw, index) => {
    try {
      if (!isTable(raw)) throw new Error("must be a table");
      const row = read(raw);
      if (kept.has(idOf(row))) throw new Error(`duplicate '${idOf(row)}'`);
      kept.set(idOf(row), row);
    } catch (err) {
      warnings.push(`[[${name}]] ${index + 1}: ${(err as Error).message}`);
    }
  });
  return { value: [...kept.values()], warnings };
}

export function method(raw: Raw): PluginManifestMethod {
  const id = named(raw.id);
  if (!id || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new Error("id must use letters, digits, underscore or hyphen");
  const command = raw.command;
  if (!Array.isArray(command) || command.length === 0 || command.some((arg) => typeof arg !== "string" || arg.length === 0)) throw new Error(`'${id}' command must contain non-empty argv strings`);
  const timeout = raw.timeout_ms ?? METHOD_TIMEOUT_MS;
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < METHOD_TIMEOUT_MIN_MS || timeout > METHOD_TIMEOUT_MAX_MS) {
    throw new Error(`'${id}' timeout_ms must be between ${METHOD_TIMEOUT_MIN_MS} and ${METHOD_TIMEOUT_MAX_MS}`);
  }
  return { id, command: command as string[], timeout_ms: timeout };
}

export function methodRows(value: unknown): Checked<PluginManifestMethod[]> {
  return rows(value, "methods", method, (row) => row.id);
}

function options(value: unknown): PluginSettingOption[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error("select needs options");
  return value.map((item) => {
    if (typeof item === "string") return { value: item, label: item };
    if (isTable(item) && typeof item.value === "string") return { value: item.value, label: named(item.label) ?? item.value };
    throw new Error("options must be strings or { value, label }");
  });
}

const EMPTY_CONFIG: Record<PluginConfigKey["type"], unknown> = { text: "", pattern: "", texts: [], text_table: {}, bool: false, int: 0, binding: "" };

const EMPTY: Record<PluginSettingType, PluginSettingValue> = { string: "", number: 0, boolean: false, select: "" };

export function settingFits(setting: Pick<PluginManifestSetting, "type" | "options">, value: unknown): value is PluginSettingValue {
  if (setting.type === "number") return typeof value === "number" && Number.isFinite(value);
  if (setting.type === "boolean") return typeof value === "boolean";
  if (typeof value !== "string") return false;
  return setting.type !== "select" || setting.options.some((option) => option.value === value);
}

function setting(raw: Raw): PluginManifestSetting {
  const key = named(raw.key);
  if (!key || !/^[A-Za-z0-9_.-]{1,120}$/.test(key) || key === "__proto__") throw new Error("key must use letters, digits, dot, underscore or hyphen");
  const type = (raw.type ?? "string") as PluginSettingType;
  if (!PLUGIN_SETTING_TYPES.includes(type)) throw new Error(`'${key}' type must be one of ${PLUGIN_SETTING_TYPES.join(", ")}`);
  const choices = type === "select" ? options(raw.options) : [];
  const fallback = raw.default ?? (type === "select" ? choices[0]!.value : EMPTY[type]);
  if (!settingFits({ type, options: choices }, fallback)) throw new Error(`'${key}' default does not fit type ${type}`);
  return { key, title: named(raw.title) ?? key, description: named(raw.description), type, default: fallback, options: choices };
}

export function settingRows(value: unknown): Checked<PluginManifestSetting[]> {
  return rows(value, "settings", setting, (row) => row.key);
}

const EVENT_NAME = /^[a-z][a-z0-9]*\.[a-z][a-z0-9_]*$/;

export function daemonSection(value: unknown, root: string): Checked<PluginManifestDaemon | null> {
  if (value === undefined) return { value: null, warnings: [] };
  if (!isTable(value)) return { value: null, warnings: ["[daemon] must be a table"] };
  const script = named(value.script);
  if (!script) return { value: null, warnings: ["[daemon] needs script"] };
  if (!fileInside(root, script)) return { value: null, warnings: [`[daemon] script '${script}' does not exist inside the plugin folder`] };
  const events = Array.isArray(value.events) ? value.events : [];
  const usable = (name: unknown): name is string => typeof name === "string" && EVENT_NAME.test(name);
  const tables = (Array.isArray(value.tables) ? value.tables : []).filter((name): name is string => typeof name === "string");
  return { value: { script, events: events.filter(usable), tables }, warnings: events.filter((name) => !usable(name)).map((name) => `[daemon] event ${JSON.stringify(name)} must look like group.name`) };
}

export function commandRows(value: unknown, root: string): Checked<PluginManifestCommand[]> {
  return rows(
    value,
    "commands",
    (raw) => {
      const name = named(raw.name);
      if (!name || !/^[a-z][a-z0-9-]{0,39}$/.test(name)) throw new Error("name must use lowercase letters, digits or hyphen");
      const script = named(raw.script);
      if (!script || !fileInside(root, script)) throw new Error(`'${name}' script does not exist inside the plugin folder`);
      const helpFile = named(raw.help_file);
      if (helpFile && !fileInside(root, helpFile)) throw new Error(`'${name}' help_file does not exist inside the plugin folder`);
      return { name, script, help: named(raw.help) ?? "", help_file: helpFile };
    },
    (row) => row.name,
  );
}

export function configKeyRows(value: unknown, actions: PluginManifestAction[]): Checked<PluginConfigKey[]> {
  const read = rows(
    value,
    "config_keys",
    (raw): PluginConfigKey => {
      const section = named(raw.section);
      const key = named(raw.key);
      if (!section || !/^[a-z][a-z0-9_]*$/.test(section) || section === "keys") throw new Error("section must use lowercase letters, digits or underscore, and not be 'keys'");
      if (!key || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(key)) throw new Error("key must use letters, digits, underscore or hyphen");
      const type = raw.type as (typeof PLUGIN_CONFIG_KEY_TYPES)[number];
      if (!PLUGIN_CONFIG_KEY_TYPES.includes(type)) throw new Error(`'${section}.${key}' type must be one of ${PLUGIN_CONFIG_KEY_TYPES.join(", ")}`);
      const row: PluginConfigKey = { section, key, type, default: raw.default, pattern: named(raw.pattern), min: typeof raw.min === "number" ? raw.min : null, title: named(raw.title), description: named(raw.description), group: named(raw.group), folder: raw.folder === true, empty_from: named(raw.empty_from), group_title: named(raw.group_title), after: raw.after === true };
      return { ...row, default: pluginConfigValue({ ...row, pattern: null }, raw.default ?? EMPTY_CONFIG[type]) };
    },
    (row) => `${row.section}.${row.key}`,
  );
  const keys = actions.flatMap(({ config_key, old_config_keys }) => (config_key ? [config_key, ...(old_config_keys ?? [])] : [])).map((key): PluginConfigKey => ({ section: "keys", key, type: "binding", default: null, pattern: null, min: null, title: null, description: null, group: null, folder: false }));
  return { value: [...read.value, ...keys], warnings: read.warnings };
}
