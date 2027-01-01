import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parse } from "smol-toml";
import { HANDLER_VERSION, HERDR_MANIFEST_FILE, type PluginPanePlacement, type PopupSize } from "@handler/shared";
import { ApiFailure } from "../state.js";
import { checkedConfig } from "./config-layer.js";
import { appSection, commandRows, configKeyRows, daemonSection, isTable, methodRows, settingRows } from "./extension.js";
import { inOwnLanguage } from "./locales.js";
import { paneSection } from "./pane-additions.js";
import { rustRegex } from "./rust-regex.js";
import {
  PLUGIN_HOOK_EVENT_NAMES,
  type InstalledPluginInfo,
  type PluginActionContext,
  type PluginManifestAction,
  type PluginManifestLinkHandler,
  type PluginManifestPane,
  type PluginPlatform,
} from "./types.js";

export const HERDR_COMPAT_VERSION = "0.9.5";
export const MANIFEST_FILES = ["handler-plugin.toml", HERDR_MANIFEST_FILE] as const;

export const MANIFEST_KEYS = new Set(["id", "name", "version", "description", "platforms", "min_herdr_version", "min_handler_version", "aliases", "plugin_aliases", "requires", "enabled_by_default", "app", "daemon", "commands", "config_keys", "pane", "methods", "settings", "config", "actions", "events", "panes", "link_handlers", "startup", "build"]);
const ID_MAX = 120;
const PLATFORMS: PluginPlatform[] = ["linux", "macos", "windows"];
const CONTEXTS: PluginActionContext[] = ["global", "workspace", "tab", "pane", "selection"];
const PLACEMENTS: PluginPanePlacement[] = ["overlay", "popup", "split", "tab", "zoomed"];

type Raw = Record<string, unknown>;

export function normalizePluginId(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= ID_MAX && /^[A-Za-z0-9:._-]+$/.test(trimmed) ? trimmed : null;
}

export function normalizeActionId(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= ID_MAX && /^[A-Za-z0-9:_-]+$/.test(trimmed) ? trimmed : null;
}

export function currentPlatform(): PluginPlatform {
  if (process.platform === "darwin") return "macos";
  if (process.platform === "win32") return "windows";
  return "linux";
}

export function platformSupported(own: PluginPlatform[] | null | undefined, plugin: PluginPlatform[] | null | undefined): boolean {
  const effective = own ?? plugin;
  return !effective || effective.includes(currentPlatform());
}

export function isHerdrPlugin(plugin: InstalledPluginInfo): boolean {
  return basename(plugin.manifest_path) === HERDR_MANIFEST_FILE;
}

export function resolveManifestPath(path: string): string {
  let target = path;
  if (existsSync(path) && statSync(path).isDirectory()) {
    target = MANIFEST_FILES.map((name) => join(path, name)).find((candidate) => existsSync(candidate)) ?? join(path, MANIFEST_FILES[0]);
  }
  try {
    return realpathSync(target);
  } catch (err) {
    throw new ApiFailure("plugin_manifest_not_found", (err as Error).message);
  }
}

