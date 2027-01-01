import { language, os, useLanguage, type PluginPaneBadge, type PluginPaneInfo, type PluginPanePlacement, type PopupSize, type ResponseResult } from "@handler/shared";
import type { Daemon, MethodHandler, Params } from "../daemon.js";
import { onOptions, options } from "../options.js";
import { ApiFailure } from "../state.js";
import { adoptAliases, aliasTable, linkAliasFolders } from "./aliases.js";
import { appEntries, PluginFolders } from "./app-files.js";
import { forgetBundled, installBundledPlugins } from "./bundled.js";
import { writePluginConfigKeys, writePluginDefaults, writePluginTexts } from "./config-layer.js";
import { adoptCoreParts, isCorePart } from "./core-parts.js";
import { DaemonModules } from "./modules.js";
import { contextForPane, contextForWorkspace, currentContext, deepWithoutNulls, mergeContext, withoutNulls } from "./context.js";
import { checkedSource, cleanInstallations } from "./installations.js";
import { readPaneLink, type PaneLink } from "./links.js";
import { currentPlatform, loadPluginManifest, normalizeActionId, normalizePluginId, platformSupported } from "./manifest.js";
import { setPaneAdditions } from "./pane-additions.js";
import { ensurePluginUserDirs, programIn } from "./paths.js";
import { PopupManager } from "./popup.js";
import { loadRegistry, manifestAvailable, updateRegistry } from "./registry.js";
import { PluginRuntime, requireProgram } from "./runtime.js";
import { rustRegex } from "./rust-regex.js";
import { pluginSettings, savePluginSetting } from "./settings.js";
import { missingTools } from "./tools.js";
import { WindowActions } from "./window-actions.js";
import type { InstalledPluginInfo, PluginActionInfo, PluginInvocationContext, PluginManifestAction, PluginManifestPane, PluginSourceInfo } from "./types.js";

const PLACEMENTS: PluginPanePlacement[] = ["overlay", "popup", "split", "tab", "zoomed"];

interface PluginHost {
  runtime: PluginRuntime;
  popups: PopupManager;
  folders: PluginFolders;
  modules: DaemonModules;
  windowActions: WindowActions;
}

const hosts = new WeakMap<Daemon, PluginHost>();

function str(params: Params, key: string): string {
  const value = params[key];
  if (value === undefined || value === null) throw new ApiFailure("invalid_request", `invalid request: missing field \`${key}\``);
  if (typeof value !== "string") throw new ApiFailure("invalid_request", `invalid request: invalid type for \`${key}\`, expected a string`);
  return value;
}

function optStr(params: Params, key: string): string | null {
  const value = params[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new ApiFailure("invalid_request", `invalid request: invalid type for \`${key}\`, expected a string`);
  return value;
}

function optCount(params: Params, key: string): number | null {
  const value = params[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new ApiFailure("invalid_request", `invalid request: invalid type for \`${key}\`, expected a number`);
  return value;
}

function count(params: Params, key: string): number {
  const value = optCount(params, key);
  if (value === null) throw new ApiFailure("invalid_request", `invalid request: missing field \`${key}\``);
  return value;
}

function optSize(params: Params, key: string): PopupSize | null {
  const value = params[key];
  if (value === undefined || value === null) return null;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^(100|[1-9][0-9]?)%$/.test(value)) return value;
  throw new ApiFailure("invalid_request", `invalid request: invalid popup size for \`${key}\``);
}

function stringMap(params: Params, key: string): Record<string, string> {
  const value = params[key];
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new ApiFailure("invalid_request", `invalid request: invalid type for \`${key}\`, expected a map`);
  const out: Record<string, string> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw !== "string") throw new ApiFailure("invalid_request", `invalid request: invalid type for \`${key}\`, expected a map of strings`);
    out[name] = raw;
  }
  return out;
}

function pluginIdParam(params: Params, key = "plugin_id"): string {
  const id = normalizePluginId(str(params, key));
  if (!id) {
    throw new ApiFailure(
      "invalid_plugin_id",
      "plugin id must be non-empty, <= 120 characters, and contain only ASCII letters, digits, colon, dot, underscore, or hyphen",
    );
  }
  return id;
}

function optionalPluginId(params: Params): string | null {
  return params.plugin_id === undefined || params.plugin_id === null ? null : pluginIdParam(params);
}

function requireTools(plugin: InstalledPluginInfo): void {
  const missing = missingTools(plugin);
  if (missing.length > 0) throw new ApiFailure("plugin_tool_missing", `plugin ${plugin.plugin_id} needs ${missing.join(", ")} on PATH`);
}

function requirePlatform(own: PluginManifestAction["platforms"], plugin: InstalledPluginInfo, subject: string): void {
  if (!platformSupported(own, plugin.platforms)) throw new ApiFailure("platform_unsupported", `${subject} does not support the current platform (${currentPlatform()})`);
}

