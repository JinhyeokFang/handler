import { join } from "node:path";
import { language, messagesFor, readMessages, SPARE_LANGUAGE, type Messages } from "@handler/shared";
import type { InstalledPluginInfo } from "./types.js";

const MANIFEST_PREFIX = "manifest.";

function read(root: string): Messages {
  const folder = join(root, "locales");
  return messagesFor({ ...readMessages(folder, SPARE_LANGUAGE), ...readMessages(folder, language()) });
}

export function pluginMessages(root: string): Messages {
  return Object.fromEntries(Object.entries(read(root)).filter(([key]) => !key.startsWith(MANIFEST_PREFIX)));
}

export function inOwnLanguage(plugin: InstalledPluginInfo): InstalledPluginInfo {
  const messages = read(plugin.plugin_root);
  const own = (key: string): string | undefined => messages[`${MANIFEST_PREFIX}${key}`];
  const titled = <T extends { id: string; title: string; description?: string | null }>(kind: string, row: T): T => ({
    ...row,
    title: own(`${kind}.${row.id}.title`) ?? row.title,
    ...(row.description === undefined ? {} : { description: own(`${kind}.${row.id}.description`) ?? row.description }),
  });
  return {
    ...plugin,
    name: own("name") ?? plugin.name,
    description: own("description") ?? plugin.description,
    actions: plugin.actions.map((row) => titled("actions", row)),
    panes: plugin.panes.map((row) => titled("panes", row)),
    link_handlers: plugin.link_handlers.map((row) => titled("link_handlers", row)),
    settings: (plugin.settings ?? []).map((row) => ({
      ...row,
      title: own(`settings.${row.key}.title`) ?? row.title,
      description: own(`settings.${row.key}.description`) ?? row.description,
      options: row.options.map((option) => ({ ...option, label: own(`settings.${row.key}.options.${option.value}`) ?? option.label })),
    })),
  };
}
