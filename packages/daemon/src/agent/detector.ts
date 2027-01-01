import type { PaneTerminal } from "../terminal.js";
import { type Agent, type AgentState, identifyAgentProcessInJob, interactiveAgentExecutable } from "./agents.js";
import { type AgentDetection, detectWithOsc } from "./manifest.js";
import { parseProgramStatus, type ProgramStatusReport } from "./program-status.js";
import { availablePaneShell, foregroundGroups, foregroundJob, groupLeaderJob, processAgentHint, processInfo } from "./process.js";

const AGENT_PENDING_IDLE_RECHECK = 100;
const AGENT_PENDING_IDLE_CONFIRMATIONS = 3;
const AGENT_PENDING_IDLE_CAP = 700;
const STABLE_VISIBLE_SIGNAL_REFRESH = 800;
const AGENT_STARTUP_GRACE_WINDOW = 3000;
const AGENT_MISS_CONFIRMATION_ATTEMPTS = 6;
const SELF_REPORTED_AGENT_SHELL_RECHECK = 1000;
const PROCESS_RECHECK_IDENTIFIED = 5000;
const PROCESS_RECHECK_MISSING_FOREGROUND_GROUP = 30000;
const PROCESS_ACQUISITION_WINDOW = 8000;
const PROCESS_ACQUISITION_FAST_WINDOW = 1500;
const PROCESS_ACQUISITION_FAST_RECHECK = 500;
const PROCESS_ACQUISITION_SLOW_RECHECK = 2000;
const PROCESS_ACQUISITION_IDLE_RESET = 2000;
const TICK_IDLE = 300;
const TICK_LOGGING = 1000;
const TICK_QUIET = 2000;
const TICK_QUIET_SHELL = 10_000;
const TICK = 100;
const PANES_AT_ONCE = 6;
const QUIET_AFTER = 4000;
export const RELEASE_REACQUIRE_SUPPRESSION = 1000;

export interface DetectorSink {
  agentProcessDetected(paneId: string, agent: Agent, now: number): void;
  stateChanged(paneId: string, agent: Agent | null, state: AgentState, visibleBlocker: boolean, visibleWorking: boolean, processExited: boolean, now: number): void;
  reportedAgentShellReturned(paneId: string, now: number): void;
  programStatusReported(paneId: string, report: ProgramStatusReport, now: number): void;
  programStatusActive(paneId: string): boolean;
  fullLifecycleActive(paneId: string): boolean;
  selfReportedAgentActive(paneId: string): boolean;
}

interface PublishState {
  state: AgentState;
  visibleIdle: boolean;
  visibleBlocker: boolean;
  visibleWorking: boolean;
}

class PendingIdle {
  startedAt: number | null = null;
  confirmations = 0;
  active(): boolean {
    return this.startedAt !== null;
  }
  clear(): void {
    this.startedAt = null;
    this.confirmations = 0;
  }
  shouldHold(previous: PublishState, next: PublishState, agentChanged: boolean, processExited: boolean, now: number): boolean {
    const plain = previous.state === "working" && next.state === "idle" && !next.visibleIdle && !next.visibleBlocker && !agentChanged && !processExited;
    if (!plain) {
      this.clear();
      return false;
    }
    if (this.startedAt === null) {
      this.startedAt = now;
      this.confirmations = 0;
      return true;
    }
    if (now - this.startedAt >= AGENT_PENDING_IDLE_CAP) {
      this.clear();
      return false;
    }
    this.confirmations += 1;
    if (this.confirmations >= AGENT_PENDING_IDLE_CONFIRMATIONS) {
      this.clear();
      return false;
    }
    return true;
  }
}

class PaneDetection {
  agent: Agent | null = null;
  misses = 0;
  state: AgentState = "unknown";
  lastVisible: PublishState = { state: "unknown", visibleIdle: false, visibleBlocker: false, visibleWorking: false };
  lastVisibleRefresh: number | null = null;
  lastProcessCheck: number;
  lastForegroundPgid: number | null = null;
  hasProcessProbe = false;
  acquisitionStartedAt: number | null = null;
  lastContentChangeAt: number | null = null;
  pendingShellClear = false;
  shellExitReported = false;
  releaseWasActive = false;
  text = "";
  lastScanSeq: number | null = null;
  graceUntil: number | null = null;
  pendingIdle = new PendingIdle();
  lastSelfReportedCheck: number | null = null;
  agentPid: number | null = null;
  nextDue = 0;
  observedAt = 0;
  wakeAfter = TICK_IDLE;
  readonly startedAt = Date.now();
  oscTitle = "";
  oscProgress = "";
  suppressed: { agent: Agent; until: number } | null = null;
  busy = false;

