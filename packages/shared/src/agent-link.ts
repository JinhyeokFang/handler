import type { AgentUiChoice, AgentUiImage, AgentUiLimit, AgentUiMode, AgentUiRemote, AgentUiRequestKind } from "./agent-pane.js";
import type { McpList, McpSignIn } from "./mcp.js";

export interface LinkHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

export interface LinkResultPart {
  text?: string;
  image?: AgentUiImage;
}

export interface LinkWriter {
  live: boolean;
  past: number | null;
  turn: string | null;
  under(parent: string): LinkWriter;
  turnOf(uuid: string): string | null;
  usesModel(model: string | null): void;
  begin(): void;
  user(said: string, images?: AgentUiImage[], uuid?: string, extra?: Record<string, unknown>): void;
  heard(part: LinkResultPart, id: string | null, joined?: boolean): void;
  say(kind: "text" | "thinking", delta: string): void;
  whole(kind: "text" | "thinking", text: string): void;
  close(): void;
  settleSoon(): void;
  tool(id: string, name: string, input: Record<string, unknown>): void;
  result(id: string, parts: LinkResultPart[], failed: boolean, hunks?: LinkHunk[] | null): void;
  plan(items: { text: string; status: "pending" | "in_progress" | "completed" }[]): void;
  notice(level: "info" | "warning" | "error", content: string): void;
  passing(text: string, level?: "info" | "warning"): void;
  compacted(automatic: boolean): void;
  limits(windows: Record<string, { utilization: number; resetsAt: number | null; status: string }>): void;
}

export type LinkChoice = AgentUiMode;
export type AskChoice = AgentUiChoice;
export type AskChoiceKind = AgentUiChoice["kind"];

export interface LinkModel {
  value: string;
  displayName: string;
  description: string;
  supportsEffort: boolean;
  supportedEffortLevels: string[];
}

export interface LinkCommand {
  name: string;
  description: string;
  argumentHint: string;
}

export interface LinkInfo {
  sessionId: string | null;
  title: string | null;
  model: string | null;
  effort: string | null;
  mode: string | null;
  turnMode: string | null;
  models: LinkModel[];
  efforts: string[];
  modes: LinkChoice[];
  commands: LinkCommand[];
  planMode: string | null;
  images: boolean;
  resumes: boolean;
}

export interface LinkAsk {
  kind: AgentUiRequestKind;
  toolName: string;
  toolUseId: string | null;
  input: Record<string, unknown>;
  title: string | null;
  description: string | null;
  choices: AskChoice[];
  payload: unknown;
}

export interface AskAnswer {
  choice: string | null;
  result: Record<string, unknown>;
}

export interface TurnEnd {
  status: "done" | "interrupted" | "failed";
  error: string | null;
  limit?: Pick<AgentUiLimit, "kind" | "resets_at">;
}

export interface LinkTask {
  id: string;
  command: string;
}

export interface McpSeat {
  list(): Promise<McpList>;
  toggle(name: string, enabled: boolean): Promise<void>;
  reconnect(name: string): Promise<void>;
  signIn?(name: string): Promise<McpSignIn>;
}

export interface PromptSpot {
  turn: number;
  after: number;
  text: string;
}

export type RewindWhat = "both" | "conversation" | "files";

export interface RewindSeat {
  files: boolean;
  to(spot: PromptSpot, what: RewindWhat): Promise<void>;
}

export interface LinkUsage {
  used: number | null;
  window: number | null;
  cost: number | null;
}

export interface LinkHost {
  readonly writer: LinkWriter;
  ask(request: LinkAsk, signal?: AbortSignal): Promise<AskAnswer | null>;
  update(patch: Partial<LinkInfo>): void;
  usage(usage: Partial<LinkUsage>): void;
  replaying(sessionId?: string): void;
  helpers(helpers: LinkHelper[]): void;
  tasks(tasks: LinkTask[]): void;
  compacting(on: boolean): void;
  remote(remote: AgentUiRemote): void;
  broken(error: Error): void;
  exited(reason: string | null): void;
}

export interface LinkHelper {
  id: string;
  name: string;
  status: "working" | "done" | "error" | "stopped";
}

export interface LinkStart {
  resume: string | null;
  model: string | null;
  effort: string | null;
  mode: string | null;
  rules?: string | null;
  folders?: string[];
}

export interface SavedTalk {
  sessionId: string;
  summary: string;
  lastModified: number;
  cwd: string;
}

export interface AgentLink {
  readonly pid: number | null;
  start(options: LinkStart): Promise<void>;
  send(text: string, images: AgentUiImage[], uuid: string): Promise<TurnEnd>;
  interrupt(): Promise<void>;
  reset(): Promise<void>;
  close(): void;
  steer?(text: string, images: AgentUiImage[], uuid: string): Promise<boolean>;
  setModel?(model: string): Promise<void>;
  setEffort?(effort: string): Promise<void>;
  setMode?(mode: string): Promise<void>;
  compact?(): Promise<TurnEnd>;
  sessions?(): Promise<SavedTalk[]>;
  fork?(): Promise<string>;
  forkAt?(uuid: string, spot: PromptSpot | null): Promise<string | null>;
  rewind?: RewindSeat;
  aside?(question: string, withTalk: boolean): Promise<string>;
  mcp?: McpSeat;
  stopTask?(id: string): Promise<void>;
  addFolder?(folders: string[]): Promise<void>;
  move?(cwd: string): Promise<void>;
  remote?(on: boolean): Promise<void>;
  reportsLimits?: boolean;
  takesRules?: boolean;
  steersApart?: boolean;
}

export interface LinkConfig {
  agent: string;
  name: string;
  command: string;
  args: string[];
  login: string | null;
  cwd: string;
  env: Record<string, string>;
}
