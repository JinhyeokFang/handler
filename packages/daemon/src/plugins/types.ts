import type { AgentStatus, PluginConfigKey, PluginPanePlacement, PopupSize } from "@handler/shared";
import type { PluginManifestApp, PluginManifestMethod, PluginManifestSetting } from "@handler/shared/plugin-api";

export type PluginPlatform = "linux" | "macos" | "windows";
export type PluginActionContext = "global" | "workspace" | "tab" | "pane" | "selection";
export type PluginCommandStatus = "running" | "succeeded" | "failed";

export interface PluginManifestBuild {
  command: string[];
  platforms?: PluginPlatform[] | null;
}

export interface PluginManifestStartup {
  command: string[];
  platforms?: PluginPlatform[] | null;
}

export interface PluginManifestAction {
  id: string;
  title: string;
  command: string[];
  key?: string | null;
  config_key?: string | null;
  old_config_keys?: string[];
  aliases?: string[];
  description?: string | null;
  contexts: PluginActionContext[];
  platforms?: PluginPlatform[] | null;
}

export interface PluginManifestEventHook {
  on: string;
  command: string[];
  platforms?: PluginPlatform[] | null;
}

export interface PluginManifestPane {
  id: string;
  title: string;
  command: string[];
  description?: string | null;
  placement: PluginPanePlacement;
  width?: PopupSize | null;
  height?: PopupSize | null;
  platforms?: PluginPlatform[] | null;
  data?: string[] | null;
}

export interface PluginManifestLinkHandler {
  id: string;
  title: string;
  pattern: string;
  action: string;
  platforms?: PluginPlatform[] | null;
}

export interface PluginSourceInfo {
  kind: "local" | "github";
  installed_unix_ms?: number | null;
  managed_path?: string | null;
  owner?: string | null;
  repo?: string | null;
  requested_ref?: string | null;
  resolved_commit?: string | null;
  subdir?: string | null;
}

export interface PluginManifestDaemon {
  script: string;
  events: string[];
  tables: string[];
}

export interface PluginManifestPaneAdditions {
  env: Record<string, string>;
  claude_flags: Record<string, string>;
}

export interface PluginManifestCommand {
  name: string;
  script: string;
  help: string;
  help_file: string | null;
}

export interface InstalledPluginInfo {
  plugin_id: string;
  name: string;
  version: string;
  min_herdr_version: string;
  description?: string | null;
  manifest_path: string;
  plugin_root: string;
  enabled: boolean;
  platforms?: PluginPlatform[] | null;
  build: PluginManifestBuild[];
  startup: PluginManifestStartup[];
  actions: PluginManifestAction[];
  events: PluginManifestEventHook[];
  panes: PluginManifestPane[];
  link_handlers: PluginManifestLinkHandler[];
  aliases: string[];
  plugin_aliases: Record<string, string>;
  requires: string[];
  app: PluginManifestApp | null;
  methods: PluginManifestMethod[];
  settings: PluginManifestSetting[];
  config: Record<string, unknown>;
  daemon: PluginManifestDaemon | null;
  commands: PluginManifestCommand[];
  config_keys: PluginConfigKey[];
  pane: PluginManifestPaneAdditions;
  tables: Record<string, unknown>;
  enabled_by_default: boolean;
  source: PluginSourceInfo;
  warnings: string[];
}

export interface PluginActionInfo {
  plugin_id: string;
  action_id: string;
  title: string;
  command: string[];
  key?: string | null;
  description?: string | null;
  contexts: PluginActionContext[];
  platforms?: PluginPlatform[] | null;
}

export interface WorkspaceWorktreeInfo {
  [key: string]: unknown;
}

export interface PluginInvocationContext {
  workspace_id: string | null;
  workspace_label: string | null;
  workspace_cwd: string | null;
  worktree: WorkspaceWorktreeInfo | null;
  tab_id: string | null;
  tab_label: string | null;
  focused_pane_id: string | null;
  focused_pane_cwd: string | null;
  focused_pane_agent: string | null;
  focused_pane_status: AgentStatus | null;
  selected_text: string | null;
  invocation_source: string | null;
  correlation_id: string | null;
  clicked_url: string | null;
  link_handler_id: string | null;
}

export interface PluginCommandLogInfo {
  log_id: string;
  plugin_id: string;
  action_id: string | null;
  event: string | null;
  command: string[];
  status: PluginCommandStatus;
  started_unix_ms: number;
  finished_unix_ms: number | null;
  exit_code: number | null;
  stdout: string | null;
  stderr: string | null;
  error: string | null;
}

export const PLUGIN_HOOK_EVENTS = [
  "workspace_created",
  "workspace_updated",
  "workspace_closed",
  "workspace_renamed",
  "workspace_moved",
  "workspace_reordered",
  "workspace_focused",
  "worktree_created",
  "worktree_opened",
  "worktree_removed",
  "tab_created",
  "tab_closed",
  "tab_renamed",
  "tab_moved",
  "tab_focused",
  "pane_created",
  "pane_closed",
  "pane_focused",
  "pane_moved",
  "pane_exited",
  "pane_agent_detected",
  "pane_agent_status_changed",
] as const;

export function dotName(kind: string): string {
  const underscore = kind.indexOf("_");
  return underscore < 0 ? kind : `${kind.slice(0, underscore)}.${kind.slice(underscore + 1)}`;
}

export function eventKind(name: string): string {
  return name.replace(".", "_");
}

export const PLUGIN_HOOK_EVENT_NAMES: readonly string[] = PLUGIN_HOOK_EVENTS.map(dotName);
