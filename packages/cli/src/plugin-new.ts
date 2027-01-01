import { tr } from "@handler/shared/i18n";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse } from "smol-toml";
import { parseTheme } from "@handler/shared/theme-file";
import { kindFiles, type PluginFiles, type PluginKind } from "./plugin-kinds.js";
import { HERDR_MANIFEST_FILE, os } from "@handler/shared";

const TOP_KEYS = ["id", "name", "version", "description", "platforms", "min_herdr_version", "min_handler_version", "pane", "aliases", "plugin_aliases", "requires", "enabled_by_default", "app", "daemon", "commands", "config_keys", "methods", "settings", "config", "actions", "events", "panes", "link_handlers", "startup", "build"];

const manifest = (id: string) => `id = "${id}"
name = "${id}"
version = "0.1.0"
description = "${tr("plugins.sample_description")}"
platforms = ["macos", "linux"]
requires = ["python3"]

[app]
script = "app.js"
style = "style.css"

[[actions]]
id = "open"
title = "${tr("plugins.sample_open")}"

[[methods]]
id = "greet"
command = ["python3", "-I", "greet.py"]
timeout_ms = 5000

[[settings]]
key = "greeting"
title = "${tr("plugins.sample_greeting")}"
type = "string"
default = "${tr("plugins.sample_hello")}"
`;

const appScript = () => `export function activate(api) {
  const { h, errorText } = api.ui;

  api.registerScreen({
    id: "main",
    title: "${tr("plugins.sample_greeting")}",
    icon: "bolt",
    create() {
      const answer = h("p", { class: "greet-answer" });

      async function load() {
        try {
          const { text } = await api.call("greet", { hour: new Date().getHours() });
          answer.textContent = text;
        } catch (error) {
          answer.textContent = errorText(error);
        }
      }

      const off = api.settings.onChange(load);
      const element = h(
        "div",
        { class: "plugin-page" },
        h("header", { class: "plugin-page-head" }, h("h1", {}, "${tr("plugins.sample_greeting")}")),
        h("div", { class: "plugin-page-body" }, answer, h("button", { class: "plugin-button", type: "button", onclick: load }, "${tr("plugins.sample_again")}")),
      );
      return { element, opened: load, dispose: off };
    },
  });

  api.registerAction("open", () => api.ui.openScreen("main"));
}
`;

const STYLE = `.greet-answer {
  margin: 0 0 12px;
  font-size: 20px;
}
`;

const method = () => `import json
import os
import sys

params = json.load(sys.stdin)
settings = json.loads(os.environ["HANDLER_PLUGIN_SETTINGS_JSON"])
json.dump({"text": f"{settings['greeting']}. ${tr("plugins.sample_hour", { hour: "{params['hour']}" })}"}, sys.stdout, ensure_ascii=False)
`;

const screenFiles = (id: string): PluginFiles => ({ "handler-plugin.toml": manifest(id), "app.js": appScript(), "style.css": STYLE, "greet.py": method() });

export function createPlugin(id: string, folder: string, kind: PluginKind = "screen"): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(id)) throw new Error(`invalid plugin id: ${id} (letters, digits, dot, underscore or hyphen)`);
  if (existsSync(folder)) throw new Error(`already exists: ${folder}`);
  mkdirSync(folder, { recursive: true });
  for (const [name, content] of Object.entries(kind === "screen" ? screenFiles(id) : kindFiles(kind, id))) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
  return folder;
}

export interface CheckedPlugin {
  manifest_path: string;
  plugin_root: string;
  warnings?: string[];
  [key: string]: unknown;
}

interface Command {
  id?: string;
  on?: string;
  command?: string[];
}

function runs(program: string, root: string): boolean {
  return os.findProgram(/[\\/]/.test(program) ? resolve(root, program) : program) !== null;
}

export function checkPlugin(plugin: CheckedPlugin, tables: string[] = []): { counts: [string, number][]; problems: string[] } {
  const rows = (key: string) => (plugin[key] as Command[] | undefined) ?? [];
  const problems = [...(plugin.warnings ?? [])];
  if (!plugin.manifest_path.endsWith(HERDR_MANIFEST_FILE)) {
    for (const key of Object.keys(parse(readFileSync(plugin.manifest_path, "utf8")))) if (!TOP_KEYS.includes(key) && !tables.includes(key)) problems.push(`unknown key '${key}'`);
  }
  for (const [kind, key] of [["method", "methods"], ["action", "actions"], ["pane", "panes"], ["event", "events"], ["startup", "startup"], ["build", "build"]] as const) {
    for (const row of rows(key)) {
      const program = row.command?.[0];
      if (program && !runs(program, plugin.plugin_root)) problems.push(`${[kind, row.id ?? row.on].filter(Boolean).join(" ")}: command '${program}' was not found`);
    }
  }
  const theme = join(plugin.plugin_root, "theme.toml");
  const themed = existsSync(theme);
  if (themed) for (const { line, text } of parseTheme(readFileSync(theme, "utf8"), (file) => file, (file) => existsSync(join(plugin.plugin_root, file))).problems) problems.push(`theme.toml${line === null ? "" : ` line ${line}`}: ${text}`);
  const app = plugin.app as { script: string } | null | undefined;
  if (app && !/export\s+(?:(?:async\s+)?function|const|let|var)\s+activate\b|export\s*\{[^}]*\bactivate\b[^}]*\}/.test(readFileSync(join(plugin.plugin_root, app.script), "utf8"))) problems.push(`[app] script '${app.script}' does not export activate`);
  return {
    counts: [["app script", app ? 1 : 0], ["theme", themed ? 1 : 0], ["daemon script", plugin.daemon ? 1 : 0], ...["commands", "config_keys", "actions", "methods", "settings", "panes", "link_handlers", "events", "startup", "build"].map((key): [string, number] => [key.replace("_", " "), rows(key).length]), ["config sections", Object.keys((plugin.config as object | undefined) ?? {}).length]],
    problems,
  };
}
