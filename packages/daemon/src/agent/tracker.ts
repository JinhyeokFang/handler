import { AGENT_SOURCE, type AgentStatus, type EventEnvelope, type PaneInfo } from "@handler/shared";
import type { Daemon } from "../daemon.js";
import { MetadataTokens } from "../metadata.js";
import { leafPaneIds, type PaneState } from "../state.js";
import type { PaneTerminal } from "../terminal.js";
import { type Agent, type AgentState, parseAgentLabel } from "./agents.js";
import { AgentDetector, type DetectorSink } from "./detector.js";
import type { ProgramStatusReport } from "./program-status.js";
import type { AgentPaneRuntime, AgentRuntimeProvider, AgentRuntimeSink, RuntimeStatusReport } from "./runtime-port.js";
import { AgentTerminalState, type Mutation } from "./terminal-state.js";

export function paneAgentStatus(state: AgentState, seen: boolean): AgentStatus {
  if (state === "idle") return seen ? "idle" : "done";
  return state;
}

interface Presentation {
  title: string | null;
  displayAgent: string | null;
  stateLabels: Record<string, string>;
}

interface MetadataEntry {
  source: string;
  agent: string | null;
  appliesToSource: string | null;
  title: string | null;
  displayAgent: string | null;
  stateLabels: Record<string, string> | null;
  reportedAt: number;
  expiresAt: number | null;
}

interface PaneAgent {
  ts: AgentTerminalState;
  seen: boolean;
  stateChangeSeq: number | null;
  completionSeq: number | null;
  metadata: Map<string, MetadataEntry>;
  metadataSeqs: Map<string, number>;
  tokens: MetadataTokens;
  runtime: boolean;
  runtimeReport: { status: string; at: number; reason: string | null } | null;
}

export interface StatusWaiter {
  check(): void;
}

export class AgentTracker implements DetectorSink, AgentRuntimeSink {
  readonly detector: AgentDetector;
  private readonly panes = new Map<string, PaneAgent>();
  private nextSeq = 0;
  private provider: AgentRuntimeProvider | null = null;
  readonly waiters = new Set<StatusWaiter>();
  private readonly windows = new Map<string, Set<string> | null>();
  private hadWindow = false;

  constructor(readonly daemon: Daemon) {
    this.detector = new AgentDetector(daemon.terminals, this);
    daemon.paneInfoHooks.push((pane, info) => this.fillPaneInfo(pane, info));
    daemon.agentInfos = () => this.agentInfos();
    daemon.on("event", (event) => this.onDaemonEvent(event));
    daemon.on("window_attached", (clientId: string) => this.windowAttached(clientId));
    daemon.on("window_gone", (clientId: string) => this.windows.delete(clientId));
  }

  start(): void {
    for (const [paneId, terminal] of this.daemon.terminals) this.attachTerminal(paneId, terminal);
    this.detector.start();
    const timer = setInterval(() => this.reconcileManaged(), 250);
    timer.unref();
  }

  setRuntimeProvider(provider: AgentRuntimeProvider): void {
    this.provider = provider;
  }

  runtimeFor(paneId: string): AgentPaneRuntime | null {
    return this.provider?.runtime(paneId) ?? null;
  }

  runtimeProvider(): AgentRuntimeProvider | null {
    return this.provider;
  }

  entry(paneId: string): PaneAgent {
    let entry = this.panes.get(paneId);
    if (!entry) {
      entry = { ts: new AgentTerminalState(), seen: true, stateChangeSeq: null, completionSeq: null, metadata: new Map(), metadataSeqs: new Map(), tokens: new MetadataTokens(), runtime: false, runtimeReport: null };
      const pane = this.daemon.state.panes.get(paneId);
      if (pane) {
        const kind = pane.managedAgentKind ? parseAgentLabel(pane.managedAgentKind) : null;
        if (pane.agentName && kind) entry.ts.restoreManagedAgent(pane.agentName, kind);
        else if (pane.agentName) entry.ts.restoreAgentName(pane.agentName);
        if (pane.agentSession) entry.ts.persistedSession = { source: pane.agentSession.source, agent: pane.agentSession.agent, sessionRef: { kind: pane.agentSession.kind, value: pane.agentSession.value } };
        if (pane.agentResume) entry.ts.reportedResume = { ...pane.agentResume };
        if (pane.agentUnseen) entry.seen = false;
      }
      this.panes.set(paneId, entry);
    }
    return entry;
  }

