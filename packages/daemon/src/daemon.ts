import { InterceptChains } from "@handler/shared/intercept-chain";
import type { DaemonRequest } from "@handler/shared/plugin-daemon";
import { tr } from "@handler/shared/i18n";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import {
  HANDLER_VERSION,
  HERDR_VERSION,
  PROTOCOL_VERSION,
  groupStatus,
  holdKeyOf,
  shownStatus,
  type EventEnvelope,
  type NewAgentPermissionMode,
  type AgentView,
  type DaemonMethodOptions,
  type LayoutNode,
  type PaneInfo,
  type PaneKind,
  type PluginPaneInfo,
  type PaneLayoutRect,
  type PaneLayoutSnapshot,
  type ResponseResult,
  type SessionSnapshot,
  type SplitDirection,
  type TabInfo,
  type TabRole,
  type TabSideInfo,
  type TabLayoutEvent,
  type WorkspaceInfo,
  os,
  recordError,
} from "@handler/shared";
import { WindowPasses } from "./window-passes.js";
import { ApiFailure, SessionState, unavailableDirectoryError, isDirectory, isPopupPane, isSidePane, leafPaneIds, type PaneState, type TabState, type WorkspaceState, type WorkspaceKind } from "./state.js";
import { AttachRegistry } from "./attach.js";
import { canonical } from "./methods/worktrees.js";
import type { PaneSizes } from "./pane-sizes.js";
import { teamFolder } from "./team-settings.js";
import type { CellPixels } from "./kitty.js";
import { PaneTerminal, setCellPixels } from "./terminal.js";
import { DEFAULT_TERMINAL_CONFIG, newTerminalCwd, type TerminalConfig } from "./terminal-config.js";
import { MetadataTokens, SequenceTracker } from "./metadata.js";
import { processCwds } from "./persist.js";
import { foregroundGroups, processNames } from "./agent/process.js";
import type { HolderLink } from "./holder/link.js";
import { SshAgentRegistry, agentPathFor } from "./ssh-agent.js";
import { paneRects, programSize, splitBorders, splitPathId, validSplitRatio } from "./layout.js";
import { runFileEnv } from "./typed-command.js";
import { FOREGROUND_TICK_MS, ForegroundWatch, movedSince } from "./foreground-watch.js";
import { ClosedTabs } from "./methods/closed.js";
import { tabRole } from "./tab-roles.js";
import type { PaneScreen } from "./outbox.js";
import type { AgentRuntimeSink } from "./agent/runtime-port.js";
import type { AgentPaneHost } from "./agent/runtime/host.js";

export type Params = Record<string, unknown>;

export interface DaemonOptions {
  socketPath: string;
  sessionPath: string;
  binPath: string | null;
  initialHistory?: Map<string, string>;
  holder?: HolderLink | null;
  terminalConfig?: TerminalConfig;
  newAgentPermissionMode?: NewAgentPermissionMode;
  todoTools?: boolean;
  remoteControl?: boolean;
  resumePanes?: Set<string>;
}

export type EventAudience = "window" | "api";

export interface DaemonEvents {
  cwds: [cwds: Map<number, string>];
  event: [EventEnvelope, audience?: EventAudience];
  output: [string, string, number];
  stop: [];
  dirty: [];
  automatic_dirty: [];
  window_attached: [clientId: string];
  window_gone: [clientId: string];
  popup_pane_closed: [paneId: string];
  pane_exit_checkpoint: [];
  pane_exit_checkpointed: [];
}

export type MethodContext = { clientId: string | null; gone?: () => boolean; requestId?: string; fromApp?: () => Promise<boolean>; plugin?: string };

export type MethodHandler = (params: Params, context: MethodContext) => Promise<ResponseResult> | ResponseResult;

export type PaneInfoHook = (pane: PaneState, info: PaneInfo) => void;

export interface OpenPaneRequest {
  size?: { cols: number; rows: number };
  placement: "split" | "tab" | "workspace";
  targetPaneId?: string;
  workspaceId?: string;
  direction?: SplitDirection;
  ratio?: number | null;
  focus: boolean;
  cwd: string;
  kind?: PaneKind;
  label?: string | null;
  tabLabel?: string | null;
  workspaceLabel?: string | null;
  workspaceKind?: WorkspaceKind;
  env?: Record<string, string>;
  argv?: string[] | null;
  plugin?: PluginPaneInfo | null;
  automatic?: boolean;
}

export interface OpenPaneResult {
  pane: PaneState;
  tab: TabState;
  workspace: WorkspaceState;
}

const FOCUS_EVENTS = new Set(["workspace_focused", "tab_focused", "pane_focused"]);
const SHOWS_CWD = new Set(["pane.get", "pane.list", "pane.current", "agent.get", "agent.list", "session.snapshot"]);
const FOLLOWS_CWD = new Set(["pane.split", "tab.create", "workspace.create", "layout.apply", "agent.start", "agent.ui.open"]);
const HANGUP_WINDOW_MS = 5_000;
const MAX_LISTENERS = 100;
const FAILURES_KEPT = 200;
const EXIT_INPUT_WINDOW_MS = 5_000;
const AGENT_EXIT_WAIT_MS = 3_000;

const DEFAULT_AREA: PaneLayoutRect = { x: 0, y: 0, width: 200, height: 50 };
const CLIENT_PANE_SIZE = { cols: 80, rows: 24 };
const MIN_PANE_SIZE = { cols: 2, rows: 1 };

export function compact<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) {
    if (value[key] === null || value[key] === undefined) delete value[key];
  }
  return value;
}

