import { agentViewProblem, viewSourceProblem, type AgentView } from "@handler/shared";
import type { AgentStatus, ReadFormat, ReadSource } from "@handler/shared";
import type { Daemon, Params } from "../daemon.js";
import { keysToText } from "../keys.js";
import { MAX_METADATA_TOKEN_KEYS_PER_RESOURCE, normalizeMetadataSource, normalizeMetadataTokens, normalizeMetadataTtl } from "../metadata.js";
import { endedText } from "../methods/panes.js";
import { clientGone, findPane, optBool, optEnum, optNum, optStr, paneNotFound, reqEnum, reqStr, strArray } from "../methods/params.js";
import { ApiFailure, type PaneState } from "../state.js";
import { parseAgentLabel } from "./agents.js";
import { parseClaudeArgs } from "./runtime/claude-args.js";
import { integrationInstall, integrationList, integrationUninstall } from "./integration.js";
import { explainToJson, explainWithInput, manifestSummaries, reloadManifests, sourceKind, sourceLabel, type ManifestSummary } from "./manifest.js";
import { updateAgentManifests, readManifestStatus } from "./manifest-update.js";
import { canonicalReportSource, isOfficialAgentSource, isReservedNativeStateSource, normalizeSessionStartSource, sessionRefFromReport } from "./terminal-state.js";
import { AgentTracker } from "./tracker.js";

const STATUSES = ["idle", "working", "blocked", "done", "unknown"] as const;
const PANE_STATES = ["idle", "working", "blocked", "unknown"] as const;
const SOURCES = ["visible", "recent", "recent_unwrapped", "detection"] as const;
const FORMATS = ["text", "ansi"] as const;
const AGENT_PROMPT_SUBMIT_DELAY = 300;
const AGENT_PROMPT_EFFECT_TIMEOUT_MS = 5000;
const DEFAULT_AGENT_START_TIMEOUT = 30000;
const MAX_AGENT_START_TIMEOUT = 300000;
const AGENT_START_SETTLE_DELAY = 3000;
const WAIT_POLL_MS = 100;
const INVALID_AGENT_NAME_MESSAGE = "agent name must start with a lowercase letter and contain only lowercase letters, digits, '-' or '_' (1-32 characters)";

type AgentInfo = Record<string, unknown>;

export function validAgentName(name: string): boolean {
  return /^[a-z][a-z0-9_-]*$/.test(name) && name.length <= 32;
}

