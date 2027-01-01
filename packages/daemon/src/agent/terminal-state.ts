import { AGENT_SOURCE, agentSource } from "@handler/shared";
import { type Agent, type AgentState, parseAgentLabel } from "./agents.js";
import type { ProgramStatus } from "./program-status.js";

export interface SessionRef {
  kind: "id" | "path";
  value: string;
}

export interface HookAuthority {
  source: string;
  agentLabel: string;
  state: AgentState;
  message: string | null;
  reportedAt: number;
  sessionRef: SessionRef | null;
}

export interface PersistedSession {
  source: string;
  agent: string;
  sessionRef: SessionRef;
}

export interface ReportedResume {
  source: string;
  agent: string;
  argv: string[];
}

export interface EffectiveChange {
  previousAgentLabel: string | null;
  previousState: AgentState;
  agentLabel: string | null;
  state: AgentState;
}

export interface Mutation {
  change: EffectiveChange | null;
  sessionChanged: boolean;
  agentReleased: boolean;
}

interface SuppressedReport {
  agentLabel: string;
  sessionRef: SessionRef | null;
  observedAt: number;
  reason: "exit" | "clear";
  replacement: SessionRef | null;
  pending: { authority: HookAuthority; seq: number } | null;
}

interface StaleSession {
  agentLabel: string;
  sessionRef: SessionRef;
}

type ManagedPhase =
  | { kind: "pending"; readyAfter: number | null; deadline: number; observedExpected: boolean }
  | { kind: "blocked" }
  | { kind: "active" };

const key = (source: string, agent: string) => `${source}|${agent}`;
const official = (name: string, agent = name) => key(`${AGENT_SOURCE}${name}`, agent);
const FULL_LIFECYCLE = new Set(["pi", "omp", "mastracode", "opencode", "kilo", "kimi"].map((agent) => official(agent)));
const IDENTITY_ONLY = new Set([official("hermes"), official("qwen"), official("letta"), official("antigravity_cli", "agy")]);
const RESERVED_NATIVE = new Set(["claude", "codex", "copilot", "devin", "droid", "qodercli", "qwen", "cursor", "grok"].map((agent) => official(agent)));
const OFFICIAL = new Set([
  ...["claude", "codex", "copilot", "devin", "droid", "kimi", "omp", "mastracode", "pi", "hermes", "opencode", "qodercli", "qwen", "kilo", "cursor", "grok", "letta"].map((agent) => official(agent)),
  official("antigravity_cli", "agy"),
]);

export const fullLifecycleHookAuthority = (source: string, agent: string) => FULL_LIFECYCLE.has(key(source, agent));
export const sessionIdentityOnlyIntegration = (source: string, agent: string) => IDENTITY_ONLY.has(key(source, agent));
export const isReservedNativeStateSource = (source: string, agent: string) => RESERVED_NATIVE.has(key(source, agent));
export const isOfficialAgentSource = (source: string, agent: string) => OFFICIAL.has(key(source, agent));

export function canonicalReportSource(source: string, agent: string): string {
  const given = agentSource(source);
  if (given === source) return source;
  const known = key(given, agent);
  return OFFICIAL.has(known) || RESERVED_NATIVE.has(known) || FULL_LIFECYCLE.has(known) || IDENTITY_ONLY.has(known) ? given : source;
}

export function sessionRefFromReport(source: string, agent: string, id: string | null, path: string | null): SessionRef | null {
  if (!isOfficialAgentSource(source, agent)) return null;
  if (agent === "pi" || agent === "omp") {
    if (path) return { kind: "path", value: path };
    return id ? { kind: "id", value: id } : null;
  }
  return id ? { kind: "id", value: id } : null;
}

export function normalizeSessionStartSource(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && ["startup", "resume", "clear", "compact", "branch", "new", "fork", "select"].includes(trimmed) ? trimmed : null;
}

function sessionReportAllowsReplacement(source: string, agent: string, start: string | null): boolean {
  const table: Record<string, (string | null)[]> = {
    [official("claude")]: ["clear", "resume", "compact"],
    [official("codex")]: ["startup", "clear", "resume", "compact"],
    [official("mastracode")]: ["startup"],
    [official("hermes")]: ["startup", "new", "resume"],
    [official("opencode")]: ["select"],
    [official("pi")]: ["new", "resume", "fork"],
    [official("grok")]: ["new"],
    [official("omp")]: ["startup", "new", "resume", "fork"],
    [official("qwen")]: ["startup", "clear", "resume", "compact", "branch"],
    [official("antigravity_cli", "agy")]: [null],
  };
  return table[key(source, agent)]?.includes(start) ?? false;
}

