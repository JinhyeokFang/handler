import type { AgentUiFeatures } from "./agent-features.js";
import { tr, type MessageKey } from "./i18n.js";
import type { PaneInfo } from "./protocol.js";
import { talkPatterns } from "./talk-patterns.js";

export type AgentUiStatus = "starting" | "idle" | "working" | "blocked" | "exited";

export type AgentUiRequestKind = "permission" | "elicitation" | "dialog";

export interface AgentUiRequest {
  id: string;
  kind: AgentUiRequestKind;
  payload: unknown;
  tool_name: string;
  tool_use_id: string | null;
  input: Record<string, unknown>;
  title: string | null;
  display_name: string | null;
  description: string | null;
  decision_reason: string | null;
  blocked_path: string | null;
  suggestions: unknown[];
  default_to_no: boolean;
  no_always: boolean;
  agent_id: string | null;
  choices?: AgentUiChoice[];
}

export interface AgentUiChoice {
  id: string;
  name: string;
  kind: "allow" | "allow_always" | "deny" | "stop" | "choice";
}

export interface AgentUiMode {
  id: string;
  name: string;
  description: string | null;
  skipped?: boolean;
  hidden?: boolean;
}

export interface AgentUiProvider {
  agent: string;
  name: string;
  view: "chat" | "terminal" | "missing";
  install: string;
  adapter: string | null;
}

export interface AgentUiProvidersResult {
  type: "agent_providers";
  providers: AgentUiProvider[];
  default?: string;
}

export interface AgentUiQueued {
  uuid: string;
  text: string;
  images: number;
}

export interface AgentUiHelper {
  id: string;
  name: string;
  kind: string | null;
  status: "working" | "blocked" | "done" | "error" | "stopped";
  background: boolean;
}

export type AgentUiBackgroundKind = "shell" | "agent" | "workflow" | "monitor" | "other";

export interface AgentUiBackground {
  name: string;
  kind: AgentUiBackgroundKind;
}

const BACKGROUND_TEXT: Record<AgentUiBackgroundKind, MessageKey> = {
  shell: "agent.running_a_command",
  agent: "agent.running_a_subagent",
  workflow: "agent.running_a_workflow",
  monitor: "agent.watching_for_changes",
  other: "agent.running_in_the_background",
};

const KEEP_AWAKE = /^\s*(?:exec\s+)?caffeinate(?:\s+-[a-z]+(?:\s+\d+)?)*\s*$/;

export function waitsForInbox(command: string | null): boolean {
  return command !== null && talkPatterns.waiting.test(command);
}

export function keepsWatch(name: string, command: string | null): boolean {
  return waitsForInbox(command) || (command !== null && KEEP_AWAKE.test(command)) || talkPatterns.watching.test(name);
}

export function onlyWaitsForInbox(command: unknown): boolean {
  return typeof command === "string" && talkPatterns.onlyWaiting.test(command);
}

export function backgroundText(items: AgentUiBackground[]): string | null {
  const first = items[0];
  if (!first) return null;
  return `${tr(BACKGROUND_TEXT[first.kind])}${first.name ? ` · ${first.name}` : ""}${items.length > 1 ? ` ${tr("agent.and_more", { count: items.length - 1 })}` : ""}`;
}

export interface AgentUiPlanItem {
  id: string;
  text: string;
  active: string;
  status: "pending" | "in_progress" | "completed";
}

export type AgentUiTaskStatus = "working" | "blocked" | "done" | "error" | "stopped";

export interface AgentUiTask {
  id: string;
  name: string;
  kind: AgentUiBackgroundKind;
  helper: string | null;
  status: AgentUiTaskStatus;
  background: boolean;
  command: string | null;
  prompt: string | null;
  started_at: string | null;
  ended_at: string | null;
  exit_code: number | null;
  tool: string | null;
  target: string | null;
  tool_uses: number | null;
  text: string | null;
  note: string | null;
  has_output: boolean;
  can_stop: boolean;
}

export interface AgentUiWork {
  plan: AgentUiPlanItem[];
  tasks: AgentUiTask[];
  todos: number;
}

export interface AgentUiWorkResult {
  type: "agent_work";
  panes: { pane_id: string; work: AgentUiWork }[];
}

export interface AgentWorkEvent {
  pane_id: string;
  work: AgentUiWork;
}

export interface AgentUiTaskOutputResult {
  type: "agent_task_output";
  output: string;
  total_bytes: number;
  truncated: boolean;
}

