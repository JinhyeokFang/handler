import { tr } from "@handler/shared/i18n";
import { existsSync } from "node:fs";
import { isAbsolute, sep } from "node:path";
import { maskJson, maskText, SETTINGS_METHODS, type ClaudeOverview, type SettingsChange } from "@handler/shared";
import type { MethodHandler } from "../daemon.js";
import { reqStr } from "../methods/params.js";
import { ApiFailure } from "../state.js";
import { applyChanges, parseChanges, planChanges } from "./change.js";
import { claudeJsonPath, hashOf, isEditable, isListed, listDocs, listNestedDocs, MANAGED_MEMORY, parseSettings, readSettings, readText } from "./files.js";
import { reloadSessions, type SettingsPort } from "./live.js";
import { readSnippets, snippetsPath } from "./snippets.js";
import { installedPlugins, scanPlugins, scanSkills } from "./scan.js";

export type { SettingsPort } from "./live.js";

const SCOPES = ["user", "project", "local", "managed"] as const;

function cwdOf(params: Record<string, unknown>): string {
  const cwd = reqStr(params, "cwd");
  if (!isAbsolute(cwd)) throw new ApiFailure("invalid_request", "cwd must be an absolute path");
  return cwd;
}

function trustedFolders(claudeJson: Record<string, unknown>): { path: string; exists: boolean }[] {
  return Object.entries((claudeJson.projects ?? {}) as Record<string, { hasTrustDialogAccepted?: unknown } | null>)
    .filter(([, project]) => project?.hasTrustDialogAccepted === true)
    .map(([path]) => ({ path, exists: existsSync(path) }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

async function overview(port: SettingsPort, cwd: string): Promise<ClaudeOverview> {
  const errors: string[] = [];
  let claudeJson: Record<string, unknown> = {};
  try {
    claudeJson = parseSettings((await readText(claudeJsonPath())) ?? "");
  } catch (err) {
    errors.push(`${claudeJsonPath()}: ${(err as Error).message}`);
  }
  const settings = await Promise.all(SCOPES.map((scope) => readSettings(scope, cwd)));
  for (const file of settings) if (file.error) errors.push(`${file.path}: ${file.error}`);
  const plugins = await scanPlugins(cwd);
  const loaded = port.sessions().find((session) => session.cwd === cwd && session.skills.length > 0) ?? port.sessions().find((session) => session.skills.length > 0);
  const [docs, skills] = await Promise.all([listDocs(cwd), scanSkills(cwd, plugins.skills, loaded?.skills.filter((name) => !name.includes(":")) ?? [], claudeJson)]);
  return {
    type: "settings_overview",
    cwd,
    settings: settings.map((file) => ({ ...file, settings: maskJson(file.settings) as Record<string, unknown> })),
    docs,
    skills,
    plugins: plugins.plugins,
    plugin_hooks: plugins.hooks,
    claude_json: claudeJsonPath(),
    trusted: trustedFolders(claudeJson),
    snippets: snippetsPath(),
    errors,
  };
}

async function isReadable(path: string, cwd: string): Promise<boolean> {
  if (path === MANAGED_MEMORY || (await isEditable(path, cwd)) || (await isListed(path, cwd))) return true;
  if (!path.endsWith(".md") || path.split(sep).includes("..")) return false;
  return (await installedPlugins(cwd)).some((plugin) => plugin.path !== null && path.startsWith(plugin.path + sep));
}

async function reload(port: SettingsPort, changes: SettingsChange[], cwd: string): Promise<{ reloaded: number; waiting: number }> {
  const touches = (key: string) => changes.filter((change): change is Extract<SettingsChange, { kind: "settings" }> => change.kind === "settings" && change.ops.some((op) => op.path[0] === key));
  const target = (list: { scope: string }[]) => (list.some((change) => change.scope === "user") ? null : cwd);
  const plugins = touches("enabledPlugins");
  if (plugins.length > 0) return reloadSessions(port, target(plugins), "reloadPlugins");
  const overrides = touches("skillOverrides");
  const files = changes.some((change) => change.kind === "file" && /\/(skills|commands)\//.test(change.path));
  if (overrides.length > 0 || files) return reloadSessions(port, files ? null : target(overrides), "reloadSkills");
  return { reloaded: 0, waiting: 0 };
}

export function settingsMethods(port: SettingsPort): Record<string, MethodHandler> {
  return {
    [SETTINGS_METHODS.overview]: async (params) => ({ ...(await overview(port, cwdOf(params))) }),
    [SETTINGS_METHODS.nested]: async (params) => ({ type: "settings_nested", ...(await listNestedDocs(cwdOf(params))) }),
    [SETTINGS_METHODS.file]: async (params) => {
      const cwd = cwdOf(params);
      const path = reqStr(params, "path");
      if (!(await isReadable(path, cwd))) throw new ApiFailure("invalid_request", tr("settings.isnt_a_file_the_settings_screen_2", { path }));
      const content = await readText(path);
      return { type: "settings_file", path, exists: content !== null, writable: await isEditable(path, cwd), content: maskText(content ?? ""), hash: hashOf(content) };
    },
    [SETTINGS_METHODS.snippets]: async () => {
      try {
        return { type: "settings_snippets", path: snippetsPath(), snippets: await readSnippets() };
      } catch (err) {
        throw new ApiFailure("settings_invalid", `${snippetsPath()}: ${(err as Error).message}`);
      }
    },
    [SETTINGS_METHODS.preview]: async (params) => {
      const files = await planChanges(parseChanges(params.changes), cwdOf(params));
      return { type: "settings_preview", files: files.map((file) => file.preview) };
    },
    [SETTINGS_METHODS.apply]: async (params) => {
      const cwd = cwdOf(params);
      const changes = parseChanges(params.changes);
      const expect = params.expect;
      if (!expect || typeof expect !== "object") throw new ApiFailure("invalid_request", "expect must be an object");
      const files = await applyChanges(changes, expect as Record<string, string>, cwd);
      return { type: "settings_applied", paths: files.map((file) => file.path), ...(await reload(port, changes, cwd)) };
    },
  };
}
