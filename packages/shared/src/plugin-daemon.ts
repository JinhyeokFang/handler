import type { ChildProcess } from "node:child_process";
import type { Worker } from "node:worker_threads";
import type { AgentLink, LinkConfig, LinkHost } from "./agent-link.js";
import type { AgentUiConfigFile, AgentUiLimit } from "./agent-pane.js";
import type { HandlerConfig } from "./config.js";
import type { Dispose, PluginOrder } from "./plugin-api.js";
import type { PaneInfo, SessionSnapshot, TabRole } from "./protocol.js";
import type { Talks } from "./talk.js";
import type { TalkPatterns } from "./talk-patterns.js";

export interface PluginPaths {
  config: string;
  state: string;
  session: string;
  handlerConfig: string;
}

export interface DaemonMethodContext {
  clientId: string | null;
  gone(): boolean;
}

export type DaemonMethod = (params: Record<string, unknown>, context: DaemonMethodContext) => unknown;

export interface DaemonMethodOptions {
  lane?: string | ((params: Record<string, unknown>) => string);
  together?: boolean;
  windowOnly?: boolean;
}

export interface DaemonEvents {
  publish(name: string, data: Record<string, unknown>): void;
  on(name: string, listener: (data: Record<string, unknown>) => void): Dispose;
  onWindow(listener: (event: { clientId: string; attached: boolean }) => void): Dispose;
}

export interface TypedCommand {
  cwd: string;
  command: string;
  code: number | null;
}

export interface DaemonTerminal {
  readonly pid: number;
  readonly activeAt: number;
  readonly env: Record<string, string> | null;
  lastCommand(): TypedCommand | null;
  write(text: string): void;
  paste(text: string): void;
  read(lines: number): Promise<string>;
}

export interface PluginTable {
  pluginId: string;
  root: string;
  value: unknown;
}

export interface DaemonSpawnOptions {
  env?: Record<string, string>;
  ipc?: boolean;
  background?: boolean;
}

export type TabRoleFinder = (tab: { workspaceId: string; label: string }) => TabRole | null;

export interface ClaudeProfileChoice {
  profile: string | null;
  fixed: boolean;
  note: string | null;
}

export interface AgentProfiles {
  has(name: string): boolean;
  environment(name: string, env: Record<string, string>): Record<string, string>;
  prepare(name: string, cwd: string): void;
  forNewPane?(pane: { workspaceId: string; env: Record<string, string>; fresh: boolean; profile: string | null; fixed: boolean }): ClaudeProfileChoice;
  limited?(paneId: string): void;
  connectorPage?(serverId: string, profile: string | null): string | null;
}

export type ClaudeProfiles = AgentProfiles;

export interface ClaudeSession {
  readonly paneId: string;
  readonly workspaceId: string | null;
  readonly profile: string | null;
  readonly fixed: boolean;
  readonly limit: AgentUiLimit | null;
  readonly lead: boolean;
  readonly held: boolean;
  readonly ready: boolean;
  readonly working: boolean;
  readonly tasks: string[];
  use(profile: string | null): Promise<void>;
  continueWith(move: { profile: string | null; note: string; text(stoppedTasks: string[]): string }): Promise<void>;
}

export interface UsageProfile {
  payload: Record<string, unknown> | null;
  sessions: number;
  names: string;
  age_seconds: number;
}

export interface UsageReport {
  api: Record<string, unknown> | null;
  api_age_seconds: number;
  latest: Record<string, unknown> | null;
  profiles: UsageProfile[];
}

export interface UsageSource {
  read(refresh: boolean): Promise<UsageReport>;
}

export interface DaemonRequest {
  method: string;
  params: Record<string, unknown>;
  clientId: string | null;
}

export type DaemonInterceptor = (request: DaemonRequest, next: (request?: DaemonRequest) => Promise<unknown>) => unknown;

export interface DaemonStorage {
  get<T = unknown>(key: string): T | null;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  keys(): string[];
}

export type DaemonWhen = { every: number } | { at: string };

export interface DaemonAgent {
  id: string;
  name: string;
  command: string;
  args?: string[];
  login?: string;
  install?: string;
  protocol?: "acp" | "codex" | "pi";
  env?: Record<string, string>;
  files?: { instructions: string[]; config: [kind: AgentUiConfigFile["kind"], path: string][] };
  connect?(config: LinkConfig, host: LinkHost): AgentLink;
}

export interface DaemonPaneKind {
  opened(pane: PaneInfo): void | Dispose;
}

export interface DaemonApi {
  readonly id: string;
  readonly root: string;
  language(): string;
  t(key: string, values?: Record<string, string | number>): string;
  readonly paths: PluginPaths;
  readonly events: DaemonEvents;
  readonly talks: Talks;
  config(): HandlerConfig;
  section<T extends object = Record<string, unknown>>(name: string): T;
  onConfig(listener: () => void): Dispose;
  registerMethod(name: string, handler: DaemonMethod, options?: DaemonMethodOptions): Dispose;
  readonly storage: DaemonStorage;
  intercept(method: string, handler: DaemonInterceptor, options?: PluginOrder): Dispose;
  schedule(name: string, when: DaemonWhen, run: () => unknown): Dispose;
  registerAgent(agent: DaemonAgent): Dispose;
  registerPaneKind(entrypoint: string, kind: DaemonPaneKind): Dispose;
  provide<T>(service: string, version: string, value: T): Dispose;
  use<T = unknown>(service: string, version?: string): T | null;
  onService<T = unknown>(service: string, version: string, listener: (value: T | null) => void): Dispose;
  spawn(file: string, args?: string[], options?: DaemonSpawnOptions): ChildProcess;
  worker(file: string, data?: unknown): Worker;
  snapshot(): SessionSnapshot;
  pane(id: string): PaneInfo | null;
  terminal(paneId: string): DaemonTerminal | null;
  panes(): PaneInfo[];
  environment(): Record<string, string>;
  request<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T>;
  tables(name: string): PluginTable[];
  onPluginsChanged(listener: () => void): Dispose;
  teamSettings(workspaceId: string): Record<string, unknown>;
  registerTeamSetting(key: string, read: (value: unknown) => unknown): Dispose;
  registerTabRoles(find: TabRoleFinder): Dispose;
  registerTalkPatterns(patterns: TalkPatterns): Dispose;
  registerUsageSource(source: UsageSource): Dispose;
  registerAgentProfiles(agent: string, profiles: AgentProfiles): Dispose;
  registerClaudeProfiles(profiles: ClaudeProfiles): Dispose;
  claudeSessions(): ClaudeSession[];
  usageOf(profile: string | null): Record<string, { used: number; resets_at: number; hit?: boolean }>;
  userName(): Promise<string>;
  log(message: string): void;
  onDispose(run: Dispose): Dispose;
}

export interface DaemonModule {
  activate(api: DaemonApi): void | Dispose | Promise<void | Dispose>;
}

export interface CliApi {
  readonly root: string;
  readonly paths: PluginPaths;
  config(): HandlerConfig;
  section<T extends object = Record<string, unknown>>(name: string): T;
  request<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T>;
  out(text: string): void;
  err(text: string): void;
}

export interface CliModule {
  run(args: string[], cli: CliApi): number | Promise<number>;
}
