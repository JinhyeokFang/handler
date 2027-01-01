import { hasTool } from "@handler/shared";
import type { InstalledPluginInfo } from "./types.js";

export function missingTools(plugin: InstalledPluginInfo, path = process.env.PATH ?? ""): string[] {
  return plugin.requires.filter((tool) => !hasTool(tool, { ...process.env, PATH: path }));
}