function candidatesText(candidates: AgentInfo[]): string {
  return candidates
    .map((c) => `terminal_id=${c.terminal_id} pane_id=${c.pane_id} workspace_id=${c.workspace_id} tab_id=${c.tab_id} cwd=${c.cwd ?? "unknown"} status=${capitalize(String(c.agent_status))}`)
    .join("; ");
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function quotePosix(arg: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function waitMatchedData(source: Record<string, unknown>): Record<string, unknown> {
  const data: Record<string, unknown> = {
    type: "pane_agent_status_changed",
    pane_id: source.pane_id,
    workspace_id: source.workspace_id,
    agent_status: source.agent_status,
  };
  for (const key of ["agent", "title", "display_agent"]) if (typeof source[key] === "string") data[key] = source[key];
  const labels = source.state_labels;
  if (labels && typeof labels === "object" && Object.keys(labels).length > 0) data.state_labels = labels;
  return data;
}

export function installAgentTracker(daemon: Daemon): AgentTracker {
  const tracker = new AgentTracker(daemon);

  daemon.on("event", (event) => {
    if (event.event !== "pane_agent_status_changed") return;
    const pane = daemon.state.panes.get(String(event.data.pane_id));
    if (!pane?.childTask) return;
    const status = event.data.agent_status;
    if (status === "working" || status === "blocked" || status === "done") pane.childTask.seenWorking = true;
  });

  const startedWithTask = (kind: string, args: string[]): boolean => {
    if (kind === "claude") {
      try {
        return !!parseClaudeArgs(args).prompt;
      } catch {
        return false;
      }
    }
    const last = args.at(-1);
    return last !== undefined && !last.startsWith("-");
  };

  const adoptChild = (pane: PaneState, params: Params, kind: string, args: string[]) => {
    const parentId = optStr(params, "parent_pane_id");
    const parent = parentId ? findPane(daemon, parentId) : null;
    if (!parent || parent.id === pane.id) return;
    pane.parentPaneId = parent.id;
    pane.childTask = startedWithTask(kind, args) ? { since: Date.now(), seenWorking: false } : null;
  };

  const childWorking = (pane: PaneState): boolean => {
    const info = tracker.agentInfo(pane);
    if (!info) return false;
    if (info.agent_status === "working") return true;
    if (pane.childTask && !pane.childTask.seenWorking) return info.agent_status !== "blocked" && info.agent_status !== "done";
    return false;
  };

  const resolveTarget = (target: string): PaneState => {
    const byId = findPane(daemon, target);
    if (byId && tracker.isAgentPane(byId.id)) return byId;
    const matches = [...daemon.state.panes.values()].filter((pane) => tracker.state(pane.id)?.agentName === target);
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) {
      const infos = matches.map((pane) => tracker.agentInfo(pane)).filter((info): info is AgentInfo => !!info);
      throw new ApiFailure("agent_target_ambiguous", `agent target ${target} is ambiguous; candidates: ${candidatesText(infos)}`);
    }
    throw new ApiFailure("agent_not_found", `agent target ${target} not found`);
  };

  daemon.agentPane = (name) => {
    try {
      return resolveTarget(name);
    } catch {
      return null;
    }
  };

  const agentInfoFor = (target: string): AgentInfo => {
    const pane = resolveTarget(target);
    const state = tracker.state(pane.id);
    if (state?.reconcileManagedAgent(Date.now(), false)) {
      tracker.syncPersistence(pane, tracker.entry(pane.id));
      daemon.emit("dirty");
      daemon.publish("pane_updated", { pane: daemon.paneInfo(pane) });
    }
    const info = tracker.agentInfo(pane);
    if (!info) throw new ApiFailure("agent_not_found", `agent target ${target} not found`);
    return info;
  };

  const tryAgentInfo = (target: string): AgentInfo | ApiFailure => {
    try {
      return agentInfoFor(target);
    } catch (err) {
      if (err instanceof ApiFailure) return err;
      throw err;
    }
  };

  const nameConflicts = (name: string, exceptTerminalId: string): AgentInfo[] =>
    tracker.agentInfos().filter((info) => info.name === name && info.terminal_id !== exceptTerminalId);

  const notRunning = () => new ApiFailure("agent_not_running", "agent is no longer running in the target pane");

  const identityMatches = (agent: AgentInfo, terminalId: string, name: string | null, expectedAgent: string | null): boolean =>
    agent.terminal_id === terminalId &&
    (name === null || agent.name === name) &&
    (expectedAgent === null || (agent.agent !== undefined ? agent.agent === expectedAgent : agent.name !== undefined));

  const reached = (info: AgentInfo, until: AgentStatus[]): boolean =>
    until.includes(info.agent_status as AgentStatus) || (info.agent_background !== undefined && (until.includes("idle") || until.includes("done")));

  const waitResolved = (wait: {
    target: string;
    until: AgentStatus[];
    timeoutMs: number | null;
    initial: AgentInfo;
    afterSeq: number | null;
    acceptTransient: boolean;
    stalledTimeoutMs: number | null;
    gone: (() => boolean) | undefined;
  }): Promise<AgentInfo> =>
    new Promise((resolve, reject) => {
      const terminalId = String(wait.initial.terminal_id);
      const name = wait.initial.name === wait.target ? String(wait.initial.name) : null;
      const expectedAgent = typeof wait.initial.agent === "string" ? wait.initial.agent : null;
      const paneId = String(wait.initial.pane_id);
      let transient: AgentStatus | null = null;
      let probe = false;
      let done = false;
      const deadline = wait.timeoutMs === null ? null : Date.now() + wait.timeoutMs;
      const finish = (error: ApiFailure | null, agent: AgentInfo | null) => {
        if (done) return;
        done = true;
        clearInterval(timer);
        daemon.off("event", onEvent);
        if (error) reject(error);
        else resolve(agent!);
      };
      const current = (): AgentInfo | null => {
        const info = tryAgentInfo(wait.target);
        if (info instanceof ApiFailure) {
          finish(info.code === "agent_not_found" ? notRunning() : info, null);
          return null;
        }
        if (!identityMatches(info, terminalId, name, expectedAgent)) {
          finish(notRunning(), null);
          return null;
        }
        return info;
      };
      const matches = (info: AgentInfo) => reached(info, wait.until) && (wait.afterSeq === null || Number(info.state_change_seq ?? 0) > wait.afterSeq);
      const onEvent = (event: { event: string; data: Record<string, unknown> }) => {
        const data = event.data;
        if (data.pane_id !== paneId && (data.pane as Record<string, unknown> | undefined)?.pane_id !== paneId) return;
        if (event.event === "pane_agent_detected") {
          if (data.released === true) {
            const status = data.final_status as AgentStatus | null;
            const matched = status && wait.until.includes(status) ? status : transient;
            if (matched) finish(null, { ...wait.initial, agent_status: matched });
            else finish(notRunning(), null);
            return;
          }
          if (data.agent && expectedAgent && data.agent !== expectedAgent) {
            finish(notRunning(), null);
            return;
          }
          probe = true;
        } else if (event.event === "pane_agent_status_changed") {
          if (wait.acceptTransient && wait.until.includes(data.agent_status as AgentStatus)) transient = data.agent_status as AgentStatus;
          probe = true;
        } else if (event.event === "pane_updated") probe = true;
        else if (event.event === "pane_closed" || event.event === "pane_exited") finish(notRunning(), null);
      };
      const tick = () => {
        if (done) return;
        if (wait.gone?.()) {
          finish(clientGone(), null);
          return;
        }
        if (probe) {
          probe = false;
          const info = current();
          if (!info) return;
          if (transient) {
            finish(null, { ...info, agent_status: transient });
            return;
          }
          if (matches(info)) {
            finish(null, info);
            return;
          }
        }
        if (deadline !== null && Date.now() >= deadline) {
          const info = current();
          if (!info) return;
          if (matches(info)) finish(null, info);
          else if (wait.stalledTimeoutMs !== null)
            finish(new ApiFailure("agent_prompt_stalled", `agent prompt produced no observed working or blocked state within ${wait.stalledTimeoutMs} ms; current status is ${info.agent_status}`), null);
          else finish(new ApiFailure("timeout", "timed out waiting for agent status"), null);
        }
      };
      daemon.on("event", onEvent);
      const timer = setInterval(tick, WAIT_POLL_MS);
    });

  const waitStatuses = (until: string[]): AgentStatus[] => (until.length === 0 ? ["idle", "done", "blocked"] : (until as AgentStatus[]));

  const parseUntil = (value: unknown): string[] => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw new ApiFailure("invalid_request", "invalid request: invalid type for `until`, expected a sequence");
    for (const status of value) {
      if (!STATUSES.includes(status as AgentStatus)) throw new ApiFailure("invalid_request", `invalid request: unknown variant \`${String(status)}\`, expected one of ${STATUSES.map((s) => `\`${s}\``).join(", ")}`);
    }
    return value as string[];
  };

  const submitPrompt = async (target: string, text: string): Promise<AgentInfo> => {
    if (text.length === 0) throw new ApiFailure("empty_agent_prompt", "agent prompt must not be empty");
    const pane = resolveTarget(target);
    const state = tracker.state(pane.id)!;
    if (state.state === "blocked") throw new ApiFailure("agent_blocked", `agent ${target} is blocked and requires interactive input`);
    const expected = state.effectiveKnownAgent();
    if (!expected || state.launchPending()) throw new ApiFailure("agent_not_ready", `agent ${target} is not an active named agent`);
    const runtime = tracker.runtimeFor(pane.id);
    const agent = tracker.agentInfo(pane);
    if (!agent) throw new ApiFailure("agent_not_found", `agent target ${target} not found`);
    if (runtime) {
      try {
        await runtime.prompt(text);
      } catch (err) {
        throw new ApiFailure("agent_prompt_failed", (err as Error).message);
      }
      return agent;
    }
    const terminal = daemon.terminals.get(pane.id);
    if (!terminal) throw new ApiFailure("agent_not_found", `agent target ${target} not found`);
    if ((await tracker.detector.liveAgent(pane.id)) !== expected) throw new ApiFailure("agent_not_ready", `agent ${target} is no longer the pane foreground process`);
    terminal.write(terminal.pasteText(text));
    await sleep(AGENT_PROMPT_SUBMIT_DELAY);
    if (terminal.exited) throw new ApiFailure("agent_prompt_failed", "pty actor closed");
    terminal.write(keysToText(["Enter"]));
    return agent;
  };

  const manifestInfo = (summary: ManifestSummary, status: ReturnType<typeof readManifestStatus>) => {
    const remote = status.agents[summary.agent];
    return {
      agent: summary.agent,
      source: sourceLabel(summary.activeSource),
      source_kind: sourceKind(summary.activeSource),
      active_version: summary.activeVersion,
      cached_remote_version: summary.cachedRemoteVersion,
      local_override_shadowing_remote: summary.localOverrideShadowingRemote,
      remote_last_checked_unix: remote?.last_checked_unix ?? null,
      remote_update_result: remote?.last_result ?? null,
      remote_update_error: remote?.last_error ?? null,
      warning: summary.warning,
    };
  };

  daemon.registerMethods({
    "client.shown_panes.set": (params, context) => {
      const paneIds = Array.isArray(params.pane_ids) ? params.pane_ids.filter((id): id is string => typeof id === "string") : [];
      if (context.clientId) tracker.windowShows(context.clientId, paneIds);
      return { type: "ok" };
    },

    "agent.list": () => ({ type: "agent_list", agents: tracker.agentInfos() }),

    "agent.get": (params) => ({ type: "agent_info", agent: agentInfoFor(reqStr(params, "target")) }),

    "agent.focus": async (params) => {
      const target = reqStr(params, "target");
      const pane = resolveTarget(target);
      await daemon.dispatch("pane.focus", { pane_id: pane.id }, { clientId: null });
      tracker.markActiveTabSeen();
      return { type: "agent_info", agent: agentInfoFor(target) };
    },

    "agent.rename": (params) => {
      const target = reqStr(params, "target");
      const name = optStr(params, "name");
      const pane = resolveTarget(target);
      if (name !== null && !validAgentName(name)) throw new ApiFailure("invalid_agent_name", INVALID_AGENT_NAME_MESSAGE);
      if (name !== null) {
        const conflicts = nameConflicts(name, pane.terminalId);
        if (conflicts.length > 0) throw new ApiFailure("agent_name_taken", `agent name ${name} is already used; candidates: ${candidatesText(conflicts)}`);
      }
      const state = tracker.entry(pane.id).ts;
      if (state.launchPending()) throw new ApiFailure("agent_launch_pending", "agent name cannot change while startup is pending");
      if (state.effectiveAgentLabel() === null) throw new ApiFailure("agent_not_found", "agent target does not currently host an agent");
      if (name === null) state.clearAgentName();
      else state.setAgentName(name);
      tracker.syncPersistence(pane, tracker.entry(pane.id));
      daemon.emit("dirty");
      daemon.publish("pane_updated", { pane: daemon.paneInfo(pane) });
      return { type: "agent_info", agent: tracker.agentInfo(pane) };
    },

    "agent.read": async (params) => {
      const target = reqStr(params, "target");
      const source = reqEnum(params, "source", SOURCES) as ReadSource;
      const format = optEnum(params, "format", FORMATS, "text") as ReadFormat;
      const lines = optNum(params, "lines");
      optBool(params, "strip_ansi", true);
      const pane = resolveTarget(target);
      const runtime = tracker.runtimeFor(pane.id);
      const read = runtime ? runtime.read(source, lines === null ? null : Math.min(lines, 1000), format) : null;
      if (read) return { type: "pane_read", read: { pane_id: pane.id, workspace_id: pane.workspaceId, tab_id: pane.tabId, source, format, text: endedText(source, read.text), revision: 0, truncated: read.truncated } };
      const result = await daemon.dispatch("pane.read", { pane_id: pane.id, source, format, lines, strip_ansi: true }, { clientId: null });
      const out = result.read as Record<string, unknown>;
      return { type: "pane_read", read: { ...out, revision: 0 } };
    },

    "agent.explain": (params) => {
      const target = reqStr(params, "target");
      const pane = resolveTarget(target);
      const state = tracker.state(pane.id)!;
      const runtime = tracker.runtimeFor(pane.id);
      if (runtime) {
        const report = tracker.runtimeReport(pane.id);
        const detail = runtime.explain?.() ?? null;
        const cards = detail?.cards ?? [];
        const ruleId = cards.length > 0 ? `sdk:${cards[0]!.kind}` : `sdk:${detail?.sdkState ?? report?.status ?? state.state}`;
        return {
          type: "agent_explain",
          explain: {
            agent: state.effectiveAgentLabel() ?? "claude",
            state: state.state,
            manifest_source: "sdk",
            manifest_version: null,
            cached_remote_version: null,
            local_override_shadowing_remote: false,
            remote_update_status: null,
            remote_update_error: null,
            matched_rule: { id: ruleId, priority: 0, region: "sdk", state: state.state },
            visible_idle: false,
            visible_blocker: state.state === "blocked",
            visible_working: false,
            screen_detection_skipped: true,
            screen_detection_skip_reason: "agent_runtime",
            skip_state_update: false,
            skipped_update_reason: null,
            fallback_reason: null,
            warning: null,
            evaluated_rules: [],
            sdk_status: detail?.status ?? report?.status ?? null,
            sdk_state: detail?.sdkState ?? null,
            sdk_state_at: detail?.sdkStateAt ?? report?.at ?? null,
            cards: cards.map((card) => ({ kind: card.kind, tool_name: card.toolName })),
          },
        };
      }
      if (state.fullLifecycleActive()) {
        return {
          type: "agent_explain",
          explain: {
            agent: state.effectiveAgentLabel() ?? "unknown",
            state: state.state,
            manifest_source: null,
            manifest_version: null,
            cached_remote_version: null,
            local_override_shadowing_remote: false,
            remote_update_status: null,
            remote_update_error: null,
            matched_rule: null,
            visible_idle: false,
            visible_blocker: false,
            visible_working: false,
            screen_detection_skipped: true,
            screen_detection_skip_reason: "full_lifecycle_hook_authority",
            skip_state_update: false,
            skipped_update_reason: null,
            fallback_reason: null,
            warning: null,
            evaluated_rules: [],
          },
        };
      }
      const agent = state.effectiveKnownAgent() ?? state.detectedAgent;
      if (!agent) throw new ApiFailure("agent_explain_unavailable", `agent target ${target} does not have a detected agent label`);
      const input = tracker.detector.detectionText(pane.id);
      if (!input) throw new ApiFailure("agent_not_found", `agent target ${target} not found`);
      return { type: "agent_explain", explain: explainToJson(explainWithInput(agent, input)) };
    },

    "agent.send_keys": async (params) => {
      const target = reqStr(params, "target");
      const keys = strArray(params, "keys", true);
      const pane = resolveTarget(target);
      const expected = tracker.state(pane.id)?.effectiveKnownAgent() ?? null;
      if (!expected) throw new ApiFailure("agent_not_ready", `agent ${target} is not an active named agent`);
      const runtime = tracker.runtimeFor(pane.id);
      if (runtime) {
        runtime.sendKeys(keys);
        return { type: "ok" };
      }
      const terminal = daemon.terminals.get(pane.id);
      if (!terminal) throw new ApiFailure("agent_not_found", `agent target ${target} not found`);
      if ((await tracker.detector.liveAgent(pane.id)) !== expected) throw new ApiFailure("agent_not_ready", `agent ${target} is not an active named agent`);
      terminal.write(keysToText(keys));
      return { type: "ok" };
    },

    "agent.start": async (params) => {
      const name = reqStr(params, "name");
      const kindRaw = reqStr(params, "kind");
      const paneId = reqStr(params, "pane_id");
      const args = strArray(params, "args");
      const timeoutMs = optNum(params, "timeout_ms") ?? DEFAULT_AGENT_START_TIMEOUT;
      if (!validAgentName(name)) throw new ApiFailure("invalid_agent_name", INVALID_AGENT_NAME_MESSAGE);
      const kind = parseAgentLabel(kindRaw);
      if (!kind) throw new ApiFailure("unsupported_agent_kind", `unsupported interactive agent kind ${kindRaw}`);
      if (args.some((arg) => /\p{Cc}/u.test(arg))) throw new ApiFailure("invalid_agent_argument", "agent arguments cannot be encoded safely for the target shell");
      const conflicts = nameConflicts(name, "");
      if (conflicts.length > 0) throw new ApiFailure("agent_name_taken", `agent name ${name} is already used; candidates: ${candidatesText(conflicts)}`);
      const pane = findPane(daemon, paneId);
      if (!pane) throw new ApiFailure("agent_pane_not_found", `agent target pane ${paneId} not found`);
      const entry = tracker.entry(pane.id);
      if (entry.ts.isAgentTerminal() || entry.ts.managedKind() !== null) throw new ApiFailure("agent_pane_busy", `agent target pane ${paneId} is not an available shell`);
      if (timeoutMs <= AGENT_START_SETTLE_DELAY || timeoutMs > MAX_AGENT_START_TIMEOUT) throw new ApiFailure("invalid_agent_timeout", "agent start timeout must be greater than 3000ms and at most 300000ms");
      const view = optStr(params, "view");
      if (view !== null && view !== "chat" && view !== "terminal") throw new ApiFailure("invalid_request", `unknown view ${view}`);
      const provider = tracker.runtimeProvider();
      if (kind === "claude" || view === "chat") {
        if (!provider) throw new ApiFailure("agent_pane_unavailable", `agent target pane ${paneId} has no agent runtime`);
        if (daemon.terminals.has(pane.id) && !(await tracker.detector.availableShell(pane.id))) throw new ApiFailure("agent_pane_busy", `agent target pane ${paneId} is not an available shell`);
        entry.ts.beginManagedAgent(name, kind, Date.now(), AGENT_START_SETTLE_DELAY, timeoutMs);
        let argv: string[];
        try {
          argv = (await provider.start(pane.id, { kind, name, args, timeoutMs })).argv;
        } catch (err) {
          entry.ts.clearAgentName();
          throw new ApiFailure("agent_start_input_failed", (err as Error).message);
        }
        entry.ts.settleManagedAgent(Date.now());
        entry.ts.reconcileManagedAgent(Date.now(), false);
        adoptChild(pane, params, kind, args);
        tracker.syncPersistence(pane, entry);
        daemon.emit("dirty");
        return { type: "agent_started", agent: tracker.agentInfo(pane), argv };
      }
      const terminal = daemon.terminals.get(pane.id);
      if (!terminal) throw new ApiFailure("agent_pane_unavailable", `agent target pane ${paneId} has no live terminal`);
      const shell = await tracker.detector.availableShell(pane.id);
      if (!shell) throw new ApiFailure("agent_pane_busy", `agent target pane ${paneId} is not an available shell`);
      const argv = [tracker.detector.executableFor(kind), ...args];
      const command = argv.map(quotePosix).join(" ");
      entry.ts.beginManagedAgent(name, kind, Date.now(), AGENT_START_SETTLE_DELAY, timeoutMs);
      terminal.write(terminal.pasteText(command));
      terminal.write(keysToText(["Enter"]));
      adoptChild(pane, params, kind, args);
      tracker.syncPersistence(pane, entry);
      daemon.emit("dirty");
      const agent = tracker.agentInfo(pane);
      if (!agent) throw new ApiFailure("agent_pane_unavailable", `agent target pane ${paneId} has no live terminal`);
      return { type: "agent_started", agent, argv };
    },

    "agent.prompt": async (params, { gone }) => {
      const target = reqStr(params, "target");
      const text = reqStr(params, "text");
      const wait = params.wait as Params | null | undefined;
      if (!wait) return { type: "agent_prompted", agent: await submitPrompt(target, text) };
      const timeoutMs = optNum(wait, "timeout_ms");
      const until = waitStatuses(parseUntil(wait.until));
      const started = Date.now();
      const remaining = () => (timeoutMs === null ? null : Math.max(0, timeoutMs - (Date.now() - started)));
      const before = agentInfoFor(target);
      const startedWorking = before.agent_status === "working";
      const prompted = await submitPrompt(target, text);
      const promptedNow = tryAgentInfo(target);
      const current = promptedNow instanceof ApiFailure ? prompted : promptedNow;
      if (!identityMatches(current, String(before.terminal_id), before.name === target ? String(before.name) : null, typeof before.agent === "string" ? before.agent : null)) throw notRunning();
      let initial = current;
      const activity = startedWorking || initial.agent_status === "working" || initial.agent_status === "blocked";
      if (!activity) {
        const left = remaining();
        const stalled = left !== null && left <= AGENT_PROMPT_EFFECT_TIMEOUT_MS ? null : AGENT_PROMPT_EFFECT_TIMEOUT_MS;
        initial = await waitResolved({
          target,
          until: ["working", "blocked"],
          timeoutMs: stalled === null ? left : AGENT_PROMPT_EFFECT_TIMEOUT_MS,
          initial,
          afterSeq: Number(before.state_change_seq ?? 0),
          acceptTransient: true,
          stalledTimeoutMs: stalled,
          gone,
        });
      }
      if (until.includes(initial.agent_status as AgentStatus)) return { type: "agent_prompted", agent: initial };
      const agent = await waitResolved({ target, until, timeoutMs: remaining(), initial, afterSeq: null, acceptTransient: false, stalledTimeoutMs: null, gone });
      return { type: "agent_prompted", agent };
    },

    "agent.wait": async (params, { gone }) => {
      const target = reqStr(params, "target");
      const until = waitStatuses(parseUntil(params.until));
      const timeoutMs = optNum(params, "timeout_ms");
      const initial = agentInfoFor(target);
      if (reached(initial, until)) return { type: "agent_info", agent: initial };
      const agent = await waitResolved({ target, until, timeoutMs, initial, afterSeq: null, acceptTransient: true, stalledTimeoutMs: null, gone });
      return { type: "agent_info", agent };
    },

    "agent.wait_children": async (params, { gone }) => {
      const parentId = reqStr(params, "parent_pane_id");
      const parent = findPane(daemon, parentId);
      if (!parent) throw paneNotFound(parentId);
      const mode = reqEnum(params, "mode", ["all", "any"] as const);
      const timeoutMs = optNum(params, "timeout_ms");
      const children = () => [...daemon.state.panes.values()].filter((pane) => pane.parentPaneId === parent.id);
      const report = (reason: string, stopped: string[] = []) => ({
        type: "children_waited",
        reason,
        stopped,
        children: children().map((pane) => ({ pane_id: pane.id, working: childWorking(pane), agent: tracker.agentInfo(pane) })),
      });
      if (children().length === 0) return report("no_children");
      let watching = new Set(children().filter(childWorking).map((pane) => pane.id));
      if (mode === "any" && watching.size === 0) return report("none_working");
      const started = Date.now();
      for (;;) {
        await sleep(WAIT_POLL_MS);
        if (gone?.()) throw clientGone();
        const busy = new Set(children().filter(childWorking).map((pane) => pane.id));
        if (mode === "all" && busy.size === 0) return report("all_stopped");
        if (mode === "any") {
          const stopped = [...watching].filter((id) => !busy.has(id));
          if (stopped.length > 0) return report("child_stopped", stopped);
          watching = new Set([...watching, ...busy]);
        }
        if (timeoutMs !== null && Date.now() - started >= timeoutMs) return report("timeout");
      }
    },

    "agent.view.set": (params) => {
      const label = optStr(params, "label");
      const view: AgentView = { source: reqStr(params, "source").trim(), label: label === null ? null : label.trim().replace(/\p{Cc}/gu, ""), filter: (params.filter as AgentView["filter"]) ?? null, sort: (params.sort as AgentView["sort"]) ?? [] };
      const problem = viewSourceProblem(view.source) ?? agentViewProblem(view);
      if (problem) throw new ApiFailure("invalid_agent_view", problem);
      const plugin = /^plugin:(.*)$/.exec(view.source)?.[1];
      if (plugin !== undefined) daemon.requirePlugin?.(plugin);
      daemon.showAgentView(view);
      return { type: "agent_view", active: true, source: view.source, ...(view.label === null ? {} : { label: view.label }) };
    },

    "agent.view.clear": (params) => {
      const source = optStr(params, "source")?.trim() ?? null;
      const problem = source === null ? null : viewSourceProblem(source);
      if (problem) throw new ApiFailure("invalid_agent_view", problem);
      if (daemon.agentView && (source === null || daemon.agentView.source === source)) daemon.showAgentView(null);
      const current = daemon.agentView;
      return { type: "agent_view", active: current !== null, ...(current ? { source: current.source, ...(current.label === null ? {} : { label: current.label }) } : {}) };
    },

    "pane.report_agent": (params) => {
      const paneId = reqStr(params, "pane_id");
      const pane = findPane(daemon, paneId);
      if (!pane) throw paneNotFound(paneId);
      const agentLabel = normalizeReportedAgentLabel(reqStr(params, "agent"));
      const source = canonicalReportSource(reqStr(params, "source"), agentLabel);
      const state = reqEnum(params, "state", PANE_STATES);
      const seq = optNum(params, "seq");
      const resumeArgv = validateResumeArgv(params.resume_argv);
      const entry = tracker.entry(pane.id);
      const newer = entry.ts.hookReportIsNewer(source, seq);
      const sessionRef = sessionRefFromReport(source, agentLabel, optStr(params, "agent_session_id"), optStr(params, "agent_session_path"));
      const mutation = isReservedNativeStateSource(source, agentLabel)
        ? entry.ts.setSessionRefForSessionStart(source, agentLabel, sessionRef, seq, null, Date.now())
        : entry.ts.setHookAuthority(source, agentLabel, state, optStr(params, "message"), sessionRef, seq, Date.now());
      tracker.apply(pane.id, mutation);
      const applied = newer && (sessionRef === null || entry.ts.sessionRefIsCurrent(sessionRef));
      return reportResume(pane, source, agentLabel, applied ? resumeArgv : null);
    },

    "pane.report_agent_session": (params) => {
      const paneId = reqStr(params, "pane_id");
      const pane = findPane(daemon, paneId);
      if (!pane) throw paneNotFound(paneId);
      const agentLabel = normalizeReportedAgentLabel(reqStr(params, "agent"));
      const source = canonicalReportSource(reqStr(params, "source"), agentLabel);
      const seq = optNum(params, "seq");
      const resumeArgv = validateResumeArgv(params.resume_argv);
      const entry = tracker.entry(pane.id);
      const newer = entry.ts.hookReportIsNewer(source, seq);
      const sessionRef = sessionRefFromReport(source, agentLabel, optStr(params, "agent_session_id"), optStr(params, "agent_session_path"));
      tracker.apply(pane.id, entry.ts.setSessionRefForSessionStart(source, agentLabel, sessionRef, seq, normalizeSessionStartSource(optStr(params, "session_start_source")), Date.now()));
      const applied = newer && (sessionRef === null || entry.ts.sessionRefIsCurrent(sessionRef));
      return reportResume(pane, source, agentLabel, applied ? resumeArgv : null);
    },

    "pane.release_agent": (params) => {
      const paneId = reqStr(params, "pane_id");
      const pane = findPane(daemon, paneId);
      if (!pane) throw paneNotFound(paneId);
      const agentLabel = normalizeReportedAgentLabel(reqStr(params, "agent"));
      const source = canonicalReportSource(reqStr(params, "source"), agentLabel);
      if (isOfficialAgentSource(source, agentLabel)) return { type: "ok" };
      const entry = tracker.entry(pane.id);
      const mutation = entry.ts.releaseAgent(source, agentLabel, optNum(params, "seq"), Date.now());
      if (mutation?.agentReleased) {
        const agent = parseAgentLabel(agentLabel);
        if (agent) tracker.detector.suppressAgent(pane.id, agent);
      }
      tracker.apply(pane.id, mutation);
      return { type: "ok" };
    },

    "pane.clear_agent_authority": (params) => {
      const paneId = reqStr(params, "pane_id");
      const pane = findPane(daemon, paneId);
      if (!pane) throw paneNotFound(paneId);
      const requested = optStr(params, "source");
      const authority = tracker.entry(pane.id).ts.hookAuthority;
      const source = requested === null ? null : canonicalReportSource(requested, authority?.agentLabel ?? requested.slice(requested.indexOf(":") + 1));
      tracker.apply(pane.id, tracker.entry(pane.id).ts.clearHookAuthority(source, optNum(params, "seq"), Date.now()));
      return { type: "ok" };
    },

    "pane.report_metadata": (params) => {
      const paneId = reqStr(params, "pane_id");
      const pane = findPane(daemon, paneId);
      if (!pane) throw paneNotFound(paneId);
      const source = normalizeMetadataSource(reqStr(params, "source"));
      const ttl = normalizeMetadataTtl(optNum(params, "ttl_ms"));
      const tokens = params.tokens === undefined || params.tokens === null ? null : normalizeMetadataTokens(params.tokens as Record<string, unknown>);
      const entry = tracker.entry(pane.id);
      if (tokens && entry.tokens.keyCountAfterPatch(tokens) > MAX_METADATA_TOKEN_KEYS_PER_RESOURCE) {
        throw new ApiFailure("metadata_token_limit", `pane metadata may contain at most ${MAX_METADATA_TOKEN_KEYS_PER_RESOURCE} tokens`);
      }
      const labels = params.state_labels as Record<string, unknown> | undefined | null;
      const stateLabels = labels ? Object.fromEntries(Object.entries(labels).filter(([, v]) => typeof v === "string")) as Record<string, string> : null;
      const agent = optStr(params, "agent");
      tracker.reportMetadata(
        pane.id,
        {
          source,
          agent: agent === null ? null : normalizeReportedAgentLabel(agent),
          appliesToSource: optStr(params, "applies_to_source"),
          title: optStr(params, "title"),
          displayAgent: optStr(params, "display_agent"),
          stateLabels,
          reportedAt: Date.now(),
          expiresAt: ttl === null ? null : Date.now() + ttl,
        },
        optNum(params, "seq"),
        tokens,
        ttl,
        { title: optBool(params, "clear_title"), displayAgent: optBool(params, "clear_display_agent"), stateLabels: optBool(params, "clear_state_labels") },
      );
      return { type: "ok" };
    },

    "events.wait": async (params, { gone }) => {
      const match = params.match_event as Params | undefined;
      if (!match || typeof match !== "object") throw new ApiFailure("invalid_request", "invalid request: missing field `match_event`");
      if (match.event !== "pane_agent_status_changed" && match.event !== "pane.agent_status_changed") {
        throw new ApiFailure("unsupported_event_wait_match", "events.wait currently supports pane agent status matches");
      }
      const paneId = reqStr(match, "pane_id");
      const wanted = reqEnum(match, "agent_status", STATUSES);
      const pane = findPane(daemon, paneId);
      if (!pane) throw paneNotFound(paneId);
      const timeoutMs = optNum(params, "timeout_ms");
      const matched = (data: Record<string, unknown>) => ({
        type: "wait_matched",
        event: { event: "pane_agent_status_changed", data: waitMatchedData(data) },
      });
      const current = daemon.paneInfo(pane);
      if (current.agent_status === wanted) return matched(current as unknown as Record<string, unknown>);
      return await new Promise((resolve, reject) => {
        const onEvent = (event: { event: string; data: Record<string, unknown> }) => {
          if (event.event !== "pane_agent_status_changed" || event.data.pane_id !== pane.id) return;
          if (event.data.agent_status !== wanted) return;
          cleanup();
          resolve(matched(event.data));
        };
        const timer = timeoutMs === null ? null : setTimeout(() => {
          cleanup();
          reject(new ApiFailure("timeout", "timed out waiting for event match"));
        }, timeoutMs);
        const watch = setInterval(() => {
          if (!gone?.()) return;
          cleanup();
          reject(clientGone());
        }, WAIT_POLL_MS);
        const cleanup = () => {
          daemon.off("event", onEvent);
          clearInterval(watch);
          if (timer) clearTimeout(timer);
        };
        daemon.on("event", onEvent);
      });
    },

    "server.agent_manifests": () => {
      const status = readManifestStatus();
      return { type: "agent_manifest_status", last_check_unix: status.last_check_unix ?? null, last_result: status.last_result ?? null, manifests: manifestSummaries().map((s) => manifestInfo(s, status)) };
    },

    "server.reload_agent_manifests": () => {
      const status = readManifestStatus();
      return { type: "agent_manifest_reload", manifests: reloadManifests().map((s) => manifestInfo(s, status)) };
    },

    "server.update_agent_manifests": async () => {
      await updateAgentManifests();
      const status = readManifestStatus();
      return { type: "agent_manifest_status", last_check_unix: status.last_check_unix ?? null, last_result: status.last_result ?? null, manifests: reloadManifests().map((s) => manifestInfo(s, status)) };
    },

    "integration.list": () => ({ type: "integration_list", integrations: integrationList() }),
    "integration.install": (params) => {
      const target = reqStr(params, "target");
      return { type: "integration_install", target, details: integrationInstall(target) };
    },
    "integration.uninstall": (params) => {
      const target = reqStr(params, "target");
      return { type: "integration_uninstall", target, details: integrationUninstall(target) };
    },
  });

  const reportResume = (pane: PaneState, source: string, agentLabel: string, argv: string[] | null) => {
    if (!argv) return { type: "ok" };
    const entry = tracker.entry(pane.id);
    if (!entry.ts.canRecordReportedResume(source, agentLabel)) {
      throw new ApiFailure("resume_not_accepted", "resume_argv requires the reporter to hold the pane; report its state with pane.report_agent first");
    }
    entry.ts.recordReportedResume(source, agentLabel, argv);
    tracker.syncPersistence(pane, entry);
    daemon.emit("dirty");
    return { type: "ok" };
  };

  daemon.agentRuntimeSink = tracker;
  tracker.start();
  return tracker;
}

function normalizeReportedAgentLabel(agent: string): string {
  const trimmed = agent.trim();
  if (trimmed.length === 0) throw new ApiFailure("invalid_agent", "agent must not be empty");
  return parseAgentLabel(trimmed) ?? trimmed;
}

function validateResumeArgv(value: unknown): string[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new ApiFailure("invalid_request", "invalid request: invalid type for `resume_argv`, expected a sequence of strings");
  if (value.length === 0 || (value[0] as string).trim().length === 0) throw new ApiFailure("invalid_resume_argv", "resume_argv must start with a non-empty program");
  if (value.some((item: string) => /\p{Cc}/u.test(item))) throw new ApiFailure("invalid_resume_argv", "resume_argv must not contain control characters");
  return value as string[];
}