const sameRef = (a: SessionRef | null | undefined, b: SessionRef | null | undefined) => (a ?? null) === (b ?? null) || (!!a && !!b && a.kind === b.kind && a.value === b.value);

export class AgentTerminalState {
  detectedAgent: Agent | null = null;
  fallbackState: AgentState = "unknown";
  private fallbackVisibleBlocker = false;
  private fallbackObservedAt: number | null = null;
  hookAuthority: HookAuthority | null = null;
  persistedSession: PersistedSession | null = null;
  reportedResume: ReportedResume | null = null;
  state: AgentState = "unknown";
  agentName: string | null = null;
  private nameOwner: { agentLabel: string; sessionRef: SessionRef | null } | null = null;
  private managed: { kind: Agent; phase: ManagedPhase } | null = null;
  private launchSession: PersistedSession | null = null;
  private hookSeqs = new Map<string, number>();
  private suppressed = new Map<string, SuppressedReport>();
  private staleSessions = new Map<string, StaleSession[]>();
  private recentExit: { agent: Agent; at: number } | null = null;
  acquisitionPending = false;
  private programStatus: ProgramStatus | null = null;
  private programFallbackLabel: string | null = null;
  private programObservedAt: number | null = null;

  hookAuthorityIsEffective(authority: HookAuthority): boolean {
    if (!fullLifecycleHookAuthority(authority.source, authority.agentLabel)) return true;
    const agent = parseAgentLabel(authority.agentLabel);
    return agent === null || (this.detectedAgent === agent && this.recentExit === null);
  }

  effectiveAgentLabel(): string | null {
    if (this.programStatus) return this.programStatus.agent ?? this.programFallbackLabel ?? "agent";
    return this.fallbackAgentLabel();
  }

  private fallbackAgentLabel(): string | null {
    if (this.hookAuthority && this.hookAuthorityIsEffective(this.hookAuthority)) return this.hookAuthority.agentLabel;
    return this.recentExit === null ? this.detectedAgent : null;
  }

  effectiveKnownAgent(): Agent | null {
    const label = this.effectiveAgentLabel();
    return label ? parseAgentLabel(label) : null;
  }

  fullLifecycleActive(): boolean {
    return !!this.hookAuthority && this.hookAuthorityIsEffective(this.hookAuthority) && fullLifecycleHookAuthority(this.hookAuthority.source, this.hookAuthority.agentLabel);
  }

  programStatusActive(): boolean {
    return this.programStatus !== null;
  }

  selfReportedAgentActive(): boolean {
    return this.programStatusActive() || this.customHookActive();
  }

  private customHookActive(): boolean {
    return !!this.hookAuthority && parseAgentLabel(this.hookAuthority.agentLabel) === null;
  }

  isAgentTerminal(): boolean {
    return this.agentName !== null || this.effectiveAgentLabel() !== null;
  }

  sessionIdentity(): { source: string; agent: string; ref: SessionRef } | null {
    if (this.hookAuthority?.sessionRef) return { source: this.hookAuthority.source, agent: this.hookAuthority.agentLabel, ref: this.hookAuthority.sessionRef };
    if (this.persistedSession) return { source: this.persistedSession.source, agent: this.persistedSession.agent, ref: this.persistedSession.sessionRef };
    return null;
  }

  private sessionKey(): string | null {
    const s = this.sessionIdentity();
    return s ? `${s.source}|${s.agent}|${s.ref.kind}|${s.ref.value}` : null;
  }

  private begin(): { label: string | null; state: AgentState; session: string | null } {
    return { label: this.effectiveAgentLabel(), state: this.state, session: this.sessionKey() };
  }

  private finish(before: { label: string | null; state: AgentState; session: string | null }, agentReleased = false): Mutation {
    return { change: this.recompute(before.label, before.state), sessionChanged: before.session !== this.sessionKey(), agentReleased };
  }

  private visibleBlockerOverridesHook(): boolean {
    if (this.fullLifecycleActive()) return false;
    const fallbackNotOlder = !this.hookAuthority || (this.fallbackObservedAt !== null && this.hookAuthority.reportedAt <= this.fallbackObservedAt);
    return this.fallbackVisibleBlocker && fallbackNotOlder && !!this.hookAuthority && this.hookAuthority.state !== "blocked" && parseAgentLabel(this.hookAuthority.agentLabel) === this.detectedAgent;
  }