function terminalStartError(reason: string): string {
  return tr("daemon.couldnt_open_a_terminal_if_too", { reason });
}

export class Daemon extends EventEmitter<DaemonEvents> {
  readonly terminals = new Map<string, PaneTerminal>();
  readonly paneInfoHooks: PaneInfoHook[] = [];
  private readonly failures = new Set<string>();
  readonly closedTabs = new ClosedTabs(this);
  workLineOf: (workspace: WorkspaceState) => string | null = () => null;
  agentInfos: () => unknown[] = () => [];
  agentRuntimeSink: AgentRuntimeSink | null = null;
  agentPanes: AgentPaneHost | null = null;
  liveHandoff: ((params: Params) => Promise<ResponseResult>) | null = null;
  saveNow: () => Promise<void> = async () => undefined;
  buildId: string | null = null;
  claudeCommandHandler: ((pane: PaneState, commandLine: string) => Promise<boolean>) | null = null;
  readonly paneEnv = new Map<string, Record<string, string>>();
  readonly openingForHerdrPlugin = new AsyncLocalStorage<boolean>();
  herdrPlugins: { any(): boolean; has(pluginId: string): boolean; paneEnvironment(pane: PaneState): Record<string, string> } | null = null;
  readonly rightClickPassthrough = new Set<string>();
  readonly paneAliases = new Map<string, string>();
  readonly foregroundCwds = new Map<string, string>();
  readonly foregroundPrograms = new Map<string, string>();
  sshAgents: SshAgentRegistry | null = null;
  private foregroundTimer: NodeJS.Timeout | null = null;
  private readingCwds: Promise<void> | null = null;
  private nextCwds: Promise<void> | null = null;
  private cwdsReadAt = 0;
  private notingFocus = false;
  private toldFocus: { paneId: string; index: number; count: number } | null = null;
  readonly workspaceWorktrees = new Map<string, { repo_key: string; repo_name: string; repo_root: string; checkout_path: string; is_linked_worktree: boolean }>();
  attachedClients = 0;
  answering = 0;
  stopping = false;
  private hangupAt: number | null = null;
  readonly overlayRestore = new Map<string, { tabId: string; focusedPaneId: string; zoomed: boolean }>();
  private readonly methods = new Map<string, MethodHandler>();
  private area: PaneLayoutRect = DEFAULT_AREA;
  terminalConfig: TerminalConfig;
  readonly windowPasses = new WindowPasses();
  newAgentPermissionMode: NewAgentPermissionMode;
  todoTools: boolean;
  remoteControl: boolean;

  constructor(
    readonly state: SessionState,
    readonly options: DaemonOptions,
  ) {
    super();
    this.setMaxListeners(MAX_LISTENERS);
    this.terminalConfig = options.terminalConfig ?? DEFAULT_TERMINAL_CONFIG;
    this.newAgentPermissionMode = options.newAgentPermissionMode ?? "auto";
    this.todoTools = options.todoTools ?? true;
    this.remoteControl = options.remoteControl ?? false;
  }

  readonly attaches = new AttachRegistry(this);
  windowSizes: PaneSizes | null = null;
  agentView: AgentView | null = null;

  showAgentView(view: AgentView | null): void {
    this.agentView = view;
    this.publish("agents_view_updated", { view }, "window");
  }

  requirePlugin: ((pluginId: string) => void) | null = null;
  agentPane: ((name: string) => PaneState | null) | null = null;
  private readonly sizesBeforeAttach = new Map<string, { cols: number; rows: number }>();

  wantPaneSize(clientId: string, paneId: string, size: { cols: number; rows: number } | null): void {
    const terminal = this.terminals.get(paneId);
    if (!terminal) {
      if (!size) this.windowSizes?.want(clientId, paneId, { cols: 0, rows: 0 });
      this.sizesBeforeAttach.delete(paneId);
      return;
    }
    if (size && !this.sizesBeforeAttach.has(paneId)) this.sizesBeforeAttach.set(paneId, { cols: terminal.cols, rows: terminal.rows });
    this.windowSizes?.want(clientId, paneId, size ?? { cols: 0, rows: 0 });
    if (size) return;
    const before = this.sizesBeforeAttach.get(paneId);
    this.sizesBeforeAttach.delete(paneId);
    if (before && this.attachedClients === 0) terminal.resize(before.cols, before.rows);
  }

  pluginMethod: ((method: string) => MethodHandler | null) | null = null;

  registerMethods(table: Record<string, MethodHandler>): void {
    for (const [name, handler] of Object.entries(table)) this.methods.set(name, handler);
  }

  readonly methodOptions = new Map<string, DaemonMethodOptions>();
  readonly intercepts = new InterceptChains((owner, method, error) => recordError(`plugin:${owner} intercept ${method}`, error, null));
  pluginCode: { readonly ready: Promise<void>; readonly settling: boolean; expect(): void; close(): void } | null = null;

  addMethod(name: string, handler: MethodHandler, options: DaemonMethodOptions = {}): () => void {
    if (this.methods.has(name)) throw new Error(`method ${name} is already registered`);
    this.methods.set(name, handler);
    this.methodOptions.set(name, options);
    return () => {
      this.methods.delete(name);
      this.methodOptions.delete(name);
    };
  }

  hasMethod(method: string): boolean {
    return this.methods.has(method);
  }

  methodNames(): string[] {
    return [...this.methods.keys()];
  }