function parseVersion(value: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function newer(required: number[], current: number[]): boolean {
  for (let i = 0; i < 3; i += 1) {
    if (required[i]! !== current[i]!) return required[i]! > current[i]!;
  }
  return false;
}

function unparsed(message: string): ApiFailure {
  return new ApiFailure("plugin_manifest_parse_failed", message);
}

function requiredString(raw: Raw, key: string): string {
  const value = raw[key];
  if (value === undefined) throw unparsed(`missing field \`${key}\``);
  if (typeof value !== "string") throw unparsed(`invalid type for \`${key}\`, expected a string`);
  return value;
}

function text(raw: Raw, key: string, code: string, message: string): string {
  const value = requiredString(raw, key).trim();
  if (value.length === 0) throw new ApiFailure(code, message);
  return value;
}

function optionalText(raw: Raw, key: string): string | null {
  if (raw[key] === undefined) return null;
  const value = requiredString(raw, key).trim();
  return value.length > 0 ? value : null;
}

function localId(raw: Raw, key: string, code: string, message: string): string {
  const id = normalizeActionId(requiredString(raw, key));
  if (!id) throw new ApiFailure(code, message);
  return id;
}

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function platforms(value: unknown): PluginPlatform[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw unparsed("invalid type for `platforms`, expected a list");
  if (value.length === 0) throw new ApiFailure("invalid_plugin_platform", "platforms must not be an empty array; omit the field to leave platforms undeclared");
  return value.map((item) => {
    if (!PLATFORMS.includes(item as PluginPlatform)) throw unparsed(`invalid_plugin_platform: unknown platform '${String(item)}'`);
    return item as PluginPlatform;
  });
}

function command(value: unknown): string[] {
  if (value === undefined) throw unparsed("missing field `command`");
  if (!Array.isArray(value) || value.some((arg) => typeof arg !== "string")) throw unparsed("invalid type for `command`, expected a list of strings");
  if (value.length === 0 || value.some((arg) => arg.length === 0)) {
    throw new ApiFailure("invalid_plugin_command", "command must contain non-empty argv strings");
  }
  return value as string[];
}

function list(raw: Raw, key: string): Raw[] {
  const value = raw[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ApiFailure("plugin_manifest_parse_failed", `${key} must be an array of tables`);
  return value as Raw[];
}

function popupSize(value: unknown): PopupSize | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 65535) return value;
  if (typeof value === "string" && /^(100|[1-9][0-9]?)%$/.test(value)) return value;
  throw new ApiFailure("plugin_manifest_parse_failed", `invalid popup size ${JSON.stringify(value)}`);
}

function pane(raw: Raw, handlerManifest: boolean): PluginManifestPane {
  const id = localId(raw, "id", "invalid_plugin_pane_id", "invalid pane id");
  const placement = (raw.placement ?? "overlay") as PluginPanePlacement;
  if (!PLACEMENTS.includes(placement)) throw new ApiFailure("plugin_manifest_parse_failed", `unknown placement '${String(raw.placement)}'`);
  const width = popupSize(raw.width);
  const height = popupSize(raw.height);
  if (placement !== "popup" && (width !== null || height !== null)) {
    throw new ApiFailure("invalid_plugin_pane_size", "pane width and height are only supported when placement is popup");
  }
  const result: PluginManifestPane = {
    id,
    title: text(raw, "title", "invalid_plugin_pane_title", "pane title is required"),
    description: optionalText(raw, "description"),
    platforms: platforms(raw.platforms),
    placement,
    width,
    height,
    command: handlerManifest && raw.command === undefined ? [] : command(raw.command),
  };
  if (raw.data !== undefined) result.data = command(raw.data);
  return result;
}

function words(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((word): word is string => typeof word === "string") : [];
}

function action(raw: Raw, handlerManifest: boolean): PluginManifestAction {
  const id = localId(raw, "id", "invalid_plugin_action_id", "invalid action id");
  if (raw.contexts !== undefined && !Array.isArray(raw.contexts)) throw unparsed("invalid type for `contexts`, expected a list");
  const contexts = (raw.contexts as unknown[] | undefined) ?? [];
  for (const context of contexts) {
    if (!CONTEXTS.includes(context as PluginActionContext)) throw new ApiFailure("plugin_manifest_parse_failed", `unknown action context '${String(context)}'`);
  }
  return {
    id,
    title: text(raw, "title", "invalid_plugin_action_title", "action title is required"),
    description: optionalText(raw, "description"),
    contexts: contexts as PluginActionContext[],
    platforms: platforms(raw.platforms),
    command: handlerManifest && raw.command === undefined ? [] : command(raw.command),
    key: handlerManifest ? optionalText(raw, "key") : null,
    config_key: handlerManifest ? optionalText(raw, "config_key") : null,
    old_config_keys: handlerManifest ? words(raw.old_config_keys) : [],
    aliases: handlerManifest ? words(raw.aliases) : [],
  };
}

function linkHandler(raw: Raw): PluginManifestLinkHandler {
  const id = localId(raw, "id", "invalid_plugin_link_handler_id", "invalid link handler id");
  const pattern = text(raw, "pattern", "invalid_plugin_link_handler_pattern", "link handler pattern is required");
  try {
    rustRegex(pattern);
  } catch (err) {
    throw new ApiFailure("invalid_plugin_link_handler_pattern", (err as Error).message);
  }
  return {
    id,
    title: text(raw, "title", "invalid_plugin_link_handler_title", "link handler title is required"),
    pattern,
    action: localId(raw, "action", "invalid_plugin_link_handler_action", "invalid link handler action"),
    platforms: platforms(raw.platforms),
  };
}