function launchEnv(params: Params): Record<string, string> {
  const env = stringMap(params, "env");
  for (const [key, value] of Object.entries(env)) {
    if (key.length === 0) throw new ApiFailure("invalid_env", "env key must not be empty");
    if (key.includes("=")) throw new ApiFailure("invalid_env", `env key ${key} must not contain '='`);
    if (key.includes("\0")) throw new ApiFailure("invalid_env", "env key must not contain NUL bytes");
    if (value.includes("\0")) throw new ApiFailure("invalid_env", `env value for ${key} must not contain NUL bytes`);
  }
  return env;
}

function actionInfo(plugin: InstalledPluginInfo, action: PluginManifestAction): PluginActionInfo {
  return withoutNulls({
    plugin_id: plugin.plugin_id,
    action_id: action.id,
    title: action.title,
    description: action.description ?? null,
    contexts: action.contexts,
    platforms: action.platforms ?? plugin.platforms ?? null,
    command: action.command,
    key: action.key ?? null,
  });
}

function findAction(runtime: PluginRuntime, pluginId: string | null, actionId: string): { plugin: InstalledPluginInfo; action: PluginManifestAction } {
  if (pluginId) {
    const local = normalizeActionId(actionId);
    if (!local) throw new ApiFailure("invalid_plugin_action_id", "invalid action id");
    const plugin = runtime.plugin(pluginId);
    if (!manifestAvailable(plugin)) throw new ApiFailure("plugin_manifest_unavailable", `plugin ${plugin.plugin_id} manifest is unavailable`);
    const action = plugin.actions.find((a) => a.id === local);
    if (!action) throw new ApiFailure("plugin_action_not_found", "plugin action not found");
    return { plugin, action };
  }
  const wanted = runtime.resolveAction(actionId.trim());
  const matches: { plugin: InstalledPluginInfo; action: PluginManifestAction }[] = [];
  for (const plugin of runtime.installed().values()) {
    if (!manifestAvailable(plugin)) continue;
    for (const action of plugin.actions) {
      if (action.id === wanted || `${plugin.plugin_id}.${action.id}` === wanted) matches.push({ plugin, action });
    }
  }
  if (matches.length === 0) throw new ApiFailure("plugin_action_not_found", "plugin action not found");
  if (matches.length > 1) throw new ApiFailure("ambiguous_plugin_action", "plugin action id matches more than one action; include plugin_id");
  return matches[0]!;
}

function requireRunnable(plugin: InstalledPluginInfo, action: PluginManifestAction): void {
  if (!plugin.enabled) throw new ApiFailure("plugin_disabled", `plugin ${plugin.plugin_id} is disabled`);
  requireTools(plugin);
  requirePlatform(action.platforms, plugin, `action '${plugin.plugin_id}.${action.id}'`);
}

function invokeAction(host: PluginHost, plugin: InstalledPluginInfo, action: PluginManifestAction, context: PluginInvocationContext) {
  requireRunnable(plugin, action);
  if (action.command.length === 0) throw new ApiFailure("plugin_action_needs_app", `action '${plugin.plugin_id}.${action.id}' runs only in the Handler window`);
  return host.runtime.start({ plugin, command: action.command, context, actionId: action.id });
}

function findLinkHandler(runtime: PluginRuntime, url: string) {
  const plugins = [...runtime.installed().values()].filter((p) => p.enabled && manifestAvailable(p) && missingTools(p).length === 0).sort((a, b) => a.plugin_id.localeCompare(b.plugin_id));
  for (const plugin of plugins) {
    for (const handler of plugin.link_handlers) {
      if (!platformSupported(handler.platforms, plugin.platforms)) continue;
      const action = plugin.actions.find((a) => a.id === handler.action);
      if (!action || !platformSupported(action.platforms, plugin.platforms)) continue;
      let regex: RegExp;
      try {
        regex = rustRegex(handler.pattern);
      } catch {
        continue;
      }
      if (regex.test(url)) return { plugin, handler, action };
    }
  }
  return null;
}

const KEPT_BYTES = 512 * 1024;
const KEPT_TITLE = 200;
const BADGE_TEXT = 20;
const TONES = ["plain", "warning", "danger"] as const;

function badgeOf(given: unknown): PluginPaneBadge | undefined {
  if (!given || typeof given !== "object") return undefined;
  const { text, tone } = given as Record<string, unknown>;
  if (typeof text !== "string" || !text.trim()) return undefined;
  return { text: text.trim().slice(0, BADGE_TEXT), tone: TONES.find((one) => one === tone) ?? "plain" };
}

function pluginPaneResult(daemon: Daemon, paneId: string, type: string): ResponseResult {
  const pane = daemon.state.panes.get(paneId);
  if (!pane?.plugin || pane.popupId) throw new ApiFailure("plugin_pane_not_found", "plugin pane not found");
  return { type, plugin_pane: { plugin_id: pane.plugin.plugin_id, entrypoint: pane.plugin.entrypoint_id, pane: daemon.paneInfo(pane) } };
}