  start(): void {
    if (os.name !== "windows") {
      this.sshAgents = new SshAgentRegistry(agentPathFor(this.options.socketPath), process.env.SSH_AUTH_SOCK ?? null);
      void this.sshAgents.start().catch((err: Error) => console.error(`ssh agent relay: ${err.message}`));
    }
    for (const pane of this.state.panes.values()) {
      try {
        this.spawnTerminal(pane);
      } catch (err) {
        console.error(`pane ${pane.id}: restore failed: ${(err as Error).stack}`);
        pane.restoreError = (err as Error).message;
      }
    }
    const watch = new ForegroundWatch();
    this.foregroundTimer = setInterval(() => {
      if (!this.readingCwds && watch.due(this.terminals, Date.now())) void this.refreshForegroundCwds();
    }, FOREGROUND_TICK_MS);
    this.foregroundTimer.unref();
  }

  private followTypedCwds(): Promise<void> {
    if ([...this.terminals.values()].some((terminal) => movedSince(terminal, this.cwdsReadAt))) return this.refreshForegroundCwds();
    return this.readingCwds ?? Promise.resolve();
  }

  refreshForegroundCwds(): Promise<void> {
    if (!this.readingCwds) {
      this.readingCwds = this.readForegroundCwds().finally(() => {
        this.readingCwds = null;
      });
      return this.readingCwds;
    }
    this.nextCwds ??= this.readingCwds.finally(() => {
      this.nextCwds = null;
      return this.refreshForegroundCwds();
    });
    return this.nextCwds;
  }

  private async readForegroundCwds(): Promise<void> {
    this.cwdsReadAt = Date.now();
    const leaders = new Map<number, string>();
    const live = [...this.terminals].filter(([, terminal]) => !terminal.exited && terminal.pid > 0);
    const groups = await foregroundGroups(live.map(([, terminal]) => terminal.pid));
    for (const [paneId, terminal] of live) leaders.set(groups.get(terminal.pid) ?? terminal.pid, paneId);
    const shells = new Set(live.map(([, terminal]) => terminal.pid));
    const [cwds, names] = await Promise.all([processCwds([...new Set([...leaders.keys(), ...shells])]), processNames([...leaders.keys()].filter((pid) => !shells.has(pid)))]);
    if (cwds.size === 0) return;
    this.emit("cwds", cwds);
    for (const [pid, paneId] of leaders) {
      const cwd = cwds.get(pid);
      const before = this.foregroundCwds.get(paneId);
      const program = names.get(pid);
      const programChanged = program !== this.foregroundPrograms.get(paneId);
      if (program) this.foregroundPrograms.set(paneId, program);
      else this.foregroundPrograms.delete(paneId);
      if (cwd) this.foregroundCwds.set(paneId, cwd);
      else this.foregroundCwds.delete(paneId);
      const pane = this.state.panes.get(paneId);
      if ((programChanged || (before !== undefined && before !== cwd)) && pane && !isPopupPane(pane)) {
        this.publish("pane_updated", { pane: this.paneInfo(pane) });
      }
    }
    for (const paneId of [...this.foregroundCwds.keys()]) if (!this.terminals.has(paneId)) this.foregroundCwds.delete(paneId);
    for (const paneId of [...this.foregroundPrograms.keys()]) if (!this.terminals.has(paneId)) this.foregroundPrograms.delete(paneId);
  }

  async dispatch(method: string, params: Params, context: MethodContext): Promise<ResponseResult> {
    if (!this.methods.has(method) || typeof params.profile === "string") await this.pluginCode?.ready;
    const handler = this.methods.get(method) ?? this.pluginMethod?.(method);
    if (!handler) {
      const expected = this.methodNames().map((name) => `\`${name}\``).join(", ");
      throw new ApiFailure("invalid_request", `invalid request: unknown variant \`${method}\`, expected one of ${expected}`);
    }
    if (FOLLOWS_CWD.has(method) && typeof params.cwd !== "string") await this.refreshSourceCwds(params);
    if (context.clientId === null && SHOWS_CWD.has(method)) await this.followTypedCwds();
    try {
      if (!this.intercepts.has(method)) return await handler(params, context);
      const answer = await this.intercepts.run<DaemonRequest, unknown>(method, { method, params, clientId: context.clientId }, (value) => handler(value.params, context), { from: context.plugin });
      if (answer === undefined) throw new ApiFailure("stopped_by_plugin", tr("plugins.a_plugin_stopped_this", { method }));
      return answer as ResponseResult;
    } finally {
      this.noteFocusSoon();
    }
  }

  private async refreshSourceCwds(params: Params): Promise<void> {
    const paneIds = [params.target_pane_id, params.pane_id].filter((id): id is string => typeof id === "string");
    const teams = [params.workspace_id, params.source_workspace_id].map((id) => this.state.workspaces.find((workspace) => workspace.id === id));
    for (const workspace of [...teams, this.state.focusedWorkspace()]) if (workspace) paneIds.push(this.focusedPaneIn(workspace));
    const panes = new Map<number, string>();
    for (const id of paneIds) {
      const terminal = this.terminals.get(id);
      if (terminal && !terminal.exited && terminal.pid > 0) panes.set(terminal.pid, id);
    }
    for (const [pid, cwd] of await processCwds([...panes.keys()])) {
      const pane = this.state.panes.get(panes.get(pid)!);
      if (!pane || pane.cwd === cwd) continue;
      pane.cwd = cwd;
      this.publish("pane_updated", { pane: this.paneInfo(pane) });
    }
  }

  get terminalArea(): PaneLayoutRect {
    if (this.attachedClients > 0) return this.area;
    return { x: 0, y: 0, width: this.terminalConfig.headlessCols, height: this.terminalConfig.headlessRows };
  }