  private recompute(previousLabel: string | null, previousState: AgentState): EffectiveChange | null {
    let state: AgentState;
    if (this.programStatus) state = this.programStatus.state;
    else if (this.visibleBlockerOverridesHook()) state = "blocked";
    else if (this.hookAuthority && this.hookAuthorityIsEffective(this.hookAuthority)) state = this.hookAuthority.state;
    else state = this.fallbackState;
    const label = this.effectiveAgentLabel();
    if (previousLabel === label && previousState === state) return null;
    this.state = state;
    return { previousAgentLabel: previousLabel, previousState, agentLabel: label, state };
  }

  private hookConflictsWithDetected(agent: Agent | null): boolean {
    if (!agent || !this.hookAuthority) return false;
    const hook = parseAgentLabel(this.hookAuthority.agentLabel);
    return hook !== null && hook !== agent;
  }

  setDetectedAgentProcess(agent: Agent, now: number): Mutation {
    const starts = !this.programStatusActive() && !(this.fullLifecycleActive() && !this.hookConflictsWithDetected(agent)) && !this.observedBeforeSuppression(agent, now);
    const mutation = this.setDetected(agent, "unknown", false, false, now);
    if (starts) this.acquisitionPending = true;
    return mutation;
  }

  setProgramStatus(status: ProgramStatus | null, observedAt: number): Mutation | null {
    if (this.programObservedAt !== null && this.programObservedAt > observedAt) return null;
    const current = this.programStatus;
    if (current === status || (current && status && current.agent === status.agent && current.state === status.state)) {
      this.programObservedAt = observedAt;
      return null;
    }
    const before = this.begin();
    if (status) {
      if (!current) {
        this.programFallbackLabel = this.fallbackAgentLabel();
        this.resetProcessDetection();
      }
      this.programStatus = status;
      this.programObservedAt = observedAt;
    } else this.resetProgramStatus(observedAt);
    const released = status === null && this.effectiveAgentLabel() === null;
    if (released) this.clearAgentName();
    return this.finish(before, released);
  }

  private resetProgramStatus(observedAt: number): void {
    this.programStatus = null;
    this.programFallbackLabel = null;
    this.programObservedAt = observedAt;
  }

  private resetProcessDetection(): void {
    this.detectedAgent = null;
    this.fallbackState = "unknown";
    this.fallbackVisibleBlocker = false;
    this.fallbackObservedAt = null;
    this.recentExit = null;
    this.acquisitionPending = false;
  }

  private clearProgramStatusOnExit(observedAt: number): Mutation | null {
    if (this.programObservedAt !== null && this.programObservedAt > observedAt) return null;
    const agent = this.programStatusActive() ? this.effectiveKnownAgent() : null;
    if (agent) return this.setDetected(agent, "unknown", false, true, observedAt);
    return this.setProgramStatus(null, observedAt);
  }

  finishAcquisition(): boolean {
    const reachedIdle = this.acquisitionPending && this.state === "idle";
    const suppress = reachedIdle && this.recentExit === null;
    if (reachedIdle) this.acquisitionPending = false;
    return suppress;
  }

  setDetected(agent: Agent | null, fallbackState: AgentState, visibleBlocker: boolean, processExited: boolean, now: number): Mutation {
    if (this.programStatusActive() && (!processExited || (this.programObservedAt !== null && this.programObservedAt > now))) return { change: null, sessionChanged: false, agentReleased: false };
    const before = this.begin();
    const previousDetected = this.detectedAgent;
    const programExited = processExited && this.programStatusActive();
    if (programExited) this.resetProgramStatus(now);
    const newerCustom =
      processExited && !!this.hookAuthority && parseAgentLabel(this.hookAuthority.agentLabel) === agent && !isOfficialAgentSource(this.hookAuthority.source, this.hookAuthority.agentLabel) && this.hookAuthority.reportedAt > now;
    const released = processExited && !newerCustom && (before.label !== null || this.agentName !== null);
    if (this.fullLifecycleActive() && !processExited && !this.hookConflictsWithDetected(agent)) {
      if (this.hookAuthority && parseAgentLabel(this.hookAuthority.agentLabel) === agent) this.detectedAgent = agent;
      return this.finish(before);
    }
    const replaced = !processExited && agent !== null && this.recentExit !== null && this.recentExit.agent === agent && this.recentExit.at < now;
    if (!processExited && this.observedBeforeSuppression(agent, now)) return this.finish(before);
    this.detectedAgent = programExited ? null : agent;
    if (agent) this.reconcileNameOwner(agent, null);
    if (!processExited) this.releaseSuppressed(replaced ? null : previousDetected, agent);
    this.fallbackState = fallbackState;
    this.fallbackVisibleBlocker = visibleBlocker && fallbackState === "blocked";
    this.fallbackObservedAt = now;
    if (processExited) {
      if (agent) this.recentExit = { agent, at: now };
    } else if (agent) this.recentExit = null;
    if (processExited) {
      this.suppressExited(agent, now);
      if (this.hookAuthority && parseAgentLabel(this.hookAuthority.agentLabel) === agent && !newerCustom) {
        this.hookSeqs.delete(this.hookAuthority.source);
        this.hookAuthority = null;
      }
      if (!newerCustom && this.persistedSession && parseAgentLabel(this.persistedSession.agent) === agent) this.persistedSession = null;
      if (!newerCustom && agent && this.reportedResume && parseAgentLabel(this.reportedResume.agent) === agent) this.reportedResume = null;
    }
    const hookNotNewer = !this.hookAuthority || this.hookAuthority.reportedAt <= now;
    if (
      hookNotNewer &&
      (this.hookConflictsWithDetected(agent) ||
        (previousDetected !== null && agent !== previousDetected && !!this.hookAuthority && parseAgentLabel(this.hookAuthority.agentLabel) === previousDetected))
    ) {
      const durable = this.hookAuthority?.sessionRef ? { source: this.hookAuthority.source, agent: this.hookAuthority.agentLabel, sessionRef: this.hookAuthority.sessionRef } : null;
      this.suppressAuthority(now);
      this.hookAuthority = null;
      this.persistedSession = durable;
    }
    if (programExited || (agent === null && this.recentExit !== null)) this.clearAgentName();
    const mutation = this.finish(before, released);
    if (fallbackState === "working" && this.state === "working") this.acquisitionPending = false;
    return mutation;
  }