function rejectDuplicates(ids: string[], code: string, what: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) throw new ApiFailure(code, `duplicate ${what} id '${id}'`);
    seen.add(id);
  }
}

function minVersion(raw: Raw, handlerManifest: boolean): string {
  const handlerMin = optionalText(raw, "min_handler_version");
  const herdrMin = optionalText(raw, "min_herdr_version");
  if (handlerManifest && handlerMin) {
    const required = parseVersion(handlerMin);
    if (!required) throw new ApiFailure("invalid_plugin_min_handler_version", `plugin min_handler_version must be a semantic version like ${HANDLER_VERSION}`);
    if (newer(required, parseVersion(HANDLER_VERSION)!)) {
      throw new ApiFailure("plugin_requires_newer_handler", `plugin requires Handler ${handlerMin} or newer; current Handler is ${HANDLER_VERSION}`);
    }
    return herdrMin ?? "";
  }
  if (!herdrMin && handlerManifest) return "";
  if (!herdrMin) throw new ApiFailure("invalid_plugin_min_herdr_version", "plugin min_herdr_version is required");
  const required = parseVersion(herdrMin);
  if (!required) throw new ApiFailure("invalid_plugin_min_herdr_version", `plugin min_herdr_version must be a semantic version like ${HERDR_COMPAT_VERSION}`);
  if (newer(required, parseVersion(HERDR_COMPAT_VERSION)!)) {
    throw new ApiFailure("plugin_requires_newer_herdr", `plugin requires Herdr ${herdrMin} or newer; Handler matches Herdr ${HERDR_COMPAT_VERSION}`);
  }
  return required.join(".");
}

function aliasRows(value: unknown, pluginId: string): { value: string[]; warnings: string[] } {
  if (value === undefined) return { value: [], warnings: [] };
  if (!Array.isArray(value)) return { value: [], warnings: ["aliases must be a list of plugin ids"] };
  const kept = new Set<string>();
  const warnings: string[] = [];
  for (const item of value) {
    const id = typeof item === "string" ? normalizePluginId(item) : null;
    if (!id) warnings.push(`invalid alias ${JSON.stringify(item)}`);
    else if (id !== pluginId) kept.add(id);
  }
  return { value: [...kept], warnings };
}

function pluginAliasRows(value: unknown): { value: Record<string, string>; warnings: string[] } {
  if (value === undefined) return { value: {}, warnings: [] };
  if (!isTable(value)) return { value: {}, warnings: ["[plugin_aliases] must be a table of plugin ids"] };
  const kept: Record<string, string> = {};
  const warnings: string[] = [];
  for (const [from, to] of Object.entries(value)) {
    const old = normalizePluginId(from);
    const now = typeof to === "string" ? normalizePluginId(to) : null;
    if (old && now && old !== now) kept[old] = now;
    else warnings.push(`invalid plugin alias ${JSON.stringify(from)}`);
  }
  return { value: kept, warnings };
}

function toolRows(value: unknown): { value: string[]; warnings: string[] } {
  if (value === undefined) return { value: [], warnings: [] };
  if (!Array.isArray(value)) return { value: [], warnings: ["requires must be a list of command names"] };
  const usable = (item: unknown): item is string => typeof item === "string" && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(item);
  return { value: [...new Set(value.filter(usable))], warnings: value.filter((item) => !usable(item)).map((item) => `invalid required command ${JSON.stringify(item)}`) };
}