  zoomedPaneSize(): { cols: number; rows: number } {
    const rect = this.terminalArea;
    return programSize([{ paneId: "", rect }], "", this.terminalConfig.chrome, true)!;
  }

  private newPaneSize(pane: PaneState): { cols: number; rows: number } {
    if (this.attachedClients > 0 || pane.popupId) return CLIENT_PANE_SIZE;
    const area = this.terminalArea;
    const tab = this.state.tab(pane.tabId);
    const panes = tab.zoomed && tab.focusedPaneId === pane.id ? [{ paneId: pane.id, rect: area }] : paneRects(tab.root, area);
    const { cols, rows } = programSize(panes, pane.id, this.terminalConfig.chrome, leafPaneIds(tab.root).length > 1) ?? { cols: area.width, rows: area.height };
    return { cols: Math.max(MIN_PANE_SIZE.cols, cols), rows: Math.max(MIN_PANE_SIZE.rows, rows) };
  }

  setCellPixels(size: CellPixels): void {
    if (setCellPixels(size)) for (const terminal of this.terminals.values()) terminal.tellPixels();
  }

  layoutSizes(root: LayoutNode): Map<LayoutNode, { cols: number; rows: number }> {
    const sizes = new Map<LayoutNode, { cols: number; rows: number }>();
    if (this.attachedClients > 0) return sizes;
    const leaves: LayoutNode[] = [];
    const numbered = (node: LayoutNode): LayoutNode => (node.type === "pane" ? { type: "pane", pane_id: String(leaves.push(node) - 1) } : { ...node, ratio: validSplitRatio(node.ratio), first: numbered(node.first), second: numbered(node.second) });
    const panes = paneRects(numbered(root), this.terminalArea);
    for (const { paneId } of panes) sizes.set(leaves[Number(paneId)]!, programSize(panes, paneId, this.terminalConfig.chrome, panes.length > 1)!);
    return sizes;
  }

  setTerminalArea(area: PaneLayoutRect): void {
    this.area = area;
  }

  openPane(request: OpenPaneRequest): OpenPaneResult {
    const paneRequest = { cwd: canonical(request.cwd), kind: request.kind, label: request.label ?? null, launchArgv: request.argv ?? null, plugin: request.plugin ?? null };
    let pane: PaneState;
    let tab: TabState;
    let workspace: WorkspaceState;
    if (request.placement === "workspace") {
      const created = this.state.createWorkspace(request.workspaceLabel ?? null, paneRequest, request.focus, request.workspaceKind ?? "team");
      ({ pane, tab, workspace } = created);
    } else if (request.placement === "tab") {
      const created = this.state.createTab(request.workspaceId!, request.tabLabel ?? null, paneRequest, request.focus);
      pane = created.pane;
      tab = created.tab;
      workspace = this.state.workspace(tab.workspaceId);
      if (request.focus) this.state.focusTab(tab.id);
    } else {
      pane = this.state.splitPane(request.targetPaneId!, request.direction ?? "right", validSplitRatio(request.ratio ?? 0.5), paneRequest, request.focus);
      tab = this.state.tab(pane.tabId);
      workspace = this.state.workspace(pane.workspaceId);
      if (request.focus) this.state.focusPane(pane.id);
    }
    if (this.openingForHerdrPlugin.getStore() && !request.plugin && !request.automatic) pane.openedByHerdrPlugin = true;
    if (request.env && Object.keys(request.env).length > 0) this.paneEnv.set(pane.id, request.env);
    this.spawnTerminal(pane, null, request.size);
    if (request.placement === "workspace") {
      this.publish("workspace_created", { workspace: this.workspaceInfo(workspace) });
      this.publish("tab_created", { tab: this.tabInfo(tab) });
      this.publish("pane_created", { pane: this.paneInfo(pane) });
    } else if (request.placement === "tab") {
      this.publish("tab_created", { tab: this.tabInfo(tab) });
      this.publish("pane_created", { pane: this.paneInfo(pane) });
    } else {
      this.publish("pane_created", { pane: this.paneInfo(pane) });
    }
    this.layoutChanged(tab);
    if (request.automatic) this.scheduleAutomaticSave();
    else this.scheduleSave();
    return { pane, tab, workspace };
  }

  async paneScreen(paneId: string, history?: number): Promise<PaneScreen> {
    const terminal = this.terminal(paneId);
    await terminal.flush();
    return { pane_id: paneId, cols: terminal.cols, rows: terminal.rows, data: terminal.serialize(history), revision: terminal.parsedRevision };
  }

  private stampedAt = 0;

  stateStamp(): number {
    this.stampedAt = Math.max(this.stampedAt + 1, Date.now());
    return this.stampedAt;
  }

  paneSizes(): Record<string, { cols: number; rows: number }> {
    return Object.fromEntries([...this.terminals].map(([paneId, { cols, rows }]) => [paneId, { cols, rows }]));
  }

  tabLayouts(): TabLayoutEvent[] {
    return this.state.workspaces.flatMap((w) => w.tabs.map((t) => this.tabLayout(t)));
  }

  snapshot(): SessionSnapshot {
    const workspace = this.state.focusedWorkspace();
    const tabs = this.state.workspaces.flatMap((w) => w.tabs);
    const panes = this.orderedPanes([...this.state.panes.values()]).map((p) => this.paneInfo(p));
    return {
      version: HERDR_VERSION,
      handler_version: HANDLER_VERSION,
      protocol: PROTOCOL_VERSION,
      focused_workspace_id: workspace?.id ?? null,
      focused_tab_id: workspace ? this.state.activeTab(workspace).id : null,
      focused_pane_id: this.state.focusedPaneId(),
      workspaces: this.state.workspaces.map((w) => this.workspaceInfo(w)),
      tabs: tabs.map((t) => this.tabInfo(t)),
      panes,
      layouts: tabs.map((t) => this.layoutSnapshot(t)),
      agents: this.agentInfos(),
      ...(this.agentView ? { agent_view: this.agentView } : {}),
    };
  }

