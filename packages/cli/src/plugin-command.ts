import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { configDir, configSection, loadConfig, sessionDataDir } from "@handler/shared";
import type { CliModule } from "@handler/shared/plugin-daemon";
import { join } from "node:path";
import { err, out, sendRequest } from "./common.js";
import { expandDeclaredOptions, printRequestedHelp } from "./help.js";

interface Installed {
  plugin_id: string;
  plugin_root: string;
  enabled: boolean;
  commands: { name: string; script: string; help: string; help_file: string | null }[];
}

async function installed(): Promise<Installed[]> {
  const { loadRegistry, manifestAvailable } = await import("@handler/daemon/plugins/registry");
  try {
    return [...loadRegistry().values()].filter((plugin) => plugin.enabled && manifestAvailable(plugin)).sort((a, b) => a.plugin_id.localeCompare(b.plugin_id));
  } catch (error) {
    err(`plugins.json: ${(error as Error).message}`);
    return [];
  }
}

export async function pluginCommands(): Promise<{ name: string; help: string }[]> {
  return (await installed()).flatMap((plugin) => plugin.commands).filter(({ name }, index, all) => all.findIndex((other) => other.name === name) === index);
}

export async function runCommandOfPlugin(name: string, args: string[]): Promise<number | null> {
  const plugin = (await installed()).find(({ commands }) => commands.some((command) => command.name === name));
  if (!plugin) return null;
  const { pluginConfigDir, pluginStateDir } = await import("@handler/daemon/plugins/paths");
  const { script, help_file: helpFile } = plugin.commands.find((command) => command.name === name)!;
  const help = helpFile ? (JSON.parse(readFileSync(join(plugin.plugin_root, helpFile), "utf8")) as Record<string, string>) : {};
  if (printRequestedHelp([name, ...args], help)) return 0;
  const code = (await import(pathToFileURL(join(plugin.plugin_root, script)).href)) as Partial<CliModule>;
  if (typeof code.run !== "function") throw new Error(`${script} of plugin ${plugin.plugin_id} has no run function`);
  const { config } = loadConfig();
  return code.run(expandDeclaredOptions([name, ...args], help).slice(1), {
    root: plugin.plugin_root,
    paths: { config: pluginConfigDir(plugin.plugin_id), state: pluginStateDir(plugin.plugin_id), session: sessionDataDir(), handlerConfig: configDir() },
    config: () => config,
    section: <T extends object>(section: string) => configSection(config, section) as T,
    request: async <T>(method: string, params: Record<string, unknown> = {}) => {
      const response = await sendRequest(`cli:${name}`, method, params);
      const error = response.error as { code: string; message: string } | undefined;
      if (error) throw Object.assign(new Error(error.message), { code: error.code });
      return response.result as T;
    },
    out,
    err,
  });
}