export function loadPluginManifest(path: string, enabled: boolean): InstalledPluginInfo {
  const manifestPath = resolveManifestPath(path);
  const handlerManifest = basename(manifestPath) !== HERDR_MANIFEST_FILE;
  let content: string;
  try {
    content = readFileSync(manifestPath, "utf8");
  } catch (err) {
    throw new ApiFailure("plugin_manifest_read_failed", (err as Error).message);
  }
  let raw: Raw;
  try {
    raw = parse(content) as Raw;
  } catch (err) {
    throw new ApiFailure("plugin_manifest_parse_failed", (err as Error).message);
  }
  const pluginId = normalizePluginId(requiredString(raw, "id"));
  if (!pluginId) throw new ApiFailure("invalid_plugin_id", "invalid plugin id");
  const actions = list(raw, "actions").map((a) => action(a, handlerManifest));
  rejectDuplicates(actions.map((a) => a.id), "duplicate_plugin_action_id", "action");
  actions.sort((a, b) => byText(a.id, b.id));
  const events = list(raw, "events").map((hook) => {
    const on = text(hook, "on", "invalid_plugin_event", "event name is required");
    return { on, platforms: platforms(hook.platforms), command: command(hook.command) };
  });
  events.sort((a, b) => byText(a.on, b.on) || byText(a.command.join("\u0000"), b.command.join("\u0000")));
  const panes = list(raw, "panes").map((p) => pane(p, handlerManifest));
  rejectDuplicates(panes.map((p) => p.id), "duplicate_plugin_pane_id", "pane");
  panes.sort((a, b) => byText(a.id, b.id));
  const linkHandlers = list(raw, "link_handlers").map(linkHandler);
  rejectDuplicates(linkHandlers.map((h) => h.id), "duplicate_plugin_link_handler_id", "link handler");
  for (const handler of linkHandlers) {
    if (!actions.some((a) => a.id === handler.action)) {
      throw new ApiFailure("invalid_plugin_link_handler_action", `link handler '${handler.id}' references unknown action '${handler.action}'`);
    }
  }
  const pluginPlatforms = platforms(raw.platforms);
  const extension = handlerManifest ? raw : {};
  const root = dirname(manifestPath);
  const aliases = aliasRows(extension.aliases, pluginId);
  const pluginAliases = pluginAliasRows(extension.plugin_aliases);
  const requires = toolRows(extension.requires);
  const app = appSection(extension.app, root);
  const methods = methodRows(extension.methods);
  const settings = settingRows(extension.settings);
  const config = checkedConfig(extension.config);
  const daemon = daemonSection(extension.daemon, root);
  const commands = commandRows(extension.commands, root);
  const configKeys = configKeyRows(extension.config_keys, actions);
  const additions = paneSection(extension.pane);
  const warnings = events.filter((hook) => !PLUGIN_HOOK_EVENT_NAMES.includes(hook.on)).map((hook) => `unknown event '${hook.on}'`);
  if (pluginPlatforms === null) warnings.push("manifest does not declare platforms; platform support unknown");
  for (const part of [aliases, pluginAliases, requires, app, methods, settings, config, daemon, commands, configKeys, additions]) warnings.push(...part.warnings);
  const plugin: InstalledPluginInfo = {
    plugin_id: pluginId,
    name: text(raw, "name", "invalid_plugin_name", "plugin name is required"),
    version: text(raw, "version", "invalid_plugin_version", "plugin version is required"),
    min_herdr_version: minVersion(raw, handlerManifest),
    description: optionalText(raw, "description"),
    manifest_path: manifestPath,
    plugin_root: root,
    enabled,
    platforms: pluginPlatforms,
    build: list(raw, "build").map((b) => ({ platforms: platforms(b.platforms), command: command(b.command) })),
    startup: list(raw, "startup").map((s) => ({ platforms: platforms(s.platforms), command: command(s.command) })),
    actions,
    events,
    panes,
    link_handlers: linkHandlers,
    aliases: aliases.value,
    plugin_aliases: pluginAliases.value,
    requires: requires.value,
    app: app.value,
    methods: methods.value,
    settings: settings.value,
    config: config.value,
    daemon: daemon.value,
    commands: commands.value,
    config_keys: configKeys.value,
    pane: additions.value,
    tables: Object.fromEntries(Object.entries(extension).filter(([key, value]) => typeof value === "object" && !MANIFEST_KEYS.has(key))),
    enabled_by_default: extension.enabled_by_default !== false,
    source: { kind: "local" },
    warnings,
  };
  return handlerManifest ? inOwnLanguage(plugin) : plugin;
}