  async shutdown(): Promise<void> {
    if (this.foregroundTimer) clearInterval(this.foregroundTimer);
    this.sshAgents?.stop();
    await this.agentPanes?.shutdown();
    for (const terminal of this.terminals.values()) terminal.kill();
    this.terminals.clear();
  }

  terminal(paneId: string): PaneTerminal {
    const terminal = this.terminals.get(paneId);
    if (!terminal) throw new ApiFailure("pane_not_found", `pane ${paneId} not found`);
    return terminal;
  }

  private readonly lostPanes = new Map<string, string | null>();

  herdrEnvironment(pane: PaneState): Record<string, string> {
    return pane.openedByHerdrPlugin ? (this.herdrPlugins?.paneEnvironment(pane) ?? {}) : {};
  }

  spawnTerminal(pane: PaneState, pastOutput: string | null = null, size = this.newPaneSize(pane)): void {
    if (pane.kind === "plugin" || pane.restoreError) return;
    if (pane.kind === "agent") {
      this.agentPanes?.spawn(pane);
      return;
    }
    const adopt = this.options.holder?.takePty(pane.id) ?? null;
    if (!adopt && this.options.resumePanes?.has(pane.id)) {
      pane.launchArgv = null;
      pane.plugin = null;
    }
    let terminal: PaneTerminal;
    try {
      terminal = new PaneTerminal(
        { workspaceId: pane.workspaceId, tabId: pane.tabId, paneId: isPopupPane(pane) ? null : pane.id, socketPath: this.options.socketPath, binPath: this.options.binPath },
        pane.cwd,
        size.cols,
        size.rows,
        {
          config: this.terminalConfig,
          env: { ...(this.sshAgents?.managed ? { SSH_AUTH_SOCK: this.sshAgents.path } : {}), ...(this.state.workspace(pane.workspaceId).kind === "team" ? {} : runFileEnv(pane.id)), ...this.herdrEnvironment(pane), ...this.paneEnv.get(pane.id) },
          argv: pane.launchArgv,
          initialHistory: pastOutput ?? this.options.initialHistory?.get(pane.id) ?? null,
          holder: this.options.holder ? { link: this.options.holder, key: pane.id } : null,
          adopt,
        },
      );
      this.options.initialHistory?.delete(pane.id);
    } catch (err) {
      pane.restoreError = terminalStartError((err as Error).message);
      console.error(`pane ${pane.id} failed to start: ${(err as Error).message}`);
      return;
    }
    this.terminals.set(pane.id, terminal);
    terminal.on("output", (data) => this.emit("output", pane.id, data, terminal.revision));
    terminal.on("title", () => {
      if (this.state.panes.has(pane.id) && !isPopupPane(pane)) this.publish("pane_updated", { pane: this.paneInfo(pane) });
    });
    terminal.on("failed", (reason) => {
      if (this.stopping || !this.state.panes.has(pane.id) || this.terminals.get(pane.id) !== terminal) return;
      console.error(`pane ${pane.id} failed to start: ${reason}`);
      if (pane.popupId || this.overlayRestore.has(pane.id)) {
        this.closePane(pane.id);
        return;
      }
      this.terminals.delete(pane.id);
      pane.restoreError = terminalStartError(reason);
      this.publish("pane_updated", { pane: this.paneInfo(pane) });
    });
    terminal.on("lost", () => {
      if (this.stopping || !this.state.panes.has(pane.id) || this.terminals.get(pane.id) !== terminal) return;
      console.error(`pane ${pane.id} terminal ended with the holder: pid ${terminal.pid}`);
      if (isPopupPane(pane) || this.overlayRestore.has(pane.id)) {
        this.closePane(pane.id);
        return;
      }
      this.lostPanes.set(pane.id, null);
      const reason = this.options.holder?.unavailable ?? null;
      if (this.options.holder?.connected) this.reopenLostPane(pane.id);
      else if (reason) this.failLostPane(pane.id, reason);
    });
    terminal.on("exit", (exitCode, signal) => {
      if (this.stopping || !this.state.panes.has(pane.id) || this.terminals.get(pane.id) !== terminal) return;
      if (exitCode !== 0 || signal !== null) console.error(`pane ${pane.id} terminal ended: pid ${terminal.pid}, exit code ${exitCode}, signal ${signal ?? "none"}`);
      const checkpoint = !pane.popupId && !this.overlayRestore.has(pane.id) && this.exitWasInterrupted(pane, terminal, exitCode, signal);
      if (checkpoint) this.emit("pane_exit_checkpoint");
      if (!isPopupPane(pane)) this.publish("pane_exited", { pane_id: pane.id, workspace_id: pane.workspaceId });
      this.closePane(pane.id, true);
      if (checkpoint) this.emit("pane_exit_checkpointed");
    });
  }

  reopenLostPanes(): void {
    for (const paneId of [...this.lostPanes.keys()]) this.reopenLostPane(paneId);
  }

  failLostPanes(reason: string): void {
    for (const paneId of [...this.lostPanes.keys()]) this.failLostPane(paneId, reason);
  }

  private keepLostOutput(paneId: string): string | null {
    const terminal = this.terminals.get(paneId);
    if (!terminal) return this.lostPanes.get(paneId) ?? null;
    const output = terminal.pastOutput();
    this.terminals.delete(paneId);
    void terminal.kill();
    return output;
  }