  private observedBeforeSuppression(agent: Agent | null, observedAt: number): boolean {
    return agent !== null && [...this.suppressed.values()].some((each) => parseAgentLabel(each.agentLabel) === agent && observedAt <= each.observedAt);
  }

  private suppress(source: string, agentLabel: string, sessionRef: SessionRef | null, reason: SuppressedReport["reason"], observedAt: number): void {
    this.suppressed.set(source, { agentLabel, sessionRef, observedAt, reason, replacement: null, pending: null });
  }

  private suppressAuthority(now: number): void {
    const authority = this.hookAuthority;
    if (authority && fullLifecycleHookAuthority(authority.source, authority.agentLabel)) this.suppress(authority.source, authority.agentLabel, authority.sessionRef, "clear", now);
  }

  private suppressExited(agent: Agent | null, now: number): void {
    for (const [source, each] of this.suppressed) {
      if (parseAgentLabel(each.agentLabel) !== agent || each.reason === "clear") continue;
      const exited = each.replacement ?? each.pending?.authority.sessionRef ?? each.sessionRef;
      if (each.sessionRef && exited && !sameRef(each.sessionRef, exited)) this.rememberStale(source, each.agentLabel, each.sessionRef);
      this.suppressed.set(source, { ...each, sessionRef: exited, replacement: null, pending: null, observedAt: now });
      this.hookSeqs.delete(source);
    }
    const known = [
      this.hookAuthority && { source: this.hookAuthority.source, agentLabel: this.hookAuthority.agentLabel, sessionRef: this.hookAuthority.sessionRef },
      this.persistedSession && { source: this.persistedSession.source, agentLabel: this.persistedSession.agent, sessionRef: this.persistedSession.sessionRef },
    ].find((each) => each && isOfficialAgentSource(each.source, each.agentLabel) && parseAgentLabel(each.agentLabel) === agent);
    if (!known) return;
    this.hookSeqs.delete(known.source);
    this.suppress(known.source, known.agentLabel, known.sessionRef, "exit", now);
  }

  private rememberStale(source: string, agentLabel: string, sessionRef: SessionRef): void {
    const listed = this.staleSessions.get(source) ?? [];
    if (!listed.some((each) => each.agentLabel === agentLabel && sameRef(each.sessionRef, sessionRef))) this.staleSessions.set(source, [...listed, { agentLabel, sessionRef }]);
  }

  private forgetStale(source: string, agentLabel: string, sessionRef: SessionRef): void {
    const left = (this.staleSessions.get(source) ?? []).filter((each) => each.agentLabel !== agentLabel || !sameRef(each.sessionRef, sessionRef));
    if (left.length > 0) this.staleSessions.set(source, left);
    else this.staleSessions.delete(source);
  }

