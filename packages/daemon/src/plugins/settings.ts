import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginSettingValue } from "@handler/shared/plugin-api";
import { ApiFailure } from "../state.js";
import { isTable, settingFits } from "./extension.js";
import { pluginConfigDir } from "./paths.js";
import type { InstalledPluginInfo } from "./types.js";

function settingsPath(pluginId: string): string {
  return join(pluginConfigDir(pluginId), "settings.json");
}

function saved(pluginId: string): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(settingsPath(pluginId), "utf8");
  } catch {
    return {};
  }
  try {
    const value = JSON.parse(text) as unknown;
    if (isTable(value)) return value;
  } catch (err) {
    throw new ApiFailure("plugin_settings_unreadable", `${settingsPath(pluginId)}: ${(err as Error).message}`);
  }
  throw new ApiFailure("plugin_settings_unreadable", `${settingsPath(pluginId)} must be a JSON object`);
}

export function pluginSettings(plugin: InstalledPluginInfo): Record<string, PluginSettingValue> {
  let values: Record<string, unknown> = {};
  if (plugin.settings.length > 0) {
    try {
      values = saved(plugin.plugin_id);
    } catch (err) {
      console.error(`plugin settings: ${(err as Error).message}`);
    }
  }
  return Object.fromEntries(plugin.settings.map((setting) => [setting.key, settingFits(setting, values[setting.key]) ? (values[setting.key] as PluginSettingValue) : setting.default]));
}

export function savePluginSetting(plugin: InstalledPluginInfo, key: string, value: unknown): void {
  const setting = plugin.settings.find((row) => row.key === key);
  if (!setting) throw new ApiFailure("plugin_setting_not_found", `plugin ${plugin.plugin_id} has no setting '${key}'`);
  if (value !== null && !settingFits(setting, value)) throw new ApiFailure("invalid_plugin_setting", `'${key}' does not fit type ${setting.type}`);
  const values = saved(plugin.plugin_id);
  if (value === null) delete values[key];
  else values[key] = value;
  const path = settingsPath(plugin.plugin_id);
  mkdirSync(pluginConfigDir(plugin.plugin_id), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}