async function linkTarget(daemon: Daemon, params: Params, operation: string): Promise<PaneLink & { paneId: string }> {
  const paneId = str(params, "pane_id");
  const given = optStr(params, "url");
  if (given) {
    daemon.state.pane(paneId);
    return { paneId, url: given, regions: [] };
  }
  const point = { paneId, row: count(params, "viewport_row"), col: count(params, "col"), contentRevision: optCount(params, "content_revision"), offsetFromBottom: optCount(params, "offset_from_bottom") };
  return { paneId, ...(await readPaneLink(daemon, point, operation)) };
}

function holdForPane(daemon: Daemon, host: PluginHost, plugin: InstalledPluginInfo, paneId: string): void {
  void daemon.terminals.get(paneId)?.startedPid().then((pid) => host.runtime.hold(plugin, pid));
}

async function openTerminalPane(daemon: Daemon, host: PluginHost, plugin: InstalledPluginInfo, pane: PluginManifestPane, placement: PluginPanePlacement, params: Params): Promise<ResponseResult> {
  const given = launchEnv(params);
  const focus = params.focus === true || placement === "zoomed" || placement === "overlay";
  const cwd = optStr(params, "cwd") ?? plugin.plugin_root;
  const folder = optStr(params, "folder");
  const argv = [programIn(plugin.plugin_root, pane.command[0]!), ...pane.command.slice(1)];
  const info: PluginPaneInfo = { plugin_id: plugin.plugin_id, entrypoint_id: pane.id, placement };
  const snapshot = daemon.snapshot();
  const environment = (context: PluginInvocationContext) => {
    ensurePluginUserDirs(plugin.plugin_id);
    const env = host.runtime.paneEnvironment(plugin, pane.id, cwd, given, folder ? { ...context, workspace_cwd: folder } : context);
    requireProgram(argv[0]!, env);
    return env;
  };
  const failed = (err: unknown) => (err instanceof ApiFailure && err.code !== "workspace_not_found" ? err : new ApiFailure("plugin_pane_open_failed", (err as Error).message));

  if (placement === "popup") {
    try {
      const popup = host.popups.open({ width: optSize(params, "width") ?? pane.width ?? null, height: optSize(params, "height") ?? pane.height ?? null, title: pane.title, argv, cwd, env: environment(currentContext(snapshot, "plugin-pane")) });
      if (popup.pane_id) holdForPane(daemon, host, plugin, popup.pane_id);
    } catch (err) {
      throw failed(err);
    }
    return { type: "ok" };
  }

  if (placement === "tab") {
    const asked = optStr(params, "workspace_id");
    const workspace = asked === null ? daemon.state.focusedWorkspace() : daemon.state.workspaces.find((entry) => entry.id === asked);
    if (!workspace) throw asked === null ? new ApiFailure("no_active_workspace", "no active workspace") : new ApiFailure("workspace_not_found", "workspace not found");
    const env = environment(contextForWorkspace(snapshot, workspace.id, "plugin-pane")!);
    const opened = daemon.openPane({ placement: "tab", workspaceId: workspace.id, cwd, focus, argv, env, label: pane.title, plugin: info });
    holdForPane(daemon, host, plugin, opened.pane.id);
    if (focus) daemon.publish("tab_focused", { tab_id: opened.tab.id, workspace_id: workspace.id });
    return openedPane(daemon, opened.pane.id);
  }

  const target = optStr(params, "target_pane_id") ?? snapshot.focused_pane_id;
  if (!target) throw placement === "overlay" ? new ApiFailure("plugin_pane_open_failed", "no active workspace") : new ApiFailure("no_active_pane", "no active pane");
  const context = placement === "overlay" ? currentContext(snapshot, "plugin-pane") : contextForPane(snapshot, target, "plugin-pane");
  if (!context) throw new ApiFailure("pane_not_found", `pane ${target} not found`);
  const tab = daemon.state.tab(daemon.state.pane(target).tabId);
  const before = { tabId: tab.id, focusedPaneId: tab.focusedPaneId, zoomed: tab.zoomed };
  const direction = (optStr(params, "direction") ?? "right") as "right" | "down";
  const size = placement === "split" ? undefined : daemon.zoomedPaneSize();
  const opened = daemon.openPane({ placement: "split", size, targetPaneId: target, direction, ratio: 0.5, focus, cwd, argv, env: environment(context), label: pane.title, plugin: info });
  holdForPane(daemon, host, plugin, opened.pane.id);
  if (focus) daemon.publish("pane_focused", { pane_id: opened.pane.id, workspace_id: opened.pane.workspaceId });
  if (placement === "overlay") daemon.overlayRestore.set(opened.pane.id, before);
  if (placement !== "split") {
    tab.zoomed = true;
    daemon.layoutChanged(tab);
    daemon.scheduleSave();
  }
  return openedPane(daemon, opened.pane.id);
}

function openedPane(daemon: Daemon, paneId: string): ResponseResult {
  const reason = daemon.state.pane(paneId).restoreError;
  if (!reason) return pluginPaneResult(daemon, paneId, "plugin_pane_opened");
  daemon.closePane(paneId);
  throw new ApiFailure("plugin_pane_open_failed", reason);
}