  private releaseSuppressed(previous: Agent | null, agent: Agent | null): void {
    if (agent === null || previous === agent) return;
    const replacements: { source: string; agentLabel: string; sessionRef: SessionRef; pending: SuppressedReport["pending"] }[] = [];
    for (const [source, each] of [...this.suppressed]) {
      if (parseAgentLabel(each.agentLabel) !== agent) continue;
      if (each.reason === "exit") {
        if (!each.replacement) continue;
        if (each.sessionRef && !sameRef(each.sessionRef, each.replacement)) this.rememberStale(source, each.agentLabel, each.sessionRef);
        const startSeq = this.hookSeqs.get(source);
        const pending = each.pending && sameRef(each.pending.authority.sessionRef, each.replacement) && (startSeq === undefined || each.pending.seq > startSeq) ? each.pending : null;
        replacements.push({ source, agentLabel: each.agentLabel, sessionRef: each.replacement, pending });
      } else if (each.sessionRef) this.rememberStale(source, each.agentLabel, each.sessionRef);
      this.suppressed.delete(source);
    }
    for (const source of [...this.hookSeqs.keys()]) {
      if (!replacements.some((each) => each.source === source) && fullLifecycleHookAuthority(source, agent)) this.hookSeqs.delete(source);
    }
    for (const { source, agentLabel, sessionRef, pending } of replacements) {
      this.forgetStale(source, agentLabel, sessionRef);
      this.reconcileNameOwner(agentLabel, sessionRef);
      this.persistedSession = { source, agent: agentLabel, sessionRef };
      if (!pending) continue;
      this.hookSeqs.set(source, pending.seq);
      this.hookAuthority = pending.authority;
    }
  }

  private processPresent(agentLabel: string): boolean {
    const known = parseAgentLabel(agentLabel);
    return known !== null && this.detectedAgent === known && this.recentExit === null;
  }

  private routeLifecycleReport(authority: HookAuthority, seq: number | null): "accept" | "reanchor" | "ignore" {
    const { source, agentLabel, sessionRef } = authority;
    if (!fullLifecycleHookAuthority(source, agentLabel)) return "accept";
    const stale = (this.staleSessions.get(source) ?? []).filter((each) => each.agentLabel === agentLabel);
    if (sessionRef && stale.some((each) => sameRef(each.sessionRef, sessionRef))) return "ignore";
    const present = this.processPresent(agentLabel);
    const own = this.hookAuthority?.source === source && this.hookAuthority.agentLabel === agentLabel ? this.hookAuthority.sessionRef : null;
    const persisted = this.persistedSession?.source === source && this.persistedSession.agent === agentLabel ? this.persistedSession.sessionRef : null;
    const anchored = own ?? persisted;
    if (source === `${AGENT_SOURCE}opencode` && present && anchored && sessionRef && !sameRef(anchored, sessionRef)) return "ignore";
    const suppressed = this.suppressed.get(source);
    if (suppressed) {
      if (suppressed.agentLabel !== agentLabel) return "ignore";
      if (suppressed.reason === "clear") return suppressed.sessionRef && sessionRef && !sameRef(suppressed.sessionRef, sessionRef) ? "reanchor" : "ignore";
    } else if (present && anchored && (!sessionRef || sameRef(anchored, sessionRef))) return stale.length > 0 && sessionRef ? "reanchor" : "accept";
    if (!sessionRef || seq === null || !this.hookReportIsNewer(source, seq)) return "ignore";
    const held = suppressed ?? { agentLabel, sessionRef: persisted, observedAt: authority.reportedAt, reason: "exit", replacement: null, pending: null };
    if (!held.pending || seq > held.pending.seq) held.pending = { authority, seq };
    this.suppressed.set(source, held);
    return "ignore";
  }

  hookReportIsNewer(source: string, seq: number | null): boolean {
    const last = this.hookSeqs.get(source);
    return seq !== null ? last === undefined || seq > last : last === undefined;
  }

  private acceptHookReport(source: string, seq: number | null): boolean {
    if (!this.hookReportIsNewer(source, seq)) return false;
    if (seq !== null) this.hookSeqs.set(source, seq);
    return true;
  }

  private ownerConflicts(source: string, agent: string): boolean {
    const current = this.sessionIdentity();
    return !!current && (current.source !== source || current.agent !== agent);
  }

  private foregroundConfirmsOwner(agent: string): boolean {
    return this.detectedAgent !== null && parseAgentLabel(agent) === this.detectedAgent;
  }

  private knownLabelConflicts(agent: string): boolean {
    if (!this.detectedAgent) return false;
    const hook = parseAgentLabel(agent);
    return hook !== null && hook !== this.detectedAgent;
  }