export interface AgentUiAsk {
  id: string;
  uuid: string;
  text: string;
  line: string;
  at: string | null;
}

export interface AgentUiStuck {
  kind: "repeat" | "quiet";
  tool: string | null;
  count: number | null;
  since: string | null;
}

export interface AgentUiTodo {
  id: string;
  text: string;
  status: "proposed" | "todo" | "sent" | "done";
  source: "user" | "agent";
  created_at: string;
  sent_at?: string;
  done_at?: string;
}

export interface AgentUiTodoList {
  items: AgentUiTodo[];
  auto: boolean;
}

export type AgentUiTodoOp =
  | { add: string }
  | { remove: string }
  | { edit: { id: string; text: string } }
  | { approve: string }
  | { move: { id: string; to: number } }
  | { done: string }
  | { send_next: true }
  | { send_now: string }
  | { auto: boolean };

export type AgentUiRemoteStatus = "off" | "connecting" | "on" | "lost" | "failed";

export interface AgentUiRemote {
  status: AgentUiRemoteStatus;
  url: string | null;
  name: string | null;
  reason: string | null;
  code?: string | null;
}

export interface AgentUiEnd {
  failed: boolean;
  typed: boolean;
}

export interface AgentUiLimit {
  kind: string | null;
  resets_at: number | null;
  resume: boolean;
  unfinished?: boolean;
}

export interface ClaudeSdkStatus {
  version: string;
  ready: boolean;
  installing: boolean;
  problem: string | null;
  terms: string;
}

export interface AgentUiState {
  status: AgentUiStatus;
  session_id: string | null;
  cwd: string;
  next_cwd: string | null;
  profile: string | null;
  model: string | null;
  effort: string | null;
  permission_mode: string;
  queued: AgentUiQueued[];
  error: string | null;
  transcript_path: string | null;
  trust_required: boolean;
  needs_sdk?: boolean;
  helpers: AgentUiHelper[];
  background: AgentUiBackground[];
  remote: AgentUiRemote;
  limit: AgentUiLimit | null;
  agent?: string;
  modes?: AgentUiMode[];
  turn_mode?: string | null;
  approval?: "never" | "own" | null;
  efforts?: string[];
  features?: AgentUiFeatures;
  plan_mode?: string | null;
}

export interface AgentUiMessage {
  seq: number;
  message: unknown;
}

export interface AgentMessageEvent {
  pane_id: string;
  seq: number;
  message: unknown;
}

export interface AgentRequestEvent {
  pane_id: string;
  request: AgentUiRequest;
}

export interface AgentRequestResolvedEvent {
  pane_id: string;
  request_id: string;
  by: "ui" | "api" | "abort";
}

export interface AgentStateEvent {
  pane_id: string;
  state: AgentUiState;
}

export interface AgentDraftEvent {
  pane_id: string;
  text: string;
  mode: "replace" | "append";
}

export interface AgentUiImage {
  media_type: string;
  data: string;
}

export interface AgentUiLaterPicture {
  type: "later";
  media_type: string;
  message: string;
  index: number;
  width?: number;
  height?: number;
  at?: number;
}

export interface AgentUiHistoryResult {
  type: "agent_history";
  messages: AgentUiMessage[];
  partial?: Record<string, unknown>[];
  seq?: number;
  state: AgentUiState;
  requests: AgentUiRequest[];
  work: AgentUiWork;
  opening_draft: string | null;
}

export interface AgentUiEarlierResult {
  type: "agent_earlier";
  messages: Record<string, unknown>[];
  before?: number | null;
  sent?: number;
  said?: string[];
}

export type AgentUiForkPlacement = "right" | "down" | "tab";

export interface AgentUiForkInfo {
  session_id: string | null;
  name: string;
  label: string;
  cwd: string;
  model: string | null;
  effort: string | null;
  permission_mode: string;
  permission_name?: string;
  draft: string | null;
  busy: boolean;
  prompts: number;
  last: { role: "user" | "assistant"; text: string } | null;
  left: {
    tools: string[];
    answer: boolean;
    approvals: number;
    queued: number;
    tasks: string[];
    prompts: number;
    images: number;
  };
  left_text: string[];
}

export interface AgentUiForkInfoResult {
  type: "agent_fork_info";
  info: AgentUiForkInfo;
}

export interface AgentUiForkedResult {
  type: "agent_ui_forked";
  pane: PaneInfo;
  session_id: string;
  source_session_id: string | null;
  info: AgentUiForkInfo;
}