async function openPluginPane(daemon: Daemon, host: PluginHost, params: Params): Promise<ResponseResult> {
  const pluginId = host.runtime.resolveId(pluginIdParam(params));
  const plugin = host.runtime.installed().get(pluginId);
  if (!plugin) throw new ApiFailure("plugin_not_found", "plugin not found");
  if (!manifestAvailable(plugin)) throw new ApiFailure("plugin_manifest_unavailable", `plugin ${pluginId} manifest is unavailable`);
  if (!plugin.enabled) throw new ApiFailure("plugin_disabled", `plugin ${pluginId} is disabled`);
  requireTools(plugin);
  const entrypoint = normalizeActionId(str(params, "entrypoint"));
  if (!entrypoint) throw new ApiFailure("invalid_plugin_entrypoint", "invalid entrypoint id");
  const manifestPane = plugin.panes.find((p) => p.id === entrypoint);
  if (!manifestPane) throw new ApiFailure("plugin_pane_not_found", `plugin pane entrypoint '${entrypoint}' not found`);
  requirePlatform(manifestPane.platforms, plugin, "plugin pane");
  const placementParam = optStr(params, "placement");
  if (placementParam !== null && !PLACEMENTS.includes(placementParam as PluginPanePlacement)) {
    throw new ApiFailure("invalid_request", `invalid request: unknown variant \`${placementParam}\`, expected one of ${PLACEMENTS.map((p) => `\`${p}\``).join(", ")}`);
  }
  const placement = (placementParam ?? manifestPane.placement) as PluginPanePlacement;
  const width = optSize(params, "width");
  const height = optSize(params, "height");
  if (placement !== "popup" && (width !== null || height !== null)) throw new ApiFailure("invalid_params", "width and height are only supported when placement is popup");
  if (placement === "popup" && host.popups.popup) throw new ApiFailure("ui_busy", "a popup pane is already open");
  const workspaceId = optStr(params, "workspace_id");
  const targetParam = optStr(params, "target_pane_id");
  const direction = optStr(params, "direction");
  if (direction !== null && direction !== "right" && direction !== "down") throw new ApiFailure("invalid_request", "invalid request: unknown variant for `direction`");
  if ((placement === "overlay" || placement === "popup") && (workspaceId || targetParam || direction)) {
    throw new ApiFailure("invalid_params", "overlay and popup plugin panes target the active pane");
  }
  if ((placement === "split" || placement === "zoomed") && workspaceId) {
    throw new ApiFailure("invalid_params", "split and zoomed plugin panes target an existing pane; use target_pane_id");
  }
  if (placement === "tab" && (targetParam || direction)) throw new ApiFailure("invalid_params", "tab plugin panes support workspace_id but not target_pane_id or direction");

  if (manifestPane.command.length > 0) return openTerminalPane(daemon, host, plugin, manifestPane, placement, params);

  const env = launchEnv(params);
  const focusParam = params.focus === true;
  const snapshot = daemon.snapshot();
  const anchor = targetParam ?? snapshot.focused_pane_id;
  const context = (anchor ? contextForPane(snapshot, anchor, "plugin-pane") : null) ?? currentContext(snapshot, "plugin-pane");
  const cwd = optStr(params, "cwd") ?? optStr(params, "folder") ?? plugin.plugin_root;
  const info: PluginPaneInfo = {
    plugin_id: plugin.plugin_id,
    entrypoint_id: manifestPane.id,
    placement,
    params: { ...((params.params && typeof params.params === "object" ? params.params : {}) as Record<string, unknown>), env, cwd, context },
  };
  ensurePluginUserDirs(plugin.plugin_id);

  if (placement === "popup") {
    host.popups.open({ width: width ?? manifestPane.width ?? null, height: height ?? manifestPane.height ?? null, title: manifestPane.title, plugin: info });
    return { type: "ok" };
  }

  if (placement === "tab") {
    const workspace = workspaceId ? daemon.state.workspace(workspaceId) : daemon.requireFocusedWorkspace();
    const opened = daemon.openPane({ placement: "tab", workspaceId: workspace.id, cwd, focus: focusParam, kind: "plugin", label: manifestPane.title, plugin: info });
    if (focusParam) daemon.publish("tab_focused", { tab_id: opened.tab.id, workspace_id: workspace.id });
    return pluginPaneResult(daemon, opened.pane.id, "plugin_pane_opened");
  }

  const target = targetParam ?? snapshot.focused_pane_id;
  if (!target) throw new ApiFailure("pane_not_found", "no focused pane");
  const tab = daemon.state.tab(daemon.state.pane(target).tabId);
  const previousFocus = tab.focusedPaneId;
  const previousZoomed = tab.zoomed;
  const focus = focusParam || placement === "zoomed" || placement === "overlay";
  const opened = daemon.openPane({
    placement: "split",
    targetPaneId: target,
    direction: (direction ?? "right") as "right" | "down",
    ratio: 0.5,
    focus,
    cwd,
    kind: "plugin",
    label: manifestPane.title,
    plugin: info,
  });
  if (focus) daemon.publish("pane_focused", { pane_id: opened.pane.id, workspace_id: opened.pane.workspaceId });
  if (placement === "overlay") daemon.overlayRestore.set(opened.pane.id, { tabId: tab.id, focusedPaneId: previousFocus, zoomed: previousZoomed });
  if (placement === "zoomed" || placement === "overlay") {
    tab.zoomed = true;
    daemon.layoutChanged(tab);
    daemon.scheduleSave();
  }
  return pluginPaneResult(daemon, opened.pane.id, "plugin_pane_opened");
}

async function callPane(daemon: Daemon, host: PluginHost, params: Params): Promise<ResponseResult> {
  const plugin = host.runtime.plugin(pluginIdParam(params));
  const pluginId = plugin.plugin_id;
  const entrypoint = str(params, "entrypoint");
  const manifestPane = plugin.panes.find((p) => p.id === entrypoint);
  if (!manifestPane) throw new ApiFailure("plugin_pane_not_found", `plugin pane entrypoint '${entrypoint}' not found`);
  if (!manifestPane.data) throw new ApiFailure("plugin_pane_data_not_declared", `plugin pane '${entrypoint}' has no data command`);
  const args = Array.isArray(params.args) ? params.args.map(String) : [];
  const paneId = optStr(params, "pane_id");
  const snapshot = daemon.snapshot();
  const context = (paneId ? contextForPane(snapshot, paneId, "plugin-pane-call") : null) ?? currentContext(snapshot, "plugin-pane-call");
  const run = { plugin, command: [...manifestPane.data, ...args], context, entrypointId: entrypoint, paneId, extraEnv: stringMap(params, "env") };
  const input = optStr(params, "input");
  if (params.wait === true) {
    const result = await host.runtime.call(run, input);
    return { type: "plugin_pane_called", ...result };
  }
  const callId = optStr(params, "call_id") ?? `call-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const stream = params.stream === true;
  void host.runtime
    .call(run, input, stream ? (streamName, data) => daemon.publish("plugin_pane_call_output", { call_id: callId, stream: streamName, data }) : undefined)
    .then((result) => daemon.publish("plugin_pane_call_finished", { call_id: callId, plugin_id: pluginId, entrypoint, ...result }));
  return { type: "plugin_pane_call_started", call_id: callId };
}