  setHookAuthority(source: string, agentLabel: string, state: AgentState, message: string | null, sessionRef: SessionRef | null, seq: number | null, now: number): Mutation | null {
    if (sessionIdentityOnlyIntegration(source, agentLabel)) return null;
    if (!fullLifecycleHookAuthority(source, agentLabel) && this.recentExit && parseAgentLabel(agentLabel) === this.recentExit.agent) return null;
    const authority: HookAuthority = { source, agentLabel, state, message, reportedAt: now, sessionRef };
    const route = this.routeLifecycleReport(authority, seq);
    if (route === "ignore" || this.knownLabelConflicts(agentLabel)) return null;
    const conflicts = this.ownerConflicts(source, agentLabel);
    const takeover = conflicts && !!sessionRef && this.foregroundConfirmsOwner(agentLabel);
    if (conflicts && !takeover) return null;
    let ref = sessionRef;
    const current = this.sessionIdentity();
    if (ref && current && this.sameOwnerOther(source, agentLabel, ref)) {
      const replaces = this.hookAuthority === null && key(source, agentLabel) === official("mastracode");
      if (!replaces && !sessionReportAllowsReplacement(source, agentLabel, null)) ref = current.ref;
    }
    if (this.replacedAuthoritySession(source, agentLabel, ref)) return null;
    if (route === "reanchor") this.hookSeqs.delete(source);
    if (!this.acceptHookReport(source, seq)) return null;
    const before = this.begin();
    this.reconcileNameOwner(agentLabel, ref);
    if (takeover) this.suppressAuthority(now);
    if (ref || route === "reanchor") {
      const held = this.suppressed.get(source);
      if (held?.sessionRef) this.rememberStale(source, held.agentLabel, held.sessionRef);
      this.suppressed.delete(source);
    }
    this.persistedSession = null;
    this.hookAuthority = { ...authority, sessionRef: ref };
    const mutation = this.finish(before);
    if (state === "working" && this.state === "working") this.acquisitionPending = false;
    return mutation;
  }

  private sameOwnerOther(source: string, agentLabel: string, ref: SessionRef): boolean {
    const current = this.sessionIdentity();
    return !!current && current.source === source && current.agent === agentLabel && current.ref.kind === "id" && ref.kind === "id" && current.ref.value !== ref.value;
  }

  private replacedAuthoritySession(source: string, agentLabel: string, ref: SessionRef | null): SessionRef | null {
    const authority = this.hookAuthority;
    if (!authority?.sessionRef || !ref || authority.source !== source || authority.agentLabel !== agentLabel || !fullLifecycleHookAuthority(source, agentLabel)) return null;
    return sameRef(authority.sessionRef, ref) ? null : authority.sessionRef;
  }

  setSessionRefForSessionStart(source: string, agentLabel: string, ref: SessionRef | null, seq: number | null, start: string | null, now: number): Mutation | null {
    if (!ref) return null;
    const present = this.processPresent(agentLabel);
    const full = fullLifecycleHookAuthority(source, agentLabel);
    const recognized = start !== null && ["startup", "clear", "resume", "compact", "new", "fork", "select"].includes(start);
    const held = this.suppressed.get(source);
    const gated = held !== undefined && held.agentLabel === agentLabel && held.reason === "exit";
    const own = this.hookAuthority?.source === source && this.hookAuthority.agentLabel === agentLabel ? this.hookAuthority.sessionRef : null;
    const persisted = this.persistedSession?.source === source && this.persistedSession.agent === agentLabel ? this.persistedSession.sessionRef : null;
    const selection = key(source, agentLabel) === official("opencode") && start === "select" && seq === null;
    if (selection && present) this.suppressed.delete(source);
    else if (selection) {
      this.suppressed.set(source, { ...(held ?? { agentLabel, sessionRef: own ?? persisted, observedAt: now, reason: "exit" }), replacement: ref, pending: null });
      return null;
    } else if (full && (!present || gated || !(own ?? persisted))) {
      if (!recognized || seq === null || !this.hookReportIsNewer(source, seq)) return null;
      const before = this.begin();
      const next: SuppressedReport = held ?? { agentLabel, sessionRef: null, observedAt: now, reason: "exit", replacement: null, pending: null };
      if (!sameRef(next.replacement, ref)) {
        if (next.pending && !sameRef(next.pending.authority.sessionRef, ref)) next.pending = null;
        next.replacement = ref;
      }
      this.suppressed.set(source, next);
      this.hookSeqs.set(source, seq);
      if (!present) return null;
      this.releaseSuppressed(null, parseAgentLabel(agentLabel));
      return this.finish(before);
    }
    if (!selection && !this.acceptHookReport(source, seq)) return null;
    if (this.knownLabelConflicts(agentLabel)) return null;
    const replacement = sessionReportAllowsReplacement(source, agentLabel, start);
    const other = this.sameOwnerOther(source, agentLabel, ref);
    if (sessionIdentityOnlyIntegration(source, agentLabel) && replacement && other && !present) return null;
    const conflicts = this.ownerConflicts(source, agentLabel);
    const takeover = conflicts && key(source, agentLabel) !== official("grok") && recognized && this.foregroundConfirmsOwner(agentLabel);
    if (conflicts && !takeover) return null;
    if (other && !replacement) return null;
    const replaced = this.replacedAuthoritySession(source, agentLabel, ref);
    if (replaced && !replacement) return null;
    const before = this.begin();
    if (replacement || takeover) this.forgetStale(source, agentLabel, ref);
    if (replaced) this.rememberStale(source, agentLabel, replaced);
    else if (takeover) this.suppressAuthority(now);
    if (replaced || takeover) this.hookAuthority = null;
    this.reconcileNameOwner(agentLabel, ref);
    if (this.launchSession && this.launchSession.source === source && this.launchSession.agent === agentLabel && sameRef(this.launchSession.sessionRef, ref)) this.launchSession = null;
    this.persistedSession = { source, agent: agentLabel, sessionRef: ref };
    const mutation = this.finish(before);
    if (before.session !== null && mutation.sessionChanged) this.acquisitionPending = true;
    return mutation;
  }