  private reopenLostPane(paneId: string): void {
    const pane = this.state.panes.get(paneId);
    const output = this.keepLostOutput(paneId);
    this.lostPanes.delete(paneId);
    if (!pane) return;
    pane.restoreError = isDirectory(pane.cwd) ? null : unavailableDirectoryError();
    this.spawnTerminal(pane, output);
    this.publish("pane_cleared", { pane_id: pane.id, workspace_id: pane.workspaceId });
    this.publish("pane_updated", { pane: this.paneInfo(pane) });
  }

  private failLostPane(paneId: string, reason: string): void {
    const pane = this.state.panes.get(paneId);
    this.lostPanes.set(paneId, this.keepLostOutput(paneId));
    if (!pane) {
      this.lostPanes.delete(paneId);
      return;
    }
    pane.restoreError = reason;
    this.publish("pane_updated", { pane: this.paneInfo(pane) });
  }

  restartPane(pane: PaneState): void {
    const holder = this.options.holder;
    if (!isDirectory(pane.cwd)) {
      pane.restoreError = unavailableDirectoryError();
    } else if (holder && !holder.connected) {
      pane.restoreError = null;
      if (!this.lostPanes.has(pane.id)) this.lostPanes.set(pane.id, null);
      void holder.ready(true).catch(() => undefined);
    } else {
      pane.restoreError = null;
      this.spawnTerminal(pane);
    }
    this.publish("pane_updated", { pane: this.paneInfo(pane) });
  }

  noteHangup(): void {
    this.hangupAt = Date.now();
  }

  private exitWasInterrupted(pane: PaneState, terminal: PaneTerminal, exitCode: number, signal: number | null): boolean {
    const now = Date.now();
    if (signal !== null) return true;
    if (this.hangupAt !== null && now - this.hangupAt <= HANGUP_WINDOW_MS) return true;
    return pane.launchArgv === null && exitCode !== 0 && now - terminal.lastInputAt > EXIT_INPUT_WINDOW_MS;
  }

  async stopPaneProgram(paneId: string): Promise<() => void> {
    const pane = this.state.pane(paneId);
    const { agentSession, agentResume, agentRun, agentLimit, agentChat } = pane;
    const agentPid = this.agentPanes?.processId(paneId) ?? null;
    this.agentPanes?.kill(paneId);
    const terminal = this.terminals.get(paneId);
    this.terminals.delete(paneId);
    await Promise.all([terminal?.kill(), agentPid === null ? null : waitForExit(agentPid, AGENT_EXIT_WAIT_MS)]);
    return () => {
      if (this.state.panes.get(paneId) !== pane) return;
      if (pane.kind === "agent") Object.assign(pane, { agentSession, agentResume, agentRun, agentLimit, agentChat });
      this.spawnTerminal(pane);
      this.publish("pane_cleared", { pane_id: paneId, workspace_id: pane.workspaceId });
      this.publish("pane_updated", { pane: this.paneInfo(pane) });
    };
  }

  killTerminal(paneId: string): void {
    this.agentPanes?.kill(paneId);
    this.paneEnv.delete(paneId);
    this.lostPanes.delete(paneId);
    this.rightClickPassthrough.delete(paneId);
    const terminal = this.terminals.get(paneId);
    if (!terminal) return;
    this.terminals.delete(paneId);
    terminal.kill();
  }

  closePane(paneId: string, ended = false): void {
    const pane = this.state.pane(paneId);
    if (isPopupPane(pane)) {
      this.state.panes.delete(paneId);
      this.killTerminal(paneId);
      this.publish("pane_closed", { pane_id: pane.id, workspace_id: pane.workspaceId }, "window");
      this.emit("popup_pane_closed", paneId);
      return;
    }
    const tab = this.state.tab(pane.tabId);
    const workspaceBefore = this.workspaceInfo(this.state.workspace(pane.workspaceId));
    const wasFocusedInTab = tab.focusedPaneId === paneId;
    const closed = this.state.removePane(paneId);
    this.killTerminal(paneId);
    const overlay = this.overlayRestore.get(paneId);
    if (overlay) {
      this.overlayRestore.delete(paneId);
      if (wasFocusedInTab && !closed.closedTabId && this.state.panes.has(overlay.focusedPaneId) && tab.id === overlay.tabId) {
        tab.focusedPaneId = overlay.focusedPaneId;
        tab.zoomed = overlay.zoomed;
      }
    }
    const audience = ended ? "window" : undefined;
    this.publish("pane_closed", { pane_id: pane.id, workspace_id: pane.workspaceId }, audience);
    if (closed.closedWorkspaceId) {
      this.publish("workspace_closed", { workspace_id: closed.closedWorkspaceId, workspace: workspaceBefore }, audience);
    } else if (closed.closedTabId) {
      this.publish("tab_closed", { tab_id: closed.closedTabId, workspace_id: pane.workspaceId }, "window");
    } else {
      this.layoutChanged(tab);
    }
    this.scheduleSave();
  }

  ensureDefaultWorkspace(): void {
    if (this.state.workspaces.length > 0) return;
    this.openPane({ placement: "workspace", focus: true, cwd: this.newTerminalCwd(null), automatic: true });
  }

  layoutChanged(tab: TabState): void {
    this.publish("layout_updated", { layout: this.layoutSnapshot(tab) });
  }

