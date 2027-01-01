import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { stateHome, configDir, os, readEnv, type Program } from "@handler/shared";

const COMPONENT_MAX_CHARS = 120;
const WINDOWS_RESERVED = new Set(["con", "prn", "aux", "nul", ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`), ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`)]);

export function stateDir(): string {
  const override = readEnv("STATE_DIR");
  if (override) return override;
  const config = readEnv("CONFIG_DIR");
  if (config) return join(config, "state");
  return stateHome();
}

export function managedPluginsDir(): string {
  return join(configDir(), "plugins");
}

export function replacedPluginsDir(): string {
  return join(stateDir(), "replaced-plugins");
}

export function registryPath(): string {
  return join(configDir(), "plugins.json");
}

export function pluginPathComponent(value: string): string {
  let component = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const ch = String.fromCharCode(byte);
    if ((byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39) || ch === "." || ch === "_" || ch === "-") component += ch;
    else component += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  if (component.endsWith(".")) component = `${component.slice(0, -1)}%2E`;
  if (component.length === 0) return "%plugin";
  const stem = component.split(".")[0]!.toLowerCase();
  if (WINDOWS_RESERVED.has(stem)) component = `%${component}`;
  if (component.length > COMPONENT_MAX_CHARS) {
    const hash = pluginHash(value);
    component = `${component.slice(0, COMPONENT_MAX_CHARS - hash.length - 1)}-${hash}`;
  }
  return component;
}

function pluginHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

export function managedPathComponent(value: string): string {
  const dashed = [...value].map((ch) => (/[A-Za-z0-9._-]/.test(ch) ? ch : "-")).join("").replace(/-{2,}/g, "-");
  const slug = dashed.replace(/^[-_.]+|[-_.]+$/g, "").slice(0, 80) || "plugin";
  const safe = WINDOWS_RESERVED.has(slug.split(".")[0]!.toLowerCase()) ? slug.replaceAll(".", "-") : slug;
  return `${safe}-${pluginHash(value)}`;
}

export function installationsDir(): string {
  return join(managedPluginsDir(), "github-installations");
}

export function pluginConfigDir(pluginId: string): string {
  return join(managedPluginsDir(), "config", pluginPathComponent(pluginId));
}

export function pluginStateDir(pluginId: string): string {
  return join(stateDir(), "plugins", pluginPathComponent(pluginId));
}

export function ensurePluginUserDirs(pluginId: string): void {
  mkdirSync(pluginConfigDir(pluginId), { recursive: true });
  mkdirSync(pluginStateDir(pluginId), { recursive: true });
}

export function programIn(folder: string, program: string): string {
  return /[\\/]/.test(program) && !isAbsolute(program) ? join(folder, program) : program;
}

export function pluginProgram(root: string, [file, ...args]: string[], env: NodeJS.ProcessEnv): Program {
  return os.program(programIn(root, file!), args, env);
}