function pluginMethod(daemon: Daemon, runtime: PluginRuntime, name: string): MethodHandler | null {
  const dot = name.lastIndexOf(".");
  if (!name.startsWith("ext.") || dot <= "ext.".length) return null;
  const plugin = runtime.installed().get(runtime.resolveId(name.slice("ext.".length, dot)));
  if (!plugin) return null;
  return async (params) => {
    if (!manifestAvailable(plugin)) throw new ApiFailure("plugin_manifest_unavailable", `plugin ${plugin.plugin_id} manifest is unavailable`);
    if (!plugin.enabled) throw new ApiFailure("plugin_disabled", `plugin ${plugin.plugin_id} is disabled`);
    const method = plugin.methods.find((row) => row.id === name.slice(dot + 1));
    if (!method) throw new ApiFailure("plugin_method_not_found", `plugin ${plugin.plugin_id} has no method '${name.slice(dot + 1)}'`);
    requirePlatform(null, plugin, `plugin ${plugin.plugin_id}`);
    requireTools(plugin);
    const context = { ...currentContext(daemon.snapshot(), "plugin-method"), invocation_source: "api" };
    return { type: "plugin_method_result", result: await runtime.invoke({ plugin, command: method.command, context }, method, params) };
  };
}

function pluginsChanged(daemon: Daemon, host: PluginHost): void {
  host.runtime.invalidate();
  let plugins: InstalledPluginInfo[];
  try {
    plugins = [...host.runtime.installed().values()];
  } catch (err) {
    console.error(`plugin registry: ${(err as Error).message}`);
    host.modules.giveUp();
    return;
  }
  host.folders.watch(plugins);
  try {
    linkAliasFolders(host.runtime.installed());
  } catch (err) {
    console.error(`plugin aliases: ${(err as Error).message}`);
  }
  let layered = false;
  try {
    layered = writePluginConfigKeys(plugins);
    layered = writePluginDefaults(plugins.filter(manifestAvailable)) || layered;
  } catch (err) {
    console.error(`plugin defaults: ${(err as Error).message}`);
  }
  useAdditions(plugins);
  void host.modules.sync(plugins);
  if (layered) void daemon.dispatch("server.reload_config", {}, { clientId: null }).catch((err: Error) => console.error(`plugin defaults: ${err.message}`));
  daemon.publish("plugins_changed", {});
}