  private attachTerminal(paneId: string, terminal: PaneTerminal): void {
    this.entry(paneId);
    this.detector.attach(paneId, terminal);
  }

  private onDaemonEvent(event: EventEnvelope): void {
    const data = event.data as Record<string, unknown>;
    switch (event.event) {
      case "pane_created": {
        const pane = data.pane as PaneInfo | undefined;
        const terminal = pane ? this.daemon.terminals.get(pane.pane_id) : undefined;
        if (pane && terminal) this.attachTerminal(pane.pane_id, terminal);
        break;
      }
      case "pane_closed":
        this.detector.detach(String(data.pane_id));
        this.panes.delete(String(data.pane_id));
        break;
      case "tab_closed":
      case "workspace_closed":
        for (const paneId of this.panes.keys()) {
          if (this.daemon.state.panes.has(paneId)) continue;
          this.detector.detach(paneId);
          this.panes.delete(paneId);
        }
        break;
      case "tab_focused":
      case "workspace_focused":
      case "pane_focused":
        this.markActiveTabSeen();
        break;
    }
    for (const waiter of this.waiters) waiter.check();
  }

  private activeTabPanes(): string[] {
    const workspace = this.daemon.state.focusedWorkspace();
    if (!workspace) return [];
    const tab = this.daemon.state.activeTab(workspace);
    return leafPaneIds(tab.root);
  }

  private windowAttached(clientId: string): void {
    this.hadWindow = true;
    if (!this.windows.has(clientId)) this.windows.set(clientId, null);
  }

  windowShows(clientId: string, paneIds: string[]): void {
    if (!this.windows.has(clientId)) return;
    this.windows.set(clientId, new Set(paneIds));
    for (const paneId of paneIds) this.markSeen(paneId);
  }

  private paneIsShown(paneId: string): boolean {
    if (!this.hadWindow) return this.activeTabPanes().includes(paneId);
    return [...this.windows.values()].some((shown) => (shown ? shown.has(paneId) : this.activeTabPanes().includes(paneId)));
  }

  markActiveTabSeen(): void {
    for (const paneId of this.activeTabPanes()) if (this.paneIsShown(paneId)) this.markSeen(paneId);
  }

  private setSeen(pane: PaneState | undefined, entry: PaneAgent, seen: boolean): void {
    if (entry.seen === seen) return;
    entry.seen = seen;
    if (!pane) return;
    pane.agentUnseen = !seen;
    this.daemon.emit("dirty");
  }

  markSeen(paneId: string): void {
    const entry = this.panes.get(paneId);
    if (!entry || entry.seen) return;
    const before = paneAgentStatus(entry.ts.state, entry.seen);
    const pane = this.daemon.state.panes.get(paneId);
    this.setSeen(pane, entry, true);
    const after = paneAgentStatus(entry.ts.state, entry.seen);
    if (pane && before !== after) this.publishStatus(pane, entry);
  }

  fullLifecycleActive(paneId: string): boolean {
    return this.panes.get(paneId)?.ts.fullLifecycleActive() ?? false;
  }

  selfReportedAgentActive(paneId: string): boolean {
    return this.panes.get(paneId)?.ts.selfReportedAgentActive() ?? false;
  }

  programStatusActive(paneId: string): boolean {
    return this.panes.get(paneId)?.ts.programStatusActive() ?? false;
  }

