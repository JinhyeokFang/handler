import { existsSync } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { maskJson, type ClaudeMcpServer, type ClaudePlugin, type ClaudePluginHook, type ClaudeSettingsFile, type ClaudeSkill } from "@handler/shared";
import { claudeDir, claudeJsonPath, readJson, readText } from "./files.js";
import { frontmatter } from "./frontmatter.js";

type Json = Record<string, unknown>;

function object(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

interface SkillRoot {
  source: ClaudeSkill["source"];
  plugin: string | null;
  prefix: string;
  dir: string;
}

async function skillAt(root: SkillRoot, kind: ClaudeSkill["kind"], name: string, path: string): Promise<ClaudeSkill | null> {
  const content = await readText(path).catch(() => null);
  if (content === null) return null;
  const meta = frontmatter(content);
  const real = await realpath(path).catch(() => path);
  return {
    name: `${root.prefix}${name}`,
    kind,
    source: root.source,
    plugin: root.plugin,
    description: meta.description || null,
    path,
    real_path: real === path ? null : real,
    writable: root.source !== "plugin",
    model_invocable: meta["disable-model-invocation"] !== "true",
    used_count: null,
    used_at: null,
  };
}

async function skillsIn(root: SkillRoot): Promise<ClaudeSkill[]> {
  const found: (ClaudeSkill | null)[] = [];
  for (const entry of await readdir(join(root.dir, "skills")).catch(() => [] as string[])) {
    found.push(await skillAt(root, "skill", entry, join(root.dir, "skills", entry, "SKILL.md")));
  }
  for (const entry of await readdir(join(root.dir, "commands")).catch(() => [] as string[])) {
    if (entry.endsWith(".md")) found.push(await skillAt(root, "command", entry.slice(0, -3), join(root.dir, "commands", entry)));
  }
  return found.filter((skill): skill is ClaudeSkill => skill !== null);
}

interface InstalledPlugin {
  key: string;
  name: string;
  path: string | null;
  version: string | null;
  scope: string | null;
  updated: string | null;
  manifest: Json;
}

export async function installedPlugins(cwd: string): Promise<InstalledPlugin[]> {
  const registry = object((await readJson(join(claudeDir(), "plugins", "installed_plugins.json")))?.plugins);
  const out: InstalledPlugin[] = [];
  for (const [key, value] of Object.entries(registry)) {
    const entries = (Array.isArray(value) ? value : [value]).map(object);
    const entry = entries.find((item) => item.projectPath === cwd) ?? entries.find((item) => item.scope === "user") ?? entries[0];
    if (!entry) continue;
    const path = text(entry.installPath);
    const manifest = path ? ((await readJson(join(path, ".claude-plugin", "plugin.json"))) ?? {}) : {};
    out.push({ key, name: text(manifest.name) ?? key.split("@")[0]!, path, version: text(entry.version), scope: text(entry.scope), updated: text(entry.lastUpdated), manifest });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

async function pluginHooks(plugin: InstalledPlugin): Promise<ClaudePluginHook[]> {
  if (!plugin.path) return [];
  const out: ClaudePluginHook[] = [];
  const read = (path: string, source: Json) => {
    for (const [event, groups] of Object.entries(source)) {
      for (const group of Array.isArray(groups) ? groups.map(object) : []) {
        for (const hook of Array.isArray(group.hooks) ? group.hooks.map(object) : []) {
          out.push({ plugin: plugin.key, path, event, matcher: text(group.matcher) ?? "", hook: maskJson(hook) as Json });
        }
      }
    }
  };
  const standard = join(plugin.path, "hooks", "hooks.json");
  read(standard, object((await readJson(standard))?.hooks));
  const declared = plugin.manifest.hooks;
  if (typeof declared === "string") {
    const path = join(plugin.path, declared);
    if (path !== standard) read(path, object((await readJson(path))?.hooks));
  } else if (declared) read(join(plugin.path, ".claude-plugin", "plugin.json"), object(object(declared).hooks ?? declared));
  return out;
}

async function pluginServers(plugin: InstalledPlugin): Promise<{ path: string; servers: Json }> {
  if (!plugin.path) return { path: "", servers: {} };
  const file = join(plugin.path, ".mcp.json");
  const raw = await readJson(file);
  const manifestPath = join(plugin.path, ".claude-plugin", "plugin.json");
  const declared = plugin.manifest.mcpServers;
  if (typeof declared === "string") {
    const path = join(plugin.path, declared);
    const other = await readJson(path);
    return { path, servers: object(other?.mcpServers ?? other) };
  }
  if (declared) return { path: manifestPath, servers: object(declared) };
  return { path: file, servers: object(raw?.mcpServers ?? raw) };
}

export interface PluginScan {
  plugins: ClaudePlugin[];
  hooks: ClaudePluginHook[];
  skills: ClaudeSkill[];
  servers: { plugin: string; name: string; path: string; config: Json }[];
}

export async function scanPlugins(cwd: string): Promise<PluginScan> {
  const scans = await Promise.all(
    (await installedPlugins(cwd)).map(async (plugin) => {
      const skills = plugin.path ? await skillsIn({ source: "plugin", plugin: plugin.key, prefix: `${plugin.name}:`, dir: plugin.path }) : [];
      const hooks = await pluginHooks(plugin);
      const servers = await pluginServers(plugin);
      const agents = plugin.path ? (await readdir(join(plugin.path, "agents")).catch(() => [] as string[])).filter((name) => name.endsWith(".md")).length : 0;
      const info: ClaudePlugin = {
        key: plugin.key,
        version: plugin.version,
        scope: plugin.scope,
        path: plugin.path,
        description: text(plugin.manifest.description),
        updated_at: plugin.updated,
        skills: skills.length,
        hooks: hooks.length,
        mcp: Object.keys(servers.servers).length,
        agents,
      };
      return { info, skills, hooks, servers: Object.entries(servers.servers).map(([name, config]) => ({ plugin: plugin.key, name: `plugin:${plugin.name}:${name}`, path: servers.path, config: object(config) })) };
    }),
  );
  return { plugins: scans.map((s) => s.info), hooks: scans.flatMap((s) => s.hooks), skills: scans.flatMap((s) => s.skills), servers: scans.flatMap((s) => s.servers) };
}

function usageOf(claudeJson: Json, name: string): { count: number | null; at: number | null } {
  const entry = object(object(claudeJson.skillUsage)[name]);
  const at = typeof entry.lastUsedAt === "number" ? entry.lastUsedAt : typeof entry.lastUsedAt === "string" ? Date.parse(entry.lastUsedAt) : NaN;
  return { count: typeof entry.usageCount === "number" ? entry.usageCount : null, at: Number.isFinite(at) ? at : null };
}

export async function scanSkills(cwd: string, plugins: ClaudeSkill[], loaded: string[], claudeJson: Json): Promise<ClaudeSkill[]> {
  const skills = await skillsIn({ source: "user", plugin: null, prefix: "", dir: claudeDir() });
  if (cwd !== homedir()) skills.push(...(await skillsIn({ source: "project", plugin: null, prefix: "", dir: join(cwd, ".claude") })));
  skills.push(...plugins);
  const names = new Set(skills.map((skill) => skill.name));
  for (const name of loaded) {
    if (names.has(name)) continue;
    skills.push({ name, kind: "skill", source: "bundled", plugin: null, description: null, path: null, real_path: null, writable: false, model_invocable: true, used_count: null, used_at: null });
  }
  return skills
    .map((skill) => {
      const usage = usageOf(claudeJson, skill.name);
      return { ...skill, used_count: usage.count, used_at: usage.at };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function projectEntry(claudeJson: Json, cwd: string): Json {
  const projects = object(claudeJson.projects);
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (Object.hasOwn(projects, dir)) return object(projects[dir]);
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) return {};
  }
}

export async function scanPluginServers(cwd: string): Promise<PluginScan["servers"]> {
  const found = await Promise.all((await installedPlugins(cwd)).map(async (plugin) => ({ plugin, ...(await pluginServers(plugin)) })));
  return found.flatMap(({ plugin, path, servers }) => Object.entries(servers).map(([name, config]) => ({ plugin: plugin.key, name: `plugin:${plugin.name}:${name}`, path, config: object(config) })));
}

export function deniedRules(settings: ClaudeSettingsFile[]): Json[] {
  return settings.flatMap(({ settings: { deniedMcpServers } }) => (Array.isArray(deniedMcpServers) ? deniedMcpServers.map(object) : []));
}

export function isDenied(rules: Json[], name: string, config: Json): boolean {
  return rules.some((rule) => {
    if (typeof rule.serverName === "string") return rule.serverName === name;
    if (typeof rule.serverUrl === "string") return typeof config.url === "string" && new RegExp(`^${rule.serverUrl.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`).test(config.url);
    if (Array.isArray(rule.serverCommand)) return JSON.stringify(rule.serverCommand) === JSON.stringify([config.command, ...(Array.isArray(config.args) ? config.args : [])]);
    return false;
  });
}

export async function scanMcp(cwd: string, claudeJson: Json, settings: ClaudeSettingsFile[], plugins: PluginScan["servers"], claudeJsonFile = claudeJsonPath()): Promise<ClaudeMcpServer[]> {
  const project = projectEntry(claudeJson, cwd);
  const disabled = new Set(strings(project.disabledMcpServers));
  const approved = new Set(settings.flatMap((file) => strings(file.settings.enabledMcpjsonServers)));
  const rejected = new Set(settings.flatMap((file) => strings(file.settings.disabledMcpjsonServers)));
  for (const name of strings(project.enabledMcpjsonServers)) approved.add(name);
  for (const name of strings(project.disabledMcpjsonServers)) rejected.add(name);
  const all = settings.some((file) => file.settings.enableAllProjectMcpServers === true);
  const rules = deniedRules(settings);
  const out: ClaudeMcpServer[] = [];
  const add = (source: ClaudeMcpServer["source"], path: string, servers: Json) => {
    for (const [name, config] of Object.entries(servers)) {
      const approval = source !== "project" ? null : rejected.has(name) ? "rejected" : all || approved.has(name) ? "approved" : "pending";
      out.push({ name, source, path, config: maskJson(object(config)) as Json, disabled_here: disabled.has(name), denied: isDenied(rules, name, object(config)), approval });
    }
  };
  add("local", claudeJsonFile, object(project.mcpServers));
  const projectFile = join(cwd, ".mcp.json");
  add("project", projectFile, object((await readJson(projectFile))?.mcpServers));
  add("user", claudeJsonFile, object(claudeJson.mcpServers));
  for (const server of plugins) add("plugin", server.path, { [server.name]: server.config });
  return out;
}