  sessionRefIsCurrent(ref: SessionRef): boolean {
    const current = this.sessionIdentity();
    return !!current && current.ref.kind === ref.kind && current.ref.value === ref.value;
  }

  canRecordReportedResume(source: string, agent: string): boolean {
    if (this.hookAuthority) return this.hookAuthority.source === source && this.hookAuthority.agentLabel === agent;
    return this.recentExit === null && this.detectedAgent !== null && parseAgentLabel(agent) === this.detectedAgent;
  }

  recordReportedResume(source: string, agent: string, argv: string[]): void {
    this.reportedResume = { source, agent, argv };
  }

  clearHookAuthority(source: string | null, seq: number | null, now: number): Mutation | null {
    if (!this.hookAuthority || (source !== null && this.hookAuthority.source !== source)) return null;
    if (!this.acceptHookReport(source ?? this.hookAuthority.source, seq)) return null;
    const before = this.begin();
    const authority = this.hookAuthority;
    this.suppressAuthority(now);
    this.hookAuthority = null;
    if (this.reportedResume && this.reportedResume.source === authority.source && this.reportedResume.agent === authority.agentLabel) this.reportedResume = null;
    this.persistedSession = null;
    const mutation = this.finish(before);
    mutation.sessionChanged = before.session !== null;
    return mutation;
  }

  releaseAgent(source: string, agentLabel: string, seq: number | null, now: number): Mutation | null {
    if (this.hookAuthority && (this.hookAuthority.agentLabel !== agentLabel || this.hookAuthority.source !== source)) return null;
    const matchesCurrent = this.effectiveAgentLabel() === agentLabel;
    const matchesPersisted = this.persistedSession?.source === source && this.persistedSession?.agent === agentLabel;
    if (!matchesCurrent && !matchesPersisted) return null;
    if (!this.acceptHookReport(source, seq)) return null;
    const preserveForeign = !!this.persistedSession && (this.persistedSession.source !== source || this.persistedSession.agent !== agentLabel);
    const processOwns = this.processPresent(agentLabel);
    const before = this.begin();
    if (fullLifecycleHookAuthority(source, agentLabel)) this.suppress(source, agentLabel, this.hookAuthority?.sessionRef ?? null, "clear", now);
    if (!processOwns) {
      this.detectedAgent = null;
      this.fallbackState = "unknown";
      this.fallbackVisibleBlocker = false;
      this.fallbackObservedAt = null;
      this.clearAgentName();
    }
    this.hookAuthority = null;
    if (this.reportedResume && this.reportedResume.source === source && this.reportedResume.agent === agentLabel) this.reportedResume = null;
    if (!preserveForeign) this.persistedSession = null;
    return this.finish(before, !processOwns);
  }

  clearSelfReportedAgent(observedAt: number): Mutation | null {
    if (!this.customHookActive() || (this.hookAuthority && this.hookAuthority.reportedAt > observedAt)) return this.clearProgramStatusOnExit(observedAt);
    const before = this.begin();
    if (this.programObservedAt === null || this.programObservedAt <= observedAt) this.resetProgramStatus(observedAt);
    this.hookAuthority = null;
    this.reportedResume = null;
    this.resetProcessDetection();
    this.clearAgentName();
    return this.finish(before, !this.programStatusActive());
  }