  programStatusReported(paneId: string, report: ProgramStatusReport, now: number): void {
    const entry = this.entry(paneId);
    if (entry.runtime) return;
    const wasActive = entry.ts.programStatusActive();
    const mutation = entry.ts.setProgramStatus(report.kind === "status" ? report.status : null, now);
    if (wasActive !== entry.ts.programStatusActive()) this.detector.resetDetection(paneId);
    this.apply(paneId, mutation, { suppressCompletion: report.kind === "clear" });
  }

  agentProcessDetected(paneId: string, agent: Agent, now: number): void {
    const entry = this.entry(paneId);
    this.apply(paneId, entry.ts.setDetectedAgentProcess(agent, now));
  }

  stateChanged(paneId: string, agent: Agent | null, state: AgentState, visibleBlocker: boolean, _visibleWorking: boolean, processExited: boolean, now: number): void {
    const entry = this.entry(paneId);
    if (entry.runtime) return;
    this.apply(paneId, entry.ts.setDetected(agent, state, visibleBlocker, processExited, now), { processExited });
  }

  reportedAgentShellReturned(paneId: string, now: number): void {
    const entry = this.panes.get(paneId);
    if (!entry) return;
    const wasActive = entry.ts.programStatusActive();
    const mutation = entry.ts.clearSelfReportedAgent(now);
    if (wasActive && !entry.ts.programStatusActive()) this.detector.resetDetection(paneId);
    this.apply(paneId, mutation, { suppressCompletion: true });
  }

  reportRuntimeStatus(paneId: string, report: RuntimeStatusReport): void {
    const entry = this.entry(paneId);
    entry.runtime = true;
    const now = Date.now();
    entry.runtimeReport = { status: report.status, at: now, reason: report.reason };
    if (entry.ts.detectedAgent !== report.agent || entry.ts.effectiveAgentLabel() === null) this.apply(paneId, entry.ts.setDetectedAgentProcess(report.agent, now));
    if (report.sessionId) {
      const mutation = entry.ts.setSessionRefForSessionStart(`${AGENT_SOURCE}${report.agent}`, report.agent, { kind: "id", value: report.sessionId }, now * 1000, report.sessionStartSource, now);
      if (mutation) this.apply(paneId, mutation);
    }
    this.apply(paneId, entry.ts.setDetected(report.agent, report.status, report.status === "blocked", false, now));
  }

  reportRuntimeExit(paneId: string): void {
    const entry = this.panes.get(paneId);
    if (!entry) return;
    const agent = entry.ts.effectiveKnownAgent() ?? entry.ts.detectedAgent;
    if (!agent) return;
    this.apply(paneId, entry.ts.setDetected(agent, "idle", false, true, Date.now()), { processExited: true });
    this.apply(paneId, entry.ts.setDetected(null, "unknown", false, false, Date.now()));
    entry.runtime = false;
  }