export function registerPluginMethods(daemon: Daemon): void {
  const runtime = new PluginRuntime({
    socketPath: daemon.options.socketPath,
    binPath: daemon.options.binPath,
    snapshot: () => daemon.snapshot(),
  });
  const host: PluginHost = { runtime, popups: new PopupManager(daemon), folders: new PluginFolders(() => pluginsChanged(daemon, host)), modules: new DaemonModules(daemon, () => daemon.publish("plugins_changed", {})), windowActions: new WindowActions(daemon, runtime) };
  daemon.pluginCode = host.modules;
  hosts.set(daemon, host);
  const spokenAndKeys = () => JSON.stringify([language(), options().plugins.keys]);
  let told = spokenAndKeys();
  onOptions(() => {
    if (spokenAndKeys() === told) return;
    told = spokenAndKeys();
    pluginsChanged(daemon, host);
  });
  daemon.pluginMethod = (method) => pluginMethod(daemon, runtime, method);
  daemon.herdrPlugins = {
    any: () => runtime.herdrPlugins().length > 0,
    has: (pluginId) => runtime.herdrPlugins().some((plugin) => plugin.plugin_id === pluginId),
    paneEnvironment: (pane) => runtime.openedPaneEnvironment({ workspaceId: pane.workspaceId, tabId: pane.tabId, paneId: pane.id }),
  };
  daemon.paneInfoHooks.push((pane, info) => {
    if (pane.plugin) info.plugin = pane.plugin;
    if (pane.popupId) info.popup_id = pane.popupId;
  });

  daemon.registerMethods({
    "plugin.link": (params) => {
      const path = str(params, "path");
      const plugin = loadPluginManifest(path, params.enabled !== false);
      if (isCorePart(plugin.plugin_id)) throw new ApiFailure("plugin_id_reserved", `${plugin.plugin_id} is part of Handler`);
      if (params.source && typeof params.source === "object") plugin.source = checkedSource(plugin, { kind: "local", ...(params.source as Partial<PluginSourceInfo>) });
      try {
        ensurePluginUserDirs(plugin.plugin_id);
      } catch (err) {
        throw new ApiFailure("plugin_user_dir_create_failed", (err as Error).message);
      }
      try {
        updateRegistry((plugins) => {
          adoptAliases(plugins, plugin);
          if (params.enabled === false) plugin.enabled = false;
          plugins.set(plugin.plugin_id, plugin);
        });
      } catch (err) {
        throw new ApiFailure("plugin_registry_save_failed", (err as Error).message);
      }
      pluginsChanged(daemon, host);
      renamePanePlugins(daemon, runtime);
      return { type: "plugin_linked", plugin: listed(plugin) };
    },

    "plugin.list": (params) => {
      runtime.invalidate();
      const given = optionalPluginId(params);
      const pluginId = given && runtime.resolveId(given);
      const plugins = [...runtime.installed().values()].filter((p) => !isCorePart(p.plugin_id) && (!pluginId || p.plugin_id === pluginId)).sort((a, b) => a.plugin_id.localeCompare(b.plugin_id));
      return { type: "plugin_list", plugins: plugins.map((plugin) => listed(plugin)) };
    },

    "plugin.unlink": (params) => {
      const pluginId = runtime.resolveId(pluginIdParam(params));
      let removed: boolean;
      try {
        removed = updateRegistry((plugins) => plugins.delete(pluginId));
      } catch (err) {
        throw new ApiFailure("plugin_registry_save_failed", (err as Error).message);
      }
      if (removed) {
        for (const pane of daemon.state.panes.values()) if (pane.kind === "terminal" && pane.plugin?.plugin_id === pluginId) pane.plugin = null;
        clearAgentView(daemon, pluginId);
      }
      pluginsChanged(daemon, host);
      return { type: "plugin_unlinked", plugin_id: pluginId, removed };
    },

    "plugin.enable": (params) => setEnabled(daemon, host, pluginIdParam(params), true),
    "plugin.disable": (params) => setEnabled(daemon, host, pluginIdParam(params), false),

    "plugin.safe_mode": (params) => {
      daemon.intercepts.paused = params.on === true;
      return { type: "plugin_safe_mode", on: daemon.intercepts.paused };
    },

    "plugin.app.list": () => {
      runtime.invalidate();
      const usable = [...runtime.installed().values()].filter((p) => p.enabled && manifestAvailable(p) && platformSupported(null, p.platforms));
      return { type: "plugin_app_list", plugins: appEntries(usable, aliasTable(runtime.installed())).map((entry) => ({ ...entry, problem: host.modules.problem(entry.plugin_id), agents: host.modules.agentsOf(entry.plugin_id) })) };
    },

    "plugin.settings.get": (params) => {
      const plugin = runtime.plugin(pluginIdParam(params));
      return { type: "plugin_settings", plugin_id: plugin.plugin_id, settings: plugin.settings, values: pluginSettings(plugin) };
    },

    "plugin.settings.set": (params) => {
      const plugin = runtime.plugin(pluginIdParam(params));
      try {
        savePluginSetting(plugin, str(params, "key"), params.value ?? null);
      } catch (err) {
        if (err instanceof ApiFailure) throw err;
        throw new ApiFailure("plugin_settings_save_failed", (err as Error).message);
      }
      const values = pluginSettings(plugin);
      daemon.publish("plugin_settings_changed", { plugin_id: plugin.plugin_id, values });
      return { type: "plugin_settings", plugin_id: plugin.plugin_id, settings: plugin.settings, values };
    },

    "plugin.action.list": (params) => {
      runtime.invalidate();
      const given = optionalPluginId(params);
      const pluginId = given && runtime.resolveId(given);
      const actions = [...runtime.installed().values()]
        .filter((p) => manifestAvailable(p) && (!pluginId || p.plugin_id === pluginId))
        .flatMap((p) => p.actions.map((a) => actionInfo(p, a)))
        .sort((a, b) => `${a.plugin_id}.${a.action_id}`.localeCompare(`${b.plugin_id}.${b.action_id}`));
      return { type: "plugin_action_list", actions };
    },

    "plugin.action.invoke": async (params, { clientId, requestId }) => {
      runtime.invalidate();
      const { plugin, action } = findAction(runtime, optionalPluginId(params), str(params, "action_id"));
      const provided = params.context && typeof params.context === "object" ? (params.context as Partial<PluginInvocationContext>) : null;
      const correlation = requestId ?? `plugin-invoke-${Date.now().toString(36)}`;
      const snapshot = daemon.snapshot();
      const base = (clientId !== null && provided?.focused_pane_id ? contextForPane(snapshot, provided.focused_pane_id, correlation) : null) ?? currentContext(snapshot, correlation);
      const context = mergeContext(base, provided);
      const inWindow = action.command.length === 0 && clientId === null && daemon.attachedClients > 0;
      if (inWindow) requireRunnable(plugin, action);
      const log = inWindow ? await host.windowActions.start(plugin, action, context) : invokeAction(host, plugin, action, context);
      return { type: "plugin_action_invoked", action: actionInfo(plugin, action), context: withoutNulls(context), log };
    },

    "client.action_report": (params, { clientId }) => {
      const status = str(params, "status");
      if (clientId === null || (status !== "running" && status !== "succeeded" && status !== "failed")) throw new ApiFailure("invalid_request", "invalid action report");
      host.windowActions.report({ logId: str(params, "log_id"), status, error: optStr(params, "error") });
      return { type: "ok" };
    },

    "plugin.log.list": (params) => {
      const given = optionalPluginId(params);
      const pluginId = given && runtime.resolveId(given);
      const limit = typeof params.limit === "number" ? Math.min(200, Math.max(1, Math.floor(params.limit))) : 50;
      return { type: "plugin_log_list", logs: runtime.logList(pluginId, limit) };
    },

    "plugin.pane.open": (params) => openPluginPane(daemon, host, params),

    "plugin.pane.focus": async (params) => {
      const paneId = str(params, "pane_id");
      pluginPaneResult(daemon, paneId, "plugin_pane_focused");
      await daemon.dispatch("pane.focus", { pane_id: paneId }, { clientId: null });
      return pluginPaneResult(daemon, paneId, "plugin_pane_focused");
    },

    "plugin.pane.close": (params) => {
      const paneId = str(params, "pane_id");
      pluginPaneResult(daemon, paneId, "plugin_pane_closed");
      daemon.closePane(paneId);
      return { type: "plugin_pane_closed", pane_id: paneId };
    },

    "plugin.pane.keep": (params) => {
      const paneId = str(params, "pane_id");
      const pane = daemon.state.panes.get(paneId);
      if (!pane?.plugin || pane.popupId) throw new ApiFailure("plugin_pane_not_found", "plugin pane not found");
      const before = pane.plugin;
      const now = { ...before };
      if ("title" in params) now.title = optStr(params, "title")?.trim().slice(0, KEPT_TITLE) || undefined;
      if ("badge" in params) now.badge = badgeOf(params.badge);
      const fits = !("kept" in params) || JSON.stringify(params.kept).length <= KEPT_BYTES;
      if ("kept" in params && fits) now.kept = params.kept ?? undefined;
      pane.plugin = now;
      if (now.title !== before.title || JSON.stringify(now.badge) !== JSON.stringify(before.badge)) daemon.publish("pane_updated", { pane: daemon.paneInfo(pane) });
      daemon.scheduleSave();
      return { type: "plugin_pane_kept", fits };
    },

    "plugin.pane.call": (params) => callPane(daemon, host, params),

    "pane.link.resolve": async (params) => {
      const target = await linkTarget(daemon, params, "resolution");
      return { type: "pane_link_resolved", regions: target.regions };
    },

    "pane.link.activate": async (params) => {
      const target = await linkTarget(daemon, params, "activation");
      if (!target.url) return { type: "pane_link_activated", handled: false };
      runtime.invalidate();
      const found = findLinkHandler(runtime, target.url);
      if (!found) return { type: "pane_link_activated", url: target.url, handled: false };
      const snapshot = daemon.snapshot();
      const base = contextForPane(snapshot, target.paneId, "link_click") ?? currentContext(snapshot, "link_click");
      const context = { ...base, invocation_source: "link_click", clicked_url: target.url, link_handler_id: found.handler.id };
      if (params.defer === true) {
        return { type: "pane_link_activated", url: target.url, handled: false, plugin_id: found.plugin.plugin_id, action_id: `${found.plugin.plugin_id}.${found.action.id}`, context };
      }
      try {
        invokeAction(host, found.plugin, found.action, context);
      } catch (err) {
        throw new ApiFailure("plugin_link_failed", (err as Error).message);
      }
      return { type: "pane_link_activated", url: target.url, handled: true };
    },

    "popup.open": (params) => {
      const command = optStr(params, "command");
      const plugin = params.plugin && typeof params.plugin === "object" ? (params.plugin as PluginPaneInfo) : null;
      if (!command && !plugin) throw new ApiFailure("invalid_params", "popup.open needs command or plugin");
      const popup = host.popups.open({
        width: optSize(params, "width"),
        height: optSize(params, "height"),
        title: optStr(params, "title"),
        argv: command ? os.commandArgv(command, { login: true }) : null,
        cwd: optStr(params, "cwd"),
        env: stringMap(params, "env"),
        plugin: plugin ? { ...plugin, plugin_id: runtime.resolveId(plugin.plugin_id), placement: "popup" } : null,
      });
      return { type: "popup_opened", popup };
    },

    "popup.close": () => {
      host.popups.close();
      return { type: "ok" };
    },
  });
}