export interface AgentUiFolder {
  path: string;
  name: string;
  last_used: number | null;
  repo: string | null;
  worktree: boolean;
}

export interface AgentUiFoldersResult {
  type: "agent_folders";
  cwd: string | null;
  folders: AgentUiFolder[];
}

export interface AgentUiUnqueuedResult {
  type: "agent_unqueued";
  typed: boolean;
  images: AgentUiImage[];
  texts: string[];
}

export interface AgentUiFile {
  path: string;
  kind: "file" | "dir";
  downloaded_at?: number;
}

export interface AgentUiInputHistoryEntry {
  display: string;
  timestamp: number;
}

export type AgentUiSettingsScope = "user" | "project" | "local";

export interface AgentUiSettingsFile {
  scope: AgentUiSettingsScope;
  path: string;
  exists: boolean;
  settings: Record<string, unknown>;
  error: string | null;
}

export interface AgentUiMemoryFile {
  scope: "managed" | "user" | "project" | "local" | "rules" | "parent" | "import" | "nested" | "auto";
  path: string;
  exists: boolean;
  writable: boolean;
  imported_by: string | null;
  excluded: boolean;
}

export interface AgentUiConfigFile {
  kind: "settings" | "mcp" | "hooks" | "permissions";
  scope: "user" | "project";
  path: string;
  exists: boolean;
}

export interface AgentUiSettingsResult {
  type: "agent_settings";
  cwd: string;
  files: AgentUiSettingsFile[];
  memory: AgentUiMemoryFile[];
  configs?: AgentUiConfigFile[];
  keybindings: { path: string; exists: boolean };
  added_directories: string[];
}

export const AGENT_UI_CONTROL_OPS = [
  "setMaxThinkingTokens",
  "backgroundTasks",
  "stopTask",
  "getContextUsage",
  "accountInfo",
  "mcpServerStatus",
  "toggleMcpServer",
  "reconnectMcpServer",
  "reloadPlugins",
  "reloadSkills",
  "supportedAgents",
  "applyFlagSettings",
] as const;

export const AGENT_UI_METHODS = {
  open: "agent.ui.open",
  providers: "agent.ui.providers",
  history: "agent.ui.history",
  earlier: "agent.ui.earlier",
  send: "agent.ui.send",
  draft: "agent.ui.draft",
  respond: "agent.ui.respond",
  interrupt: "agent.ui.interrupt",
  setModel: "agent.ui.set_model",
  setEffort: "agent.ui.set_effort",
  setProfile: "agent.ui.set_profile",
  setPermissionMode: "agent.ui.set_permission_mode",
  commands: "agent.ui.commands",
  unqueue: "agent.ui.unqueue",
  rewind: "agent.ui.rewind",
  rewindInfo: "agent.ui.rewind_info",
  files: "agent.ui.files",
  inputHistory: "agent.ui.input_history",
  sessions: "agent.ui.sessions",
  attachImage: "agent.ui.attach_image",
  image: "agent.ui.image",
  usage: "agent.ui.usage",
  rateLimits: "agent.ui.rate_limits",
  limitResume: "agent.ui.limit_resume",
  resume: "agent.ui.resume",
  fork: "agent.ui.fork",
  forkInfo: "agent.ui.fork_info",
  recentFolders: "agent.ui.recent_folders",
  close: "agent.ui.close",
  control: "agent.ui.control",
  trust: "agent.ui.trust",
  convert: "agent.ui.convert",
  settings: "agent.ui.settings",
  writeSettings: "agent.ui.write_settings",
  readFile: "agent.ui.read_file",
  writeFile: "agent.ui.write_file",
  btw: "agent.ui.btw",
  report: "agent.ui.report",
  todos: "agent.ui.todos",
  todo: "agent.ui.todo",
  work: "agent.ui.work",
  taskOutput: "agent.ui.task_output",
  addDir: "agent.ui.add_dir",
  cd: "agent.ui.cd",
  moveTeam: "agent.ui.move_team",
  remote: "agent.ui.remote",
  remoteAll: "agent.ui.remote_all",
} as const;

export const AGENT_UI_EVENTS = {
  message: "agent_message",
  request: "agent_request",
  requestResolved: "agent_request_resolved",
  state: "agent_state",
  draft: "agent_draft",
  todos: "agent_todos",
  work: "agent_work",
} as const;