  constructor(now: number) {
    this.lastProcessCheck = now;
  }

  reset(): void {
    const { oscTitle, oscProgress, suppressed, busy } = this;
    Object.assign(this, new PaneDetection(Date.now()), { oscTitle, oscProgress, suppressed, busy });
  }
}

function detectionScreen(terminal: PaneTerminal): string {
  const { text } = terminal.read("detection", "text", null);
  return text ? `${text}\n` : text;
}

export class AgentDetector {
  private readonly panes = new Map<string, PaneDetection>();
  private readonly attached = new WeakSet<PaneTerminal>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly terminals: Map<string, PaneTerminal>,
    private readonly sink: DetectorSink,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), TICK);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  attach(paneId: string, terminal: PaneTerminal): void {
    if (this.attached.has(terminal)) return;
    this.attached.add(terminal);
    const detection = new PaneDetection(Date.now());
    this.panes.set(paneId, detection);
    terminal.on("title", (title) => {
      detection.oscTitle = title;
    });
    terminal.on("program_status", (payload) => {
      const report = parseProgramStatus(payload);
      if (report && this.terminals.get(paneId) === terminal) this.sink.programStatusReported(paneId, report, Date.now());
    });
    terminal.screen.parser.registerOscHandler(9, (data) => {
      if (data.startsWith("4;")) detection.oscProgress = data;
      return false;
    });
  }

  resetDetection(paneId: string): void {
    this.panes.get(paneId)?.reset();
  }

  detach(paneId: string): void {
    this.panes.delete(paneId);
  }

  suppressAgent(paneId: string, agent: Agent): void {
    const detection = this.panes.get(paneId);
    if (detection) detection.suppressed = { agent, until: Date.now() + RELEASE_REACQUIRE_SUPPRESSION };
  }

  detectionText(paneId: string): { screen: string; oscTitle: string; oscProgress: string } | null {
    const terminal = this.terminals.get(paneId);
    const detection = this.panes.get(paneId);
    if (!terminal || !detection) return null;
    return { screen: detectionScreen(terminal), oscTitle: detection.oscTitle, oscProgress: detection.oscProgress };
  }

  async liveAgent(paneId: string): Promise<Agent | null> {
    const terminal = this.terminals.get(paneId);
    if (!terminal || terminal.exited) return null;
    const groups = await foregroundGroups([terminal.pid]);
    const pgid = groups.get(terminal.pid);
    if (!pgid) return null;
    const job = await foregroundJob(pgid);
    if (!job) return null;
    const identified = identifyAgentProcessInJob(job);
    if (identified) return identified.agent;
    for (const process of job.processes) {
      const hint = await processAgentHint(process.pid);
      if (hint) return hint;
    }
    return null;
  }

  async availableShell(paneId: string): Promise<string | null> {
    const terminal = this.terminals.get(paneId);
    if (!terminal || terminal.exited) return null;
    const groups = await foregroundGroups([terminal.pid]);
    const pgid = groups.get(terminal.pid);
    if (!pgid) return null;
    return availablePaneShell(terminal.pid, await foregroundJob(pgid));
  }

  executableFor(agent: Agent): string {
    return interactiveAgentExecutable(agent);
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const now = Date.now();
      for (const [paneId, terminal] of this.terminals) if (!this.attached.has(terminal)) this.attach(paneId, terminal);
      const due: [string, PaneDetection, PaneTerminal][] = [];
      for (const [paneId, detection] of this.panes) {
        const terminal = this.terminals.get(paneId);
        if (!terminal || terminal.exited) continue;
        const wakeAfter = terminal.lastInputAt >= detection.observedAt ? TICK_IDLE : detection.wakeAfter;
        const woken = terminal.activeAt >= detection.observedAt && now >= detection.observedAt + wakeAfter;
        if (woken || now >= detection.nextDue) due.push([paneId, detection, terminal]);
      }
      if (due.length === 0) return;
      const groups = await foregroundGroups(due.map(([, , terminal]) => terminal.pid));
      const observeNext = async (): Promise<void> => {
        for (let next = due.shift(); next; next = due.shift()) {
          const [paneId, detection, terminal] = next;
          if (!this.panes.has(paneId)) continue;
          detection.observedAt = now;
          await this.observe(paneId, detection, terminal, groups.get(terminal.pid) ?? null);
          const recheck = this.recheckAfter(paneId, detection, terminal);
          detection.wakeAfter = Math.min(recheck, detection.agent === null ? TICK_LOGGING : TICK_IDLE);
          detection.nextDue = recheck >= TICK_QUIET ? (Math.floor(Date.now() / recheck) + 1) * recheck : Date.now() + recheck;
        }
      };
      await Promise.all(Array.from({ length: Math.min(PANES_AT_ONCE, due.length) }, observeNext));
    } finally {
      this.running = false;
    }
  }

  private recheckAfter(paneId: string, d: PaneDetection, terminal: PaneTerminal): number {
    if (d.pendingIdle.active()) return AGENT_PENDING_IDLE_RECHECK;
    const settling = d.pendingShellClear || d.misses > 0 || d.graceUntil !== null || d.suppressed !== null || d.lastVisible.visibleBlocker || !d.hasProcessProbe;
    if (settling || this.sink.selfReportedAgentActive(paneId)) return TICK_IDLE;
    const now = Date.now();
    if (now - terminal.activeAt >= QUIET_AFTER) return d.agent === null ? TICK_QUIET_SHELL : TICK_QUIET;
    const onlyLogs = d.agent === null && now - Math.max(terminal.lastInputAt, d.startedAt) >= PROCESS_ACQUISITION_WINDOW;
    return onlyLogs ? TICK_LOGGING : TICK_IDLE;
  }

  private shouldProbe(d: PaneDetection, pgid: number | null, suppressed: Agent | null, now: number): boolean {
    if (d.pendingShellClear) return true;
    const groupChanged = pgid !== d.lastForegroundPgid && (pgid !== null || d.lastForegroundPgid !== null);
    if (suppressed) return !d.hasProcessProbe || groupChanged;
    const elapsed = now - d.lastProcessCheck;
    if (d.acquisitionStartedAt !== null) {
      const age = now - d.acquisitionStartedAt;
      const interval = age <= PROCESS_ACQUISITION_FAST_WINDOW ? PROCESS_ACQUISITION_FAST_RECHECK : PROCESS_ACQUISITION_SLOW_RECHECK;
      if (age <= PROCESS_ACQUISITION_WINDOW && elapsed >= interval) return true;
    }
    if (d.agent === null) return !d.hasProcessProbe || groupChanged || (pgid === null && elapsed >= PROCESS_RECHECK_MISSING_FOREGROUND_GROUP);
    return groupChanged || elapsed >= PROCESS_RECHECK_IDENTIFIED;
  }

  private async probe(shellPid: number, pgid: number | null): Promise<{ pgid: number | null; isShell: boolean; agent: Agent | null; agentPid: number | null }> {
    if (pgid !== null) {
      const leader = await groupLeaderJob(pgid);
      if (leader) {
        const hint = await processAgentHint(pgid);
        if (hint) return { pgid, isShell: leader.processes.some((p) => p.pid === shellPid), agent: hint, agentPid: pgid };
        const identified = identifyAgentProcessInJob(leader);
        if (identified) return { pgid, isShell: leader.processes.some((p) => p.pid === shellPid), agent: identified.agent, agentPid: identified.pid };
      }
      const job = await foregroundJob(pgid);
      if (job) {
        const isShell = job.processes.some((p) => p.pid === shellPid);
        const identified = identifyAgentProcessInJob(job);
        if (identified) return { pgid, isShell, agent: identified.agent, agentPid: identified.pid };
        for (const process of job.processes) {
          if (process.pid === pgid) continue;
          const hint = await processAgentHint(process.pid);
          if (hint) return { pgid, isShell, agent: hint, agentPid: process.pid };
        }
        return { pgid, isShell, agent: null, agentPid: null };
      }
    }
    return { pgid, isShell: false, agent: null, agentPid: null };
  }

  private async agentInBackground(d: PaneDetection, pgid: number | null): Promise<"background" | "exited" | "unknown"> {
    if (d.agentPid === null) return "unknown";
    const info = await processInfo(d.agentPid);
    if (!info) return "exited";
    return info.pgid !== pgid ? "background" : "unknown";
  }

  private async observe(paneId: string, d: PaneDetection, terminal: PaneTerminal, pgid: number | null): Promise<void> {
    const now = Date.now();
    const suppressed = d.suppressed && now < d.suppressed.until ? d.suppressed.agent : null;
    if (!suppressed) d.suppressed = null;
    if (!suppressed && d.releaseWasActive) {
      d.hasProcessProbe = false;
      d.acquisitionStartedAt = null;
      d.lastContentChangeAt = null;
    }
    d.releaseWasActive = suppressed !== null;
    let agentChanged = false;
    const lifecycle = this.sink.fullLifecycleActive(paneId);

    if (this.sink.selfReportedAgentActive(paneId)) {
      if (d.lastSelfReportedCheck === null || now - d.lastSelfReportedCheck >= SELF_REPORTED_AGENT_SHELL_RECHECK) {
        d.lastSelfReportedCheck = now;
        if (pgid === terminal.pid && (await this.availableShell(paneId))) this.sink.reportedAgentShellReturned(paneId, now);
      }
    } else d.lastSelfReportedCheck = null;
    if (this.sink.programStatusActive(paneId)) return;

    const groupChanged = pgid !== d.lastForegroundPgid && (pgid !== null || d.lastForegroundPgid !== null);
    let heldInBackground = false;
    const skipForLifecycle = lifecycle && pgid !== null && !d.pendingShellClear && !suppressed && d.hasProcessProbe && !groupChanged;
    if ((!skipForLifecycle || d.agent !== null) && this.shouldProbe(d, pgid, suppressed, now)) {
      d.lastProcessCheck = now;
      const hadProbe = d.hasProcessProbe;
      d.hasProcessProbe = true;
      const probe = await this.probe(terminal.pid, pgid);
      let newAgent = probe.agent;
      if (suppressed) {
        if (newAgent === suppressed) newAgent = null;
        else d.suppressed = null;
      }
      const previous = d.agent;
      let changed = false;
      if (previous === null) {
        changed = this.observePresence(d, newAgent);
        d.pendingShellClear = false;
        d.shellExitReported = false;
      } else if (d.shellExitReported) {
        if (newAgent === previous) {
          d.pendingShellClear = false;
          d.shellExitReported = false;
          this.observePresence(d, previous);
          changed = true;
        } else if (newAgent === null) {
          d.pendingShellClear = false;
          d.shellExitReported = false;
          d.agent = null;
          d.misses = 0;
          changed = true;
        } else {
          d.pendingShellClear = false;
          d.shellExitReported = false;
          changed = this.observePresence(d, newAgent);
        }
      } else if (newAgent === previous && probe.agentPid !== null && d.agentPid !== null && probe.agentPid !== d.agentPid && !(await processInfo(d.agentPid))) {
        d.pendingShellClear = true;
      } else if (newAgent !== null) {
        d.pendingShellClear = false;
        changed = this.observePresence(d, newAgent);
      } else {
        const job = await this.agentInBackground(d, probe.pgid);
        if (job === "background") {
          heldInBackground = true;
          d.pendingShellClear = false;
          this.observePresence(d, previous);
        } else if (job === "exited" || probe.isShell) {
          d.pendingShellClear = true;
        } else {
          changed = this.observePresence(d, null);
        }
      }
      if (newAgent !== null && probe.agentPid !== null) d.agentPid = probe.agentPid;
      d.lastForegroundPgid = pgid === null ? null : probe.pgid ?? pgid;
      if (newAgent !== null) {
        d.acquisitionStartedAt = null;
        d.lastContentChangeAt = null;
      } else if (d.agent === null && hadProbe && groupChanged) d.acquisitionStartedAt = now;
      if (changed) {
        agentChanged = previous !== d.agent;
        if (agentChanged) {
          d.pendingIdle.clear();
          d.lastScanSeq = null;
          if (previous !== null) {
            d.oscTitle = "";
            d.oscProgress = "";
          }
          if (d.agent !== null) {
            d.graceUntil = now + AGENT_STARTUP_GRACE_WINDOW;
            d.state = "unknown";
            d.lastVisible = { state: "unknown", visibleIdle: false, visibleBlocker: false, visibleWorking: false };
            d.lastVisibleRefresh = null;
            this.sink.agentProcessDetected(paneId, d.agent, now);
          } else {
            d.graceUntil = null;
            d.agentPid = null;
          }
        }
      }
    } else if (d.agent !== null && d.agentPid !== null && pgid !== null && pgid === terminal.pid) {
      heldInBackground = (await this.agentInBackground(d, pgid)) === "background";
    }

    const processExited = d.pendingShellClear && d.agent !== null && !d.shellExitReported;
    if ((lifecycle || heldInBackground) && !processExited) {
      d.pendingIdle.clear();
      return;
    }
    if (d.graceUntil !== null) {
      if (processExited) {
        d.graceUntil = null;
        d.pendingIdle.clear();
      } else {
        if (now < d.graceUntil) {
          d.pendingIdle.clear();
          return;
        }
        d.graceUntil = null;
        d.lastScanSeq = null;
        d.pendingIdle.clear();
        return;
      }
    }
    const seq = d.agent !== null ? terminal.revision : null;
    const stable = d.state === "idle" || (d.state === "unknown" && d.agent === "codex");
    if (stable && d.agent !== null && !d.pendingIdle.active() && !agentChanged && !processExited && seq !== null && d.lastScanSeq === seq) return;

    await terminal.flush();
    const text = detectionScreen(terminal);
    const contentChanged = text !== d.text;
    d.text = text;
    d.lastScanSeq = seq;
    let detection: AgentDetection | null;
    if (processExited) detection = { state: "idle", skipStateUpdate: false, visibleIdle: true, visibleBlocker: false, visibleWorking: false };
    else {
      const detected = detectWithOsc(d.agent, { screen: text, oscTitle: d.oscTitle, oscProgress: d.oscProgress });
      detection = detected.skipStateUpdate ? null : detected;
    }
    if (!detection) {
      d.pendingIdle.clear();
      return;
    }
    if (d.agent === null && !suppressed && !groupChanged) {
      if (contentChanged) {
        if (d.acquisitionStartedAt === null || (now - d.acquisitionStartedAt > PROCESS_ACQUISITION_WINDOW && (d.lastContentChangeAt === null || now - d.lastContentChangeAt >= PROCESS_ACQUISITION_IDLE_RESET))) d.acquisitionStartedAt = now;
        d.lastContentChangeAt = now;
      } else if (d.acquisitionStartedAt !== null && d.lastContentChangeAt !== null && now - d.acquisitionStartedAt > PROCESS_ACQUISITION_WINDOW && now - d.lastContentChangeAt >= PROCESS_ACQUISITION_IDLE_RESET) {
        d.acquisitionStartedAt = null;
        d.lastContentChangeAt = null;
      }
    }
    const next: PublishState = {
      state: detection.state,
      visibleIdle: detection.visibleIdle && detection.state === "idle",
      visibleBlocker: detection.visibleBlocker && detection.state === "blocked",
      visibleWorking: detection.visibleWorking && detection.state === "working",
    };
    const previous: PublishState = { ...d.lastVisible, state: d.state };
    const stableRefreshDue = next.visibleBlocker && previous.visibleBlocker && (d.lastVisibleRefresh === null || now - d.lastVisibleRefresh >= STABLE_VISIBLE_SIGNAL_REFRESH);
    if (d.pendingIdle.shouldHold(previous, next, agentChanged, processExited, now)) return;
    const publish =
      next.state !== previous.state ||
      next.visibleIdle !== previous.visibleIdle ||
      next.visibleBlocker !== previous.visibleBlocker ||
      next.visibleWorking !== previous.visibleWorking ||
      agentChanged ||
      processExited ||
      stableRefreshDue;
    if (!publish) return;
    d.state = next.state;
    d.lastVisible = next;
    d.lastVisibleRefresh = next.visibleBlocker || next.visibleWorking ? now : null;
    if (processExited) d.shellExitReported = true;
    this.sink.stateChanged(paneId, d.agent, next.state, next.visibleBlocker, next.visibleWorking, processExited, now);
  }

  private observePresence(d: PaneDetection, agent: Agent | null): boolean {
    if (agent !== null) {
      d.misses = 0;
      if (agent === d.agent) return false;
      d.agent = agent;
      return true;
    }
    if (d.agent === null) {
      d.misses = 0;
      return false;
    }
    d.misses += 1;
    if (d.misses < AGENT_MISS_CONFIRMATION_ATTEMPTS) return false;
    d.agent = null;
    d.misses = 0;
    return true;
  }
}