  override emit<K extends keyof DaemonEvents>(name: K, ...given: DaemonEvents[K]): boolean {
    const listeners = this.rawListeners(name) as ((...args: DaemonEvents[K]) => void)[];
    for (const listener of listeners) this.contain(`on ${name}`, () => listener.apply(this, given));
    return listeners.length > 0;
  }

  contain(where: string, run: () => void): void {
    try {
      run();
    } catch (err) {
      this.noteFailure(where, err);
    }
  }

  noteFailure(where: string, err: unknown): void {
    const key = `${where}: ${(err as Error)?.message ?? String(err)}`;
    if (this.failures.has(key)) return;
    if (this.failures.size >= FAILURES_KEPT) this.failures.clear();
    this.failures.add(key);
    console.error(`${where}: ${(err as Error)?.stack ?? String(err)}`);
  }

  publish(event: string, data: Record<string, unknown>, audience: EventAudience | undefined = FOCUS_EVENTS.has(event) ? "window" : undefined): void {
    this.emit("event", { event, data: { type: event, ...data } }, audience);
    this.noteFocusSoon();
  }

  private noteFocusSoon(): void {
    if (this.notingFocus) return;
    this.notingFocus = true;
    queueMicrotask(() => {
      this.notingFocus = false;
      this.noteFocus();
    });
  }

  private noteFocus(): void {
    const workspace = this.state.focusedWorkspace();
    const paneId = this.state.focusedPaneId();
    if (!workspace || !paneId) return;
    const told = this.toldFocus;
    const now = { paneId, index: this.state.workspaces.indexOf(workspace), count: this.state.workspaces.length };
    this.toldFocus = now;
    if (told?.paneId === paneId && (told.index === now.index || told.count !== now.count)) return;
    this.publish("workspace_focused", { workspace_id: workspace.id }, "api");
    this.publish("tab_focused", { tab_id: this.state.activeTab(workspace).id, workspace_id: workspace.id }, "api");
    this.publish("pane_focused", { pane_id: paneId, workspace_id: workspace.id }, "api");
  }

  requireFocusedWorkspace(): WorkspaceState {
    const workspace = this.state.focusedWorkspace();
    if (!workspace) throw new ApiFailure("workspace_not_found", "no active workspace");
    return workspace;
  }

  focusedPaneIn(workspace: WorkspaceState): string {
    return this.state.activeTab(workspace).focusedPaneId;
  }

  paneCwd(paneId: string): string | null {
    return this.state.panes.get(paneId)?.cwd ?? null;
  }

  focusedCwdIn(workspace: WorkspaceState | null): string {
    return this.newTerminalCwd(workspace ? this.paneCwd(this.focusedPaneIn(workspace)) : null);
  }

  teamCwd(workspace: WorkspaceState): string {
    return teamFolder(workspace.settings) ?? this.focusedCwdIn(workspace);
  }

  newTerminalCwd(follow: string | null): string {
    return newTerminalCwd(this.terminalConfig.newCwd, follow);
  }

  orderedPanes(panes: PaneState[]): PaneState[] {
    const order = this.state.workspaces.flatMap((w) => w.tabs.flatMap((t) => leafPaneIds(t.root)));
    return [...panes].filter((p) => order.includes(p.id)).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  }

  workspacePanes(workspace: WorkspaceState): PaneState[] {
    return workspace.tabs.flatMap((t) => leafPaneIds(t.root)).map((id) => this.state.panes.get(id)).filter((p): p is PaneState => !!p);
  }

  private statusAmong(panes: PaneState[]): Pick<TabInfo, "agent_status" | "agent_limit"> {
    const infos = panes.filter((pane) => holdKeyOf(this.state.sidebar.collapsedSpaceKeys, pane.id) === null).map((pane) => this.paneInfo(pane));
    const status = groupStatus(infos.map(shownStatus));
    if (status !== "limit") return { agent_status: status };
    const { agent_status, agent_limit } = infos.find((info) => info.agent_limit)!;
    return { agent_status, agent_limit };
  }

  workspaceInfo(workspace: WorkspaceState): WorkspaceInfo {
    const panes = this.workspacePanes(workspace);
    return compact({
      workspace_id: workspace.id,
      kind: workspace.kind,
      number: this.state.workspaces.indexOf(workspace) + 1,
      label: this.state.workspaceLabel(workspace),
      focused: workspace.id === this.state.focusedWorkspaceId,
      pane_count: panes.length,
      tab_count: workspace.tabs.length,
      active_tab_id: workspace.activeTabId,
      ...this.statusAmong(panes),
      tokens: this.workspaceTokens(workspace),
      worktree: this.workspaceWorktrees.get(workspace.id) ?? null,
      settings: workspace.settings,
      work_line: this.workLineOf(workspace),
    });
  }

  readonly workspaceMetadata = new Map<string, { tokens: MetadataTokens; sequences: SequenceTracker }>();

  workspaceMetadataFor(workspaceId: string): { tokens: MetadataTokens; sequences: SequenceTracker } {
    let entry = this.workspaceMetadata.get(workspaceId);
    if (!entry) {
      entry = { tokens: new MetadataTokens(), sequences: new SequenceTracker() };
      this.workspaceMetadata.set(workspaceId, entry);
    }
    return entry;
  }

  workspaceTokens(workspace: WorkspaceState): Record<string, string> | undefined {
    const entry = this.workspaceMetadata.get(workspace.id);
    if (!entry) return undefined;
    entry.tokens.expire();
    return entry.tokens.values();
  }

  tabRole(tab: TabState): TabRole | null {
    return tabRole(tab.workspaceId, this.state.tabLabel(tab));
  }