  setAgentName(name: string): void {
    this.agentName = name.length > 0 ? name : null;
    if (!this.agentName) {
      this.nameOwner = null;
      return;
    }
    if (this.hookAuthority) this.nameOwner = { agentLabel: this.hookAuthority.agentLabel, sessionRef: this.hookAuthority.sessionRef };
    else if (this.persistedSession) this.nameOwner = { agentLabel: this.persistedSession.agent, sessionRef: this.persistedSession.sessionRef };
    else {
      const label = this.effectiveAgentLabel();
      this.nameOwner = label ? { agentLabel: label, sessionRef: null } : null;
    }
  }

  clearAgentName(): void {
    if (this.launchSession && this.persistedSession && this.launchSession.source === this.persistedSession.source && sameRef(this.launchSession.sessionRef, this.persistedSession.sessionRef)) this.persistedSession = null;
    this.launchSession = null;
    this.agentName = null;
    this.nameOwner = null;
    this.managed = null;
  }

  private reconcileNameOwner(agentLabel: string, ref: SessionRef | null): void {
    if (this.agentName === null) return;
    if (this.managed && parseAgentLabel(agentLabel) === this.managed.kind) return;
    const owner = this.nameOwner;
    if (owner && (owner.agentLabel !== agentLabel || (owner.sessionRef && ref && !sameRef(owner.sessionRef, ref)))) {
      this.agentName = null;
      this.nameOwner = null;
    } else if (owner && !owner.sessionRef && ref) owner.sessionRef = ref;
    else if (!owner) this.nameOwner = { agentLabel, sessionRef: ref };
  }

  beginManagedAgent(name: string, kind: Agent, now: number, settleMs: number, timeoutMs: number): void {
    this.setAgentName(name);
    this.acquisitionPending = true;
    this.nameOwner = { agentLabel: kind, sessionRef: null };
    this.managed = { kind, phase: { kind: "pending", readyAfter: now + settleMs, deadline: now + timeoutMs, observedExpected: false } };
  }

  settleManagedAgent(now: number): void {
    if (this.managed?.phase.kind === "pending") this.managed = { ...this.managed, phase: { ...this.managed.phase, readyAfter: now } };
  }

  restoreManagedAgent(name: string, kind: Agent): void {
    this.setAgentName(name);
    this.nameOwner = { agentLabel: kind, sessionRef: null };
    this.managed = { kind, phase: { kind: "active" } };
  }

  restoreAgentName(name: string): void {
    this.agentName = name;
  }

  managedKind(): Agent | null {
    return this.managed?.kind ?? null;
  }

  launchPending(): boolean {
    return !!this.managed && (this.managed.phase.kind === "pending" || this.managed.phase.kind === "blocked");
  }

  interactiveReady(): boolean {
    return this.managed?.phase.kind === "active";
  }

  reconcileManagedAgent(now: number, processExited: boolean): boolean {
    const managed = this.managed;
    if (!managed) return false;
    const known = this.effectiveKnownAgent();
    const phase = managed.phase;
    const observedExpected = phase.kind === "pending" ? phase.observedExpected || known === managed.kind : false;
    if (processExited || (known !== null && known !== managed.kind) || (phase.kind === "pending" && observedExpected && known === null)) {
      this.clearAgentName();
      return true;
    }
    if (phase.kind === "blocked") {
      if (known === managed.kind && (this.state === "idle" || this.state === "working")) {
        this.managed = { kind: managed.kind, phase: { kind: "active" } };
        this.launchSession = null;
        return true;
      }
      return false;
    }
    if (phase.kind === "pending") {
      if (known === managed.kind && this.state === "blocked") {
        this.managed = { kind: managed.kind, phase: { kind: "blocked" } };
        return true;
      }
      if (now >= phase.deadline) {
        this.clearAgentName();
        return true;
      }
      if (phase.readyAfter === null || now >= phase.readyAfter) {
        if (known === managed.kind && (this.state === "idle" || this.state === "working")) {
          this.managed = { kind: managed.kind, phase: { kind: "active" } };
          this.launchSession = null;
          return true;
        }
        if (phase.readyAfter !== null) {
          this.managed = { kind: managed.kind, phase: { ...phase, readyAfter: null, observedExpected } };
          return true;
        }
      }
      if (observedExpected !== phase.observedExpected) {
        this.managed = { kind: managed.kind, phase: { ...phase, observedExpected } };
        return true;
      }
    }
    return false;
  }
}