function renamePanePlugins(daemon: Daemon, runtime: PluginRuntime): void {
  for (const pane of daemon.state.panes.values()) {
    if (!pane.plugin) continue;
    const pluginId = runtime.resolveId(pane.plugin.plugin_id);
    if (pluginId === pane.plugin.plugin_id) continue;
    pane.plugin = { ...pane.plugin, plugin_id: pluginId };
    daemon.publish("pane_updated", { pane: daemon.paneInfo(pane) });
    daemon.scheduleSave();
  }
}

function setEnabled(daemon: Daemon, host: PluginHost, given: string, enabled: boolean): ResponseResult {
  const pluginId = host.runtime.resolveId(given);
  let found: boolean;
  try {
    found = updateRegistry((plugins) => {
      const plugin = plugins.get(pluginId);
      if (!plugin) return false;
      plugin.enabled = enabled;
      return true;
    });
  } catch (err) {
    throw new ApiFailure("plugin_registry_save_failed", (err as Error).message);
  }
  if (!found) throw new ApiFailure("plugin_not_found", "plugin not found");
  if (!enabled) {
    clearAgentView(daemon, pluginId);
    host.modules.forgive(pluginId);
  }
  pluginsChanged(daemon, host);
  return { type: enabled ? "plugin_enabled" : "plugin_disabled", plugin: listed(host.runtime.plugin(pluginId)) };
}