  tabInfo(tab: TabState): TabInfo {
    const workspace = this.state.workspace(tab.workspaceId);
    const panes = leafPaneIds(tab.root).map((id) => this.state.panes.get(id)).filter((p): p is PaneState => !!p);
    const autoLabel = tab.customName ? null : this.automaticTabLabel(tab);
    const role = this.tabRole(tab);
    return {
      tab_id: tab.id,
      workspace_id: tab.workspaceId,
      number: tab.number,
      label: this.state.tabLabel(tab),
      ...(autoLabel ? { auto_label: autoLabel } : {}),
      ...(role ? { role } : {}),
      focused: workspace.id === this.state.focusedWorkspaceId && workspace.activeTabId === tab.id,
      pane_count: panes.length,
      ...this.statusAmong(panes),
      ...(tab.side ? { side: this.sideInfo(tab) } : {}),
    };
  }

  sideInfo(tab: TabState): TabSideInfo {
    const side = this.state.side(tab);
    const consoleId = side.consolePaneId;
    return {
      view: side.view,
      folder: side.folder,
      console_pane_id: consoleId,
      console_cwd: consoleId ? this.paneCwd(consoleId) : null,
      console_busy: consoleId !== null && this.foregroundPrograms.has(consoleId),
    };
  }

  private workPane(tab: TabState): PaneState | undefined {
    const panes = leafPaneIds(tab.root).map((id) => this.state.panes.get(id)).filter((pane): pane is PaneState => !!pane && !isSidePane(pane));
    return panes.find((pane) => pane.kind === "agent") ?? panes[0];
  }

  private automaticTabLabel(tab: TabState): string | null {
    const focused = this.state.panes.get(tab.focusedPaneId);
    const working = focused?.kind === "plugin" ? this.workPane(tab) : undefined;
    const pane = working && (working.kind === "agent" || isSidePane(focused!)) ? working : focused;
    if (!pane) return null;
    if (pane.kind === "plugin") return pane.plugin?.title ?? pane.label;
    const info = this.paneInfo(pane);
    const title = [info.title, info.terminal_title_stripped, info.display_agent, info.agent, info.foreground_program].find((value) => value && value.trim().length > 0);
    if (title) return title.trim();
    if (pane.sideOf) return tr("side.console");
    return leafPaneIds(tab.root).flatMap((id) => this.state.panes.get(id)?.plugin?.title ?? [])[0] ?? null;
  }

  paneInfo(pane: PaneState): PaneInfo {
    const terminal = this.terminals.get(pane.id);
    const title = terminal?.title ?? null;
    const workspace = this.state.workspace(pane.workspaceId);
    const focused = workspace.id === this.state.focusedWorkspaceId && workspace.activeTabId === pane.tabId && this.state.tab(pane.tabId).focusedPaneId === pane.id;
    const info: PaneInfo = {
      pane_id: pane.id,
      terminal_id: pane.terminalId,
      workspace_id: pane.workspaceId,
      tab_id: pane.tabId,
      focused,
      parent_pane_id: pane.parentPaneId ?? null,
      cwd: pane.cwd,
      foreground_cwd: this.foregroundCwds.get(pane.id) ?? (terminal && !terminal.exited ? pane.cwd : null),
      foreground_program: this.foregroundPrograms.get(pane.id) ?? null,
      restore_error: pane.restoreError,
      label: pane.label,
      agent: pane.agentChat?.agent ?? null,
      title: null,
      terminal_title: title,
      terminal_title_stripped: title === null ? null : stripTitle(title),
      display_agent: null,
      agent_status: "unknown",
      agent_session: pane.agentSession ? { source: pane.agentSession.source, agent: pane.agentSession.agent, kind: pane.agentSession.kind, value: pane.agentSession.value } : null,
      scroll: terminal ? terminal.scrollInfo() : null,
      revision: terminal?.revision ?? 0,
      kind: pane.kind,
      ...(pane.sideOf ? { side_of_tab_id: pane.sideOf } : {}),
    } as PaneInfo;
    for (const hook of this.paneInfoHooks) this.contain(`pane ${pane.id}`, () => hook(pane, info));
    compact(info);
    if (info.state_labels && Object.keys(info.state_labels).length === 0) delete info.state_labels;
    if (info.tokens && Object.keys(info.tokens).length === 0) delete info.tokens;
    return info;
  }

  tabLayout(tab: TabState): TabLayoutEvent {
    return { workspace_id: tab.workspaceId, tab_id: tab.id, root: tab.root, focused_pane_id: tab.focusedPaneId, zoomed: tab.zoomed };
  }

  layoutSnapshot(tab: TabState): PaneLayoutSnapshot {
    const area = this.terminalArea;
    return {
      workspace_id: tab.workspaceId,
      tab_id: tab.id,
      zoomed: tab.zoomed,
      area,
      focused_pane_id: tab.focusedPaneId,
      panes: paneRects(tab.root, area).map((p) => ({ pane_id: p.paneId, focused: p.paneId === tab.focusedPaneId, rect: p.rect })),
      splits: splitBorders(tab.root, area).map((s, index) => ({ id: splitPathId(index, s.path), direction: s.direction, ratio: s.ratio, rect: s.area })),
    };
  }

  scheduleSave(): void {
    this.emit("dirty");
  }

  scheduleAutomaticSave(): void {
    this.emit("automatic_dirty");
  }
}

async function waitForExit(pid: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export function stripTitle(title: string): string | null {
  const trimmed = title.trim();
  const stripped = trimmed.replace(/^[\u2800-\u28ff·✢✳✶✻✽◐◓◑◒](?=\s|$)/u, "").trim();
  return stripped.length > 0 ? stripped : null;
}