  apply(paneId: string, mutation: Mutation | null, options: { processExited?: boolean; suppressCompletion?: boolean } = {}): void {
    if (!mutation) return;
    const entry = this.panes.get(paneId);
    const pane = this.daemon.state.panes.get(paneId);
    if (!entry || !pane) return;
    const nameBefore = pane.agentName;
    const managedChanged = entry.ts.reconcileManagedAgent(Date.now(), options.processExited === true);
    const suppressAcquisition = entry.ts.finishAcquisition();
    const change = mutation.change;
    const previousSeen = entry.seen;
    if (change) {
      const suppress = options.suppressCompletion === true || (change.state === "idle" && suppressAcquisition);
      const completion = change.state === "idle" && (change.previousState === "working" || change.previousState === "blocked");
      if (change.previousState !== change.state) {
        this.nextSeq += 1;
        entry.stateChangeSeq = this.nextSeq;
        entry.completionSeq = !suppress && completion ? this.nextSeq : null;
      }
      if (change.state !== "idle" && change.state !== change.previousState) this.setSeen(pane, entry, true);
      else if (!suppress && completion) this.setSeen(pane, entry, this.paneIsShown(paneId));
    }
    this.syncPersistence(pane, entry);
    const nameChanged = nameBefore !== pane.agentName;
    if (mutation.sessionChanged || managedChanged || nameChanged) this.daemon.emit("dirty");
    if (nameChanged || mutation.sessionChanged) this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) });
    if (change) {
      if (change.previousAgentLabel !== change.agentLabel || mutation.agentReleased) {
        this.daemon.publish("pane_agent_detected", {
          pane_id: pane.id,
          workspace_id: pane.workspaceId,
          agent: mutation.agentReleased ? change.previousAgentLabel : change.agentLabel,
          released: mutation.agentReleased,
          final_status: mutation.agentReleased ? (options.suppressCompletion && change.previousState === "idle" ? "idle" : paneAgentStatus(change.state, entry.seen)) : null,
        });
      }
      if (paneAgentStatus(change.previousState, previousSeen) !== paneAgentStatus(change.state, entry.seen)) this.publishStatus(pane, entry, mutation.agentReleased ? change.previousAgentLabel : change.agentLabel);
    }
    for (const waiter of this.waiters) waiter.check();
  }

  private publishStatus(pane: PaneState, entry: PaneAgent, agent = entry.ts.effectiveAgentLabel()): void {
    const presentation = this.presentation(entry);
    const data: Record<string, unknown> = {
      pane_id: pane.id,
      workspace_id: pane.workspaceId,
      agent_status: paneAgentStatus(entry.ts.state, entry.seen),
      agent,
    };
    if (presentation.title !== null) data.title = presentation.title;
    if (presentation.displayAgent !== null) data.display_agent = presentation.displayAgent;
    if (Object.keys(presentation.stateLabels).length > 0) data.state_labels = presentation.stateLabels;
    this.daemon.publish("pane_agent_status_changed", data);
  }

  syncPersistence(pane: PaneState, entry: PaneAgent): void {
    pane.agentName = entry.ts.agentName;
    pane.managedAgentKind = entry.ts.managedKind();
    const session = entry.ts.sessionIdentity();
    pane.agentSession = session ? { source: session.source, agent: session.agent, kind: session.ref.kind, value: session.ref.value } : null;
    pane.agentResume = entry.ts.reportedResume ? { ...entry.ts.reportedResume } : null;
  }

  private reconcileManaged(): void {
    for (const [paneId, entry] of this.panes) {
      const pane = this.daemon.state.panes.get(paneId);
      if (!pane || entry.ts.managedKind() === null) continue;
      const before = pane.agentName;
      if (entry.ts.reconcileManagedAgent(Date.now(), false)) {
        this.syncPersistence(pane, entry);
        this.daemon.emit("dirty");
        if (before !== pane.agentName) this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) });
        for (const waiter of this.waiters) waiter.check();
      }
    }
  }

  reportMetadata(paneId: string, entry: MetadataEntry, seq: number | null, tokens: Map<string, string | null> | null, ttlMs: number | null, clear: { title: boolean; displayAgent: boolean; stateLabels: boolean }): boolean {
    const agent = this.entry(paneId);
    if (seq !== null) {
      const last = agent.metadataSeqs.get(entry.source);
      if (last !== undefined && seq <= last) return false;
      agent.metadataSeqs.set(entry.source, seq);
    }
    const shown = JSON.stringify(this.presentation(agent));
    const previous = agent.metadata.get(entry.source);
    agent.metadata.set(entry.source, {
      ...entry,
      title: clear.title ? null : entry.title ?? previous?.title ?? null,
      displayAgent: clear.displayAgent ? null : entry.displayAgent ?? previous?.displayAgent ?? null,
      stateLabels: clear.stateLabels ? null : entry.stateLabels ?? previous?.stateLabels ?? null,
    });
    const tokensChanged = tokens !== null && agent.tokens.patch(tokens, ttlMs);
    const pane = this.daemon.state.panes.get(paneId);
    if (!pane) return true;
    const presentationChanged = JSON.stringify(this.presentation(agent)) !== shown;
    if (presentationChanged || tokensChanged) this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) });
    if (presentationChanged) this.publishStatus(pane, agent);
    return true;
  }

  private presentation(entry: PaneAgent): Presentation {
    const now = Date.now();
    const label = entry.ts.effectiveAgentLabel();
    const authority = entry.ts.hookAuthority?.source ?? null;
    let best: MetadataEntry | null = null;
    for (const metadata of entry.metadata.values()) {
      if (metadata.expiresAt !== null && metadata.expiresAt <= now) continue;
      if (metadata.agent !== null && metadata.agent !== label) continue;
      if (metadata.appliesToSource !== null && metadata.appliesToSource !== authority) continue;
      if (!best || metadata.reportedAt >= best.reportedAt) best = metadata;
    }
    return { title: best?.title ?? null, displayAgent: best?.displayAgent ?? null, stateLabels: best?.stateLabels ?? {} };
  }

  fillPaneInfo(pane: PaneState, info: PaneInfo): void {
    const entry = this.panes.get(pane.id);
    if (!entry) return;
    const record = info as unknown as Record<string, unknown>;
    record.agent = entry.ts.effectiveAgentLabel();
    record.agent_status = paneAgentStatus(entry.ts.state, entry.seen);
    const session = entry.ts.sessionIdentity();
    record.agent_session = session ? { agent: session.agent, kind: session.ref.kind, source: session.source, value: session.ref.value } : null;
    const presentation = this.presentation(entry);
    record.title = presentation.title;
    record.display_agent = presentation.displayAgent;
    record.state_labels = presentation.stateLabels;
    entry.tokens.expire();
    const tokens = entry.tokens.values();
    if (tokens && Object.keys(tokens).length > 0) record.tokens = tokens;
  }

  isAgentPane(paneId: string): boolean {
    return this.panes.get(paneId)?.ts.isAgentTerminal() ?? false;
  }

  agentInfo(pane: PaneState): Record<string, unknown> | null {
    const entry = this.panes.get(pane.id);
    if (!entry || !entry.ts.isAgentTerminal()) return null;
    const info = this.daemon.paneInfo(pane) as unknown as Record<string, unknown>;
    const out: Record<string, unknown> = {
      terminal_id: info.terminal_id,
      name: entry.ts.agentName,
      agent: info.agent,
      title: info.title,
      terminal_title: info.terminal_title,
      terminal_title_stripped: info.terminal_title_stripped,
      display_agent: info.display_agent,
      agent_status: info.agent_status,
      agent_background: info.agent_background,
      agent_limit: info.agent_limit,
      screen_detection_skipped: entry.ts.fullLifecycleActive() || undefined,
      state_labels: info.state_labels,
      tokens: info.tokens,
      agent_session: info.agent_session,
      workspace_id: info.workspace_id,
      tab_id: info.tab_id,
      pane_id: info.pane_id,
      focused: info.focused,
      launch_pending: entry.ts.launchPending() || undefined,
      interactive_ready: entry.ts.interactiveReady() || undefined,
      state_change_seq: entry.stateChangeSeq ?? 0,
      completion_seq: entry.completionSeq,
      cwd: info.cwd,
      foreground_cwd: info.foreground_cwd,
      revision: info.revision,
    };
    for (const key of Object.keys(out)) if (out[key] === null || out[key] === undefined) delete out[key];
    if (out.state_labels && Object.keys(out.state_labels as object).length === 0) delete out.state_labels;
    return out;
  }

  agentInfos(): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    for (const workspace of this.daemon.state.workspaces) {
      for (const tab of workspace.tabs) {
        for (const paneId of leafPaneIds(tab.root)) {
          const pane = this.daemon.state.panes.get(paneId);
          const info = pane ? this.agentInfo(pane) : null;
          if (info) out.push(info);
        }
      }
    }
    return out;
  }

  runtimeReport(paneId: string): { status: string; at: number; reason: string | null } | null {
    return this.panes.get(paneId)?.runtimeReport ?? null;
  }

  state(paneId: string): AgentTerminalState | null {
    return this.panes.get(paneId)?.ts ?? null;
  }
}

export type { MetadataEntry };
