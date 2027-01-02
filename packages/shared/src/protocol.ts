import type { AgentView } from "./agent-view.js";
import type { TeamSettings } from "./team.js";
import type { AgentUiAsk, AgentUiBackground, AgentUiEnd, AgentUiHelper, AgentUiLimit, AgentUiStuck } from "./agent-pane.js";

export const PROTOCOL_VERSION = 22;
export const HANDLER_VERSION = "0.2.0";
export const HERDR_VERSION = "0.9.5";

export type AgentStatus = "idle" | "working" | "blocked" | "done" | "unknown";
export type SplitDirection = "right" | "down";
export type PaneDirection = "left" | "right" | "up" | "down";
export type ReadSource = "visible" | "recent" | "recent_unwrapped" | "detection";
export type ReadFormat = "text" | "ansi";
export type PaneKind = "terminal" | "agent" | "plugin";
export type PluginPanePlacement = "overlay" | "popup" | "split" | "tab" | "zoomed";
export type PopupSize = number | string;

export interface Request<P = Record<string, unknown>> {
  id: string;
  method: string;
  params: P;
}

export interface ErrorBody {
  code: string;
  message: string;
}

export interface SuccessResponse<R = ResponseResult> {
  id: string;
  result: R;
}

export interface ErrorResponse {
  id: string;
  error: ErrorBody;
}

export type Response = SuccessResponse | ErrorResponse;

export interface ResponseResult {
  type: string;
  [key: string]: unknown;
}

export type WorkspaceKind = "team" | (string & {});

export interface WorkspaceMachine {
  id: string;
  name: string;
  label: string;
  home: string | null;
  online: boolean;
}

export interface WorkspaceInfo {
  workspace_id: string;
  kind: WorkspaceKind;
  number: number;
  label: string;
  focused: boolean;
  pane_count: number;
  tab_count: number;
  active_tab_id: string;
  agent_status: AgentStatus;
  agent_limit?: AgentUiLimit;
  tokens?: Record<string, string>;
  worktree?: WorkspaceWorktreeInfo | null;
  settings?: TeamSettings;
  work_line?: string | null;
  machine?: WorkspaceMachine;
}

export interface WorkspaceWorktreeInfo {
  repo_key: string;
  repo_name: string;
  repo_root: string;
  checkout_path: string;
  is_linked_worktree: boolean;
}

export interface AgentSessionInfo {
  source: string;
  agent: string;
  kind: "id" | "path";
  value: string;
}

export interface TabSideInfo {
  view: string;
  folder: string | null;
  console_pane_id: string | null;
  console_cwd: string | null;
  console_busy: boolean;
}

export interface TabRole {
  rank: "lead" | "member";
  name: string;
}

export interface TabInfo {
  tab_id: string;
  workspace_id: string;
  number: number;
  label: string;
  auto_label?: string;
  role?: TabRole;
  focused: boolean;
  pane_count: number;
  agent_status: AgentStatus;
  agent_limit?: AgentUiLimit;
  side?: TabSideInfo;
}

export interface PaneScrollInfo {
  offset_from_bottom: number;
  max_offset_from_bottom: number;
  viewport_rows: number;
}

export interface PaneRequest {
  id: string;
  tool: string;
  text: string;
  reason?: string;
}

export interface PaneInfo {
  pane_id: string;
  terminal_id: string;
  workspace_id: string;
  tab_id: string;
  focused: boolean;
  agent_status: AgentStatus;
  revision: number;
  kind: PaneKind;
  agent?: string | null;
  cwd?: string | null;
  foreground_cwd?: string | null;
  foreground_program?: string | null;
  label?: string | null;
  title?: string | null;
  terminal_title?: string | null;
  terminal_title_stripped?: string | null;
  scroll?: PaneScrollInfo | null;
  restore_error?: string | null;
  agent_session?: AgentSessionInfo | null;
  display_agent?: string | null;
  tokens?: Record<string, string>;
  state_labels?: Record<string, string>;
  plugin?: PluginPaneInfo | null;
  side_of_tab_id?: string;
  popup_id?: string | null;
  agent_helpers?: AgentUiHelper[];
  agent_background?: AgentUiBackground[];
  agent_gist?: string | null;
  agent_asks?: AgentUiAsk[];
  agent_requests?: PaneRequest[];
  agent_since?: string;
  agent_step?: string;
  agent_stuck?: AgentUiStuck | null;
  agent_limit?: AgentUiLimit;
  agent_end?: AgentUiEnd;
  agent_features?: string[];
  parent_pane_id?: string | null;
}

export interface PluginPaneBadge {
  text: string;
  tone: "plain" | "warning" | "danger";
}

export interface PluginPaneInfo {
  plugin_id: string;
  entrypoint_id: string;
  placement: PluginPanePlacement;
  params?: unknown;
  title?: string;
  badge?: PluginPaneBadge;
  kept?: unknown;
}

export interface PopupInfo {
  popup_id: string;
  workspace_id: string | null;
  tab_id: string | null;
  width: PopupSize | null;
  height: PopupSize | null;
  pane_id: string | null;
  plugin: PluginPaneInfo | null;
  title: string | null;
}

export type ToastPosition = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";

export interface NotificationEvent {
  title: string;
  body: string | null;
  position: ToastPosition | null;
  sound: string | null;
  pane_id: string | null;
}

export type LayoutNode =
  | { type: "pane"; pane_id?: string | null; cwd?: string | null; label?: string | null; command?: string[] | null; env?: Record<string, string> }
  | { type: "split"; direction: SplitDirection; ratio: number; first: LayoutNode; second: LayoutNode };

export interface PaneLayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PaneLayoutSnapshot {
  workspace_id: string;
  tab_id: string;
  zoomed: boolean;
  area: PaneLayoutRect;
  focused_pane_id: string;
  panes: { pane_id: string; focused: boolean; rect: PaneLayoutRect }[];
  splits: { id: string; direction: SplitDirection; ratio: number; rect: PaneLayoutRect }[];
}

export interface SessionSnapshot {
  version: string;
  handler_version: string;
  protocol: number;
  focused_workspace_id: string | null;
  focused_tab_id: string | null;
  focused_pane_id: string | null;
  workspaces: WorkspaceInfo[];
  tabs: TabInfo[];
  panes: PaneInfo[];
  layouts: PaneLayoutSnapshot[];
  agents: unknown[];
  agent_view?: AgentView | null;
}

export interface EventEnvelope<D = Record<string, unknown>> {
  event: string;
  data: D;
  from?: string;
}

export interface TabLayoutEvent {
  workspace_id: string;
  tab_id: string;
  root: LayoutNode;
  focused_pane_id: string;
  zoomed: boolean;
}

export function subscriptionTypeOf(kind: string): string {
  const underscore = kind.indexOf("_");
  return underscore < 0 ? kind : `${kind.slice(0, underscore)}.${kind.slice(underscore + 1)}`;
}

export function isErrorResponse(response: Response): response is ErrorResponse {
  return "error" in response;
}