function listed(plugin: InstalledPluginInfo) {
  return { ...deepWithoutNulls(plugin), app: plugin.app, methods: plugin.methods, settings: plugin.settings, missing_tools: missingTools(plugin) };
}

function clearAgentView(daemon: Daemon, pluginId: string): void {
  void daemon.dispatch("agent.view.clear", { source: `plugin:${pluginId}` }, { clientId: null }).catch((err: Error) => console.error(`plugin agent view: ${err.message}`));
}

function useAdditions(plugins: InstalledPluginInfo[]): void {
  const usable = plugins.filter(manifestAvailable);
  setPaneAdditions(usable);
  try {
    if (writePluginTexts(usable)) useLanguage(options().ui.language);
  } catch (err) {
    console.error(`plugin texts: ${(err as Error).message}`);
  }
}

export function preparePlugins(): void {
  try {
    forgetBundled(adoptCoreParts());
    const installed = installBundledPlugins();
    if (installed.length > 0) console.log(`bundled plugins installed: ${installed.join(", ")}`);
  } catch (err) {
    console.error(`bundled plugins: ${(err as Error).message}`);
  }
  try {
    useAdditions([...loadRegistry().values()]);
  } catch (err) {
    console.error(`plugin registry: ${(err as Error).message}`);
  }
}

export function startPlugins(daemon: Daemon): void {
  const host = hosts.get(daemon);
  if (!host) return;
  pluginsChanged(daemon, host);
  renamePanePlugins(daemon, host.runtime);
  daemon.on("event", (event, audience) => {
    if (audience !== "window") host.runtime.runEventHooks(event);
  });
  setImmediate(() => {
    try {
      host.runtime.runStartupHooks();
    } catch (err) {
      console.error(`plugin startup hooks: ${(err as Error).message}`);
    }
    void cleanInstallations([...daemon.state.panes.values()].map((pane) => pane.cwd)).catch((err: Error) => console.error(`plugin cleanup: ${err.message}`));
  });
}
