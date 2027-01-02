import { tr } from "@handler/shared/i18n";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { PermissionMode, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeSession } from "@handler/shared/plugin-daemon";
import { claudeSdkStatus, forkSession, installClaudeSdk } from "../claude-sdk.js";
import { AGENT_SOURCE, CLAUDE_EFFORTS, claudeModes, AGENT_UI_CONTROL_OPS, AGENT_UI_EVENTS, AGENT_UI_METHODS, HANDLER_VERSION, holdKeyOf, readEnv, type AgentUiAsk, type AgentUiForkInfo, type AgentUiForkPlacement, type AgentUiBackground, type AgentUiEnd, type AgentUiHelper, type AgentUiImage, type AgentUiLimit, type AgentUiStuck, type NewAgentPermissionMode, type PaneRequest, type SplitDirection, type TeamSettings } from "@handler/shared";
import { stripTitle, type Daemon, type MethodContext, type MethodHandler, type OpenPaneRequest, type Params } from "../../daemon.js";
import { optBool, optNum, optStr, reqStr, requirePane, requireWorkspace, strArray } from "../../methods/params.js";
import { ApiFailure, isSidePane, leafPaneIds, sideConsoleKey, type PaneState, type WorkspaceState } from "../../state.js";
import { paneEnvironment } from "../../terminal.js";
import { openerNames, openWith, rulesFor } from "../talks.js";
import type { AgentPaneRuntime, AgentRuntimeProvider, AgentRuntimeSink, AgentStartOptions, RuntimeStatus } from "../runtime-port.js";
import type { LiveSession } from "../../settings/live.js";
import { withPaneAdditions } from "../../plugins/pane-additions.js";
import { claudeProfiles, DEFAULT_PROFILE, profileNamed, profileUsable } from "./profiles.js";
import { acceptFolderTrust, folderTrusted } from "./trust.js";
import { ClaudeArgsError, emptyLaunch, isClaudeSubcommand, parseClaudeArgs, parseClaudeCommandLine, type ClaudeLaunch } from "./claude-args.js";
import { deskMethods, type AgentDesk } from "../desk.js";
import { ProviderPanes, chatName } from "../providers/panes.js";
import type { ProviderSession } from "../providers/session.js";
import { copyExtras, saveForkMark } from "./attachments.js";
import { agentConfigMethods, trustsFolder } from "./config.js";
import { recentFolders, userPath } from "./folders.js";
import { cloneName, forkNote, forkPoint, ForkPointError, leftText, readTranscript, type ForkPoint, type ForkSource, type TranscriptEntry } from "./fork.js";
import type { ProcessHolder } from "./held-process.js";
import { limitHit } from "./limit.js";
import { withLaterPictures } from "./later-pictures.js";
import { McpRefresher } from "./mcp-refresh.js";
import { folderRefusesRemote } from "./remote.js";
import { AgentPaneSession, holdsConversation, transcriptPath, type SendPriority } from "./session.js";
import { writeReport } from "./report.js";
import { TranscriptMemory } from "./transcript-memory.js";
import { DEFAULT_TITLE } from "./title.js";
import { options, options as currentOptions } from "../../options.js";
import { patchTeamSettings } from "../../team-settings.js";
import { describeRequest } from "../../ext/activity.js";
import { usageReadings } from "../../usage-readings.js";
import { parseTodoOp } from "./todos.js";
import { askClaudeLine, WorkLines } from "./work-line.js";
import { setLeadFinder } from "../talks.js";

const SESSION_SOURCE = `${AGENT_SOURCE}claude`;
const PERMISSION_MODES: readonly PermissionMode[] = ["default", "acceptEdits", "bypassPermissions", "plan", "dontAsk", "auto"];
const PRIORITIES: readonly string[] = ["now", "next", "later"];
const FORK_PLACEMENTS: readonly string[] = ["right", "down", "tab"];
const TRANSCRIPT_WAIT_MS = 1500;
const TRANSCRIPT_POLL_MS = 150;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const TITLE_REFRESH_MS = 1000;
const LIMIT_CHECK_MS = 5000;
const MCP_REFRESH_MS = 60_000;
const SLEEP_GAP_MS = 30_000;
const INHERITED_CLAUDE_KEYS = [
  "CLAUDECODE",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SSE_PORT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_BRIDGE_SESSION_ID",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
  "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING",
];

export interface AgentPaneHostOptions {
  resumeOnRestore: boolean;
  continueInterrupted: boolean;
  keepAlive: boolean;
  holder: ProcessHolder | null;
  startupDelayMs: number;
  claudeExecutable: () => string | null;
}

interface Reported {
  status: RuntimeStatus | null;
  sessionId: string | null;
  reason: string | null;
}

interface PaneActivity {
  gistFor: string;
  gist: string | null;
  helpers: AgentUiHelper[];
  background: AgentUiBackground[];
  stuck: AgentUiStuck | null;
  asks: AgentUiAsk[];
  requests: PaneRequest[];
  since: string | null;
  step: string | null;
  limit: AgentUiLimit | null;
  end: AgentUiEnd | null;
}

function runtimeStatus(session: AgentPaneSession): RuntimeStatus {
  if (session.trustRequired) return "blocked";
  if (session.status === "starting") return session.resumesWork ? "working" : "idle";
  if (session.status === "exited") return "idle";
  return session.worksBehind ? "working" : session.status;
}

function terminalTitle(session: AgentPaneSession): string | null {
  if (["1", "true", "yes", "on"].includes((session.paneEnv.CLAUDE_CODE_DISABLE_TERMINAL_TITLE ?? "").toLowerCase())) return null;
  return `${session.status === "working" || session.worksBehind ? "◐" : "✳"} ${session.title}`;
}

function resumeArgv(session: AgentPaneSession): string[] {
  const argv = session.forkedFrom && !session.hasTranscript()
    ? ["claude", "--resume", session.forkedFrom, "--fork-session", "--session-id", session.sessionId!]
    : session.hasTranscript()
      ? ["claude", "--resume", session.sessionId!]
      : ["claude", "--session-id", session.sessionId!];
  if (session.forkedFrom && session.forkedAt && !session.hasTranscript()) argv.push("--resume-session-at", session.forkedAt);
  else if (session.rewindAt && session.hasTranscript()) argv.push("--resume-session-at", session.rewindAt);
  if (session.transcriptCwd !== session.cwd) argv.push("--handler-transcript-cwd", session.transcriptCwd);
  if (session.launch.nextCwd) argv.push("--handler-next-cwd", session.launch.nextCwd);
  if (session.launch.profile || session.launch.profileFixed) argv.push("--handler-profile", session.launch.profile ?? DEFAULT_PROFILE);
  if (session.launch.profile && !session.launch.profileFixed) argv.push("--handler-profile-auto");
  if (session.launch.remote) argv.push("--handler-remote");
  if (session.launch.remote && session.remoteSession) argv.push("--handler-remote-session", session.remoteSession);
  for (const dir of session.addedDirectories) argv.push("--add-dir", dir);
  if (session.effort) argv.push("--effort", session.effort);
  if (session.permissionMode && session.permissionMode !== "default") argv.push("--permission-mode", session.permissionMode);
  return argv;
}

function transcriptExists(sessionId: string, cwds: string[], found: (path: string) => boolean = holdsConversation): boolean {
  if (cwds.some((cwd) => found(transcriptPath(cwd, sessionId)))) return true;
  const projects = join(homedir(), ".claude", "projects");
  try {
    return readdirSync(projects).some((dir) => found(join(projects, dir, `${sessionId}.jsonl`)));
  } catch {
    return false;
  }
}

export function newPaneMode(team: TeamSettings, configured: NewAgentPermissionMode): PermissionMode | null {
  const own = PERMISSION_MODES.find((mode) => mode === team.permission_mode);
  return own ?? (configured === "inherit" ? null : configured);
}

export function withNewPaneDefaults(launch: ClaudeLaunch, team: TeamSettings, configured: NewAgentPermissionMode): ClaudeLaunch {
  const permissionMode = launch.permissionMode ?? newPaneMode(team, configured);
  const allowDangerouslySkipPermissions = launch.allowDangerouslySkipPermissions || permissionMode === "bypassPermissions";
  if (launch.resume || launch.continueLast) return { ...launch, permissionMode, allowDangerouslySkipPermissions };
  return {
    ...launch,
    model: launch.model ?? team.model ?? null,
    effort: launch.effort ?? team.effort ?? null,
    permissionMode,
    allowDangerouslySkipPermissions,
  };
}

function typedByUser(params: Params, context: MethodContext): boolean {
  return context.clientId !== null && optBool(params, "typed");
}

function laterPictures(params: Params): boolean {
  return optStr(params, "pictures") === "later";
}

function claudeError(err: unknown): never {
  if (err instanceof ClaudeArgsError) throw new ApiFailure("invalid_request", err.message);
  throw err;
}

type AnySession = AgentPaneSession | ProviderSession;

export class AgentPaneHost implements AgentRuntimeProvider {
  private readonly sessions = new Map<string, AgentPaneSession>();
  private readonly reported = new Map<string, Reported>();
  private readonly activities = new Map<string, PaneActivity>();
  private readonly workLines = new WorkLines<AnySession>((session) => this.publishWorkLine(session), (session, prompt) => (session instanceof AgentPaneSession ? askClaudeLine(session, prompt) : session.features.aside ? session.askAside(prompt, false) : Promise.resolve(session.title)));
  private readonly reports = new Set<string>();
  private readonly transcripts = new TranscriptMemory();
  private readonly launches = new Map<string, { launch: ClaudeLaunch; env: Record<string, string> }>();
  private sink: AgentRuntimeSink | null = null;
  private readonly awaitingTrust = new Map<string, () => void>();
  private rateLimit: unknown = null;
  private readonly forkOrigins = new Map<string, { from: string; at: string | null }>();
  private pendingOpen: { launch: ClaudeLaunch; env: Record<string, string> } | null = null;
  private restoreDelay = 0;
  private nextReopenAt = 0;
  private titleTimer: NodeJS.Timeout | null = null;
  private limitTimer: NodeJS.Timeout | null = null;
  private continuing = false;
  private continuedAt = 0;
  private readonly mcp = new McpRefresher(() => [...this.sessions.values()]);
  readonly providers: ProviderPanes;

  constructor(
    private readonly daemon: Daemon,
    private readonly options: AgentPaneHostOptions,
  ) {
    this.providers = new ProviderPanes(daemon, {
      environment: (pane, extra) => this.environment(pane, extra),
      sink: () => this.sink,
      shown: (pane, session) => this.syncActivity(pane, session),
      forget: (paneId) => this.activities.delete(paneId),
      stagger: (begin) => this.stagger(begin),
      name: (pane, session) => pane.label ?? daemon.state.tab(pane.tabId).customName ?? chatName(session),
      cloneName: (name) => cloneName(name, this.takenNames()),
      resumeOnRestore: options.resumeOnRestore,
      rules: (pane) => {
        const { instructions } = daemon.state.workspace(pane.workspaceId).settings;
        const { prompt, rules } = rulesFor(pane.id, pane.workspaceId);
        return [instructions, prompt, rules].filter(Boolean).join("\n\n") || null;
      },
      inTeam: (pane) => currentOptions().session.continue_team_after_limit && this.inTeam(pane),
      defaults: (pane, agent) => {
        const team = this.ownDefaults(daemon.state.workspace(pane.workspaceId).settings, agent);
        return { model: team.model ?? null, effort: team.effort ?? null, mode: team.permission_mode ?? null };
      },
    });
    setLeadFinder((workspaceId) => {
      const workspace = daemon.state.workspaces.find(({ id }) => id === workspaceId);
      return (workspace && this.leadPane(workspace, (pane) => this.chat(pane.id) !== null)?.id) ?? null;
    });
  }

  agentFor(workspaceId: string | null): string {
    const workspace = this.daemon.state.workspaces.find(({ id }) => id === workspaceId);
    return workspace?.settings.agent ?? options().agents.default;
  }

  private ownDefaults(team: TeamSettings, agent: string): TeamSettings {
    return (team.agent ?? "claude") === agent ? team : {};
  }

  attachSink(sink: AgentRuntimeSink | null): void {
    if (!sink || this.sink === sink) return;
    this.sink = sink;
    sink.setRuntimeProvider(this);
    for (const session of this.sessions.values()) this.report(session);
    this.providers.reportAll();
  }

  chat(paneId: string): AgentPaneSession | ProviderSession | null {
    return this.sessions.get(paneId) ?? this.providers.session(paneId);
  }

  session(paneId: string): AgentPaneSession | null {
    return this.sessions.get(paneId) ?? null;
  }

  liveSessions(): LiveSession[] {
    return [...this.sessions.values()]
      .filter((session) => session.status !== "starting" && session.status !== "exited" && !session.stopped && profileUsable(session.launch.profile))
      .map((session) => ({ paneId: session.paneId, cwd: session.cwd, profile: session.launch.profile, env: session.env, skills: session.skills, control: (op, args) => session.control(op, args) }));
  }

  runtime(paneId: string): AgentPaneRuntime | null {
    const session = this.sessions.get(paneId);
    if (!session) return this.providers.runtime(paneId);
    return {
      agent: "claude",
      prompt: async (text) => session.send(text, []),
      sendKeys: (keys) => session.pressKeys(keys),
      read: (source, lines, format) => session.read(source, lines, format),
      interrupt: () => void session.interrupt(),
      explain: () => ({ status: session.status, sdkState: session.sdkState, sdkStateAt: session.sdkStateAt, cards: session.cards() }),
    };
  }

  async start(paneId: string, options: AgentStartOptions): Promise<{ argv: string[] }> {
    if (options.kind !== "claude") return await this.providers.start(paneId, options);
    const pane = this.daemon.state.pane(paneId);
    let launch: ClaudeLaunch;
    try {
      launch = parseClaudeArgs(options.args);
    } catch (err) {
      claudeError(err);
    }
    const session = this.convert(pane, launch, {});
    await session.waitReady(options.timeoutMs);
    return { argv: ["claude", ...options.args] };
  }

  async handleCommandLine(pane: PaneState, commandLine: string): Promise<boolean> {
    let command;
    try {
      command = parseClaudeCommandLine(commandLine);
    } catch {
      return false;
    }
    if (!command || isClaudeSubcommand(command.args)) return false;
    let launch: ClaudeLaunch;
    try {
      launch = parseClaudeArgs(command.args);
    } catch (err) {
      claudeError(err);
    }
    if (pane.popupId === sideConsoleKey(pane.tabId)) this.openBesideConsole(pane, launch, command.env);
    else this.convert(pane, launch, command.env);
    return true;
  }

  private openBesideConsole(pane: PaneState, launch: ClaudeLaunch, env: Record<string, string>): PaneState {
    const panes = leafPaneIds(this.daemon.state.tab(pane.tabId).root);
    const target = panes.find((id) => !isSidePane(this.daemon.state.pane(id))) ?? panes[0]!;
    const cwd = this.daemon.foregroundCwds.get(pane.id) ?? pane.cwd;
    return this.openWithLaunch({ placement: "split", targetPaneId: target, direction: "right", focus: true, cwd, kind: "agent" }, { launch, env });
  }

  convert(pane: PaneState, launch: ClaudeLaunch, extraEnv: Record<string, string>): AgentPaneSession {
    const inheritedEnv = { ...(this.daemon.paneEnv.get(pane.id) ?? {}), ...extraEnv };
    if (pane.kind === "agent") {
      this.kill(pane.id);
    } else {
      this.daemon.killTerminal(pane.id);
      pane.kind = "agent";
      pane.launchArgv = null;
      pane.restoreError = null;
    }
    if (Object.keys(inheritedEnv).length > 0) this.daemon.paneEnv.set(pane.id, inheritedEnv);
    this.launches.set(pane.id, { launch, env: inheritedEnv });
    this.spawn(pane);
    this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) });
    this.daemon.scheduleSave();
    return this.sessions.get(pane.id)!;
  }

  reopen(request: OpenPaneRequest, closed: Pick<PaneState, "id" | "agentResume" | "agentSession"> & Partial<Pick<PaneState, "agentChat">>): PaneState {
    if (closed.agentChat) return this.providers.reopen(request, closed.agentChat);
    const saved = this.restoredLaunch(closed);
    const exists = (id: string | null | undefined) => !!id && transcriptExists(id, [saved?.transcriptCwd ?? request.cwd, request.cwd]);
    const launch = !saved ? emptyLaunch() : exists(saved.sessionId) ? { ...saved, resume: saved.sessionId, resumeAt: null, forkSession: false, sessionId: null } : exists(saved.resume) ? saved : emptyLaunch();
    return this.openWithLaunch({ ...request, kind: "agent" }, { launch, env: {} });
  }

  private restoredLaunch(pane: Pick<PaneState, "id" | "agentResume" | "agentSession">): ClaudeLaunch | null {
    if (pane.agentResume?.argv[0] === "claude") {
      try {
        const launch = parseClaudeArgs(pane.agentResume.argv.slice(1));
        if (launch.resume || launch.sessionId) return { ...launch, model: null };
      } catch (err) {
        console.error(`agent ${pane.id}: saved resume argv ignored: ${(err as Error).message}`);
      }
    }
    if (pane.agentSession?.kind === "id" && pane.agentSession.agent === "claude") return { ...emptyLaunch(), resume: pane.agentSession.value };
    return null;
  }

  private environment(pane: PaneState, extra: Record<string, string>): Record<string, string> {
    const env = paneEnvironment(process.env, {
      workspaceId: pane.workspaceId,
      tabId: pane.tabId,
      paneId: pane.id,
      socketPath: this.daemon.options.socketPath,
      binPath: this.daemon.options.binPath,
    });
    for (const key of INHERITED_CLAUDE_KEYS) delete env[key];
    Object.assign(env, extra);
    const shellBin = readEnv("SHELL_BIN", env);
    if (shellBin && env.PATH) env.PATH = env.PATH.split(delimiter).filter((p) => p !== shellBin).join(delimiter);
    env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = "1";
    env.CLAUDE_CODE_ENABLE_TODO_TOOLS ??= this.todoTools();
    env.CLAUDE_AGENT_SDK_CLIENT_APP = `handler/${HANDLER_VERSION}`;
    return withPaneAdditions(env);
  }

  private begin(session: AgentPaneSession, held = false): void {
    if (session.isClosed) return;
    const started = session.start();
    if (held) void started.then(() => this.refreshTodoTools(session), () => undefined);
    started.catch((err: Error) => {
      session.markExited(err.message);
      console.error(`agent ${session.paneId}: start failed: ${err.message}`);
    });
  }

  private async getSdk(): Promise<void> {
    await installClaudeSdk();
    for (const session of this.sessions.values()) if (session.needsSdk) this.begin(session);
  }

  private todoTools(): string {
    return this.daemon.todoTools ? "1" : "0";
  }

  applyTodoTools(): void {
    for (const session of this.sessions.values()) this.refreshTodoTools(session);
  }

  private refreshTodoTools(session: AgentPaneSession): void {
    const own = this.daemon.paneEnv.get(session.paneId)?.CLAUDE_CODE_ENABLE_TODO_TOOLS ?? process.env.CLAUDE_CODE_ENABLE_TODO_TOOLS;
    session.applyEnv({ CLAUDE_CODE_ENABLE_TODO_TOOLS: own ?? this.todoTools() }).catch((err: Error) => console.error(`agent ${session.paneId}: todo tools: ${err.message}`));
  }

  spawn(pane: PaneState): void {
    if (this.providers.takes(pane)) return this.providers.spawn(pane);
    const prepared = this.launches.get(pane.id) ?? this.pendingOpen;
    this.launches.delete(pane.id);
    this.pendingOpen = null;
    const restoring = !prepared;
    const held = restoring && !pane.agentRun?.stopped && this.options.holder?.has(pane.id) === true;
    let launch = prepared?.launch ?? this.restoredLaunch(pane) ?? emptyLaunch();
    if (restoring && (!launch.resume || launch.forkSession) && launch.sessionId && transcriptExists(launch.sessionId, [launch.transcriptCwd ?? pane.cwd, pane.cwd])) {
      launch = { ...launch, resume: launch.sessionId, resumeAt: null, forkSession: false, sessionId: null };
    }
    const lost = restoring && !held && launch.resume !== null && !transcriptExists(launch.resume, [launch.transcriptCwd ?? pane.cwd, pane.cwd]);
    if (lost && transcriptExists(launch.resume!, [launch.transcriptCwd ?? pane.cwd, pane.cwd], existsSync)) {
      launch = { ...launch, resume: null, resumeAt: null, forkSession: false, sessionId: null };
    } else if (lost) {
      console.error(`agent ${pane.id}: session ${launch.resume} has no transcript; restoring as a terminal pane`);
      pane.kind = "terminal";
      pane.agentSession = null;
      pane.agentResume = null;
      pane.agentRun = null;
      pane.agentLimit = null;
      this.daemon.spawnTerminal(pane);
      this.daemon.scheduleSave();
      return;
    }
    const team = this.ownDefaults(this.daemon.state.workspace(pane.workspaceId).settings, "claude");
    if (prepared) launch = { ...withNewPaneDefaults(launch, team, this.daemon.newAgentPermissionMode), remote: launch.remote || this.remoteByDefault(pane.cwd) };
    const asked = launch;
    const choose = prepared ? () => claudeProfiles()?.forNewPane?.({ workspaceId: pane.workspaceId, env: prepared.env, fresh: !asked.resume && !asked.continueLast, profile: asked.profile, fixed: asked.profileFixed }) ?? null : null;
    const later = choose !== null && this.daemon.pluginCode?.settling === true;
    const chosen = later ? null : (choose?.() ?? null);
    if (chosen) launch = { ...launch, profile: chosen.profile, profileFixed: chosen.fixed };
    const env = this.environment(pane, prepared?.env ?? this.daemon.paneEnv.get(pane.id) ?? {});
    const session: AgentPaneSession = new AgentPaneSession(pane.id, {
      cwd: pane.cwd,
      env,
      launch,
      chooseProfile: later ? choose : null,
      teamRules: () => {
        const { instructions } = this.daemon.state.workspace(pane.workspaceId).settings;
        const added = rulesFor(pane.id, pane.workspaceId);
        const join = (rules: string | null) => [instructions, rules].filter(Boolean).join("\n\n") || null;
        return { prompt: join(added.prompt), rules: join(added.rules), covered: added.covered };
      },
      claudeExecutable: this.options.claudeExecutable,
      forkOrigin: (sessionId, cwd) => this.forkOrigin(sessionId, cwd),
      limit: restoring ? pane.agentLimit : null,
      interrupted: restoring && (launch.resume || held) && !pane.agentRun?.stopped ? pane.agentRun : null,
      continueInterrupted: this.options.continueInterrupted,
      continuesAfterLimit: () => options().session.continue_team_after_limit && this.inTeam(pane),
      noticesLimit: () => options().session.continue_team_after_limit,
      pluginsReady: () => this.daemon.pluginCode?.ready ?? Promise.resolve(),
      keepAlive: this.options.keepAlive,
      holder: this.options.holder,
      held,
      pace: () => this.pace(),
      remoteName: () => this.remoteName(pane),
      remoteByDefault: (cwd) => this.remoteByDefault(cwd),
      workspaceId: () => pane.workspaceId,
    });
    session.stopped = restoring && pane.agentRun?.stopped === true;
    this.sessions.set(pane.id, session);
    this.wire(pane, session);
    if (chosen?.note) session.noteProfile(chosen.note);
    const begin = () => this.begin(session, held);
    if (session.stopped) {
      void session.park();
      return;
    }
    if (held) {
      begin();
      return;
    }
    if (!folderTrusted(pane.cwd)) {
      this.awaitingTrust.set(pane.id, begin);
      session.onTrust = (accept) => this.answerTrust(session, accept);
      session.markTrustRequired();
      return;
    }
    if (restoring && launch.resume) {
      if (!this.options.resumeOnRestore) {
        void session.park();
        return;
      }
      this.stagger(begin);
      return;
    }
    begin();
  }

  private stagger(begin: () => void): void {
    const delay = this.restoreDelay;
    this.restoreDelay += this.options.startupDelayMs;
    if (delay > 0) setTimeout(begin, delay);
    else begin();
  }

  private paneName(session: AgentPaneSession): string {
    const pane = this.daemon.state.pane(session.paneId);
    return pane.label ?? this.daemon.state.tab(pane.tabId).customName ?? (session.title === DEFAULT_TITLE ? basename(session.cwd) : session.title);
  }

  private remoteByDefault(cwd: string): boolean {
    return this.daemon.remoteControl && !folderRefusesRemote(cwd);
  }

  private remoteName(pane: PaneState): string {
    const team = this.daemon.state.workspaceLabel(this.daemon.state.workspace(pane.workspaceId));
    return `${team} / ${this.paneName(this.sessions.get(pane.id)!)}`;
  }

  private async setRemoteAll(on: boolean): Promise<{ changed: number; failed: number }> {
    const done = on ? ["on", "connecting"] : ["off"];
    const targets = [...this.sessions.values()].filter((session) => session.status !== "exited" && !session.trustRequired && !done.includes(session.state().remote.status));
    let failed = 0;
    for (const session of targets) {
      await session.setRemote(on).catch((err: Error) => console.error(`agent ${session.paneId}: remote control: ${err.message}`));
      if (on && session.state().remote.status !== "on") failed += 1;
    }
    return { changed: targets.length - failed, failed };
  }

  private async pace(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.nextReopenAt);
    this.nextReopenAt = at + this.options.startupDelayMs;
    if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
  }

  holderRestored(): void {
    for (const session of this.sessions.values()) session.retryCut();
  }

  private wire(pane: PaneState, session: AgentPaneSession): void {
    session.on("message", (entry) => {
      const message = entry.message as { type?: string; rate_limit_info?: unknown };
      if (message.type === "rate_limit_event") {
        if (!session.launch.profile) this.rateLimit = message.rate_limit_info ?? null;
        if (!session.isReplaying) usageReadings.note(session.launch.profile, message.rate_limit_info);
      }
      const hit = message.type === "assistant" && !session.isReplaying ? limitHit(message) : null;
      if (hit) usageReadings.noteHit(session.launch.profile, hit);
      this.daemon.publish(AGENT_UI_EVENTS.message, { pane_id: pane.id, seq: entry.seq, message: entry.message });
    });
    session.on("request", (request) => this.daemon.publish(AGENT_UI_EVENTS.request, { pane_id: pane.id, request }));
    session.on("resolved", (requestId, by) => this.daemon.publish(AGENT_UI_EVENTS.requestResolved, { pane_id: pane.id, request_id: requestId, by }));
    session.on("title", () => {
      if (this.sessions.get(pane.id) === session && this.daemon.state.panes.has(pane.id)) this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) });
    });
    session.on("todos", (list) => {
      if (this.sessions.get(pane.id) === session) this.daemon.publish(AGENT_UI_EVENTS.todos, { pane_id: pane.id, list });
    });
    session.on("work", (work) => {
      if (this.sessions.get(pane.id) === session) this.daemon.publish(AGENT_UI_EVENTS.work, { pane_id: pane.id, work });
    });
    session.on("draft", (text, mode) => this.daemon.publish(AGENT_UI_EVENTS.draft, { pane_id: pane.id, text, mode }));
    session.on("state", (state) => {
      if (this.sessions.get(pane.id) !== session) return;
      this.daemon.publish(AGENT_UI_EVENTS.state, { pane_id: pane.id, state });
      if (pane.cwd !== session.cwd && this.daemon.state.panes.has(pane.id)) {
        pane.cwd = session.cwd;
        this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) });
        this.daemon.scheduleSave();
      }
      this.daemon.contain(`agent ${pane.id}`, () => this.syncActivity(pane, session));
      this.report(session);
      this.remember(pane, session);
    });
  }

  private syncActivity(pane: PaneState, session: AgentPaneSession | ProviderSession): void {
    if (this.chat(pane.id) !== session || !this.daemon.state.panes.has(pane.id)) return;
    const last = this.activities.get(pane.id);
    const gistFor = `${session.status} ${session.requests()[0]?.id ?? ""} ${session.messages.at(-1)?.seq ?? 0}`;
    const { asks, since } = session.turn();
    const next: PaneActivity = {
      gistFor,
      gist: last?.gistFor === gistFor ? last.gist : session.gist(),
      helpers: session.state().helpers,
      background: session.status === "idle" ? session.background() : [],
      stuck: session.stuck(),
      asks: asks.map((ask) => ({ ...ask, at: ask.at ?? last?.asks.find((old) => old.id === ask.id)?.at ?? new Date().toISOString() })),
      requests: session.requests().map((request) => ({ id: request.id, ...describeRequest(request) })),
      since,
      step: session.status === "working" ? session.step() : null,
      limit: session.state().limit,
      end: session.end,
    };
    this.activities.set(pane.id, next);
    const shown = (activity: PaneActivity | undefined): string => JSON.stringify([activity?.gist ?? null, activity?.helpers ?? [], activity?.background ?? [], activity?.stuck ?? null, activity?.asks ?? [], activity?.requests ?? [], activity?.since ?? null, activity?.step ?? null, activity?.limit ?? null, activity?.end ?? null]);
    if (shown(last) === shown(next)) return;
    this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) });
  }

  private answerTrust(session: AgentPaneSession, accept: boolean): void {
    const begin = this.awaitingTrust.get(session.paneId);
    if (!begin) return;
    if (!accept) {
      session.markExited(null, true);
      return;
    }
    this.awaitingTrust.delete(session.paneId);
    session.onTrust = null;
    acceptFolderTrust(session.cwd);
    session.markTrusted();
    begin();
    for (const paneId of [...this.awaitingTrust.keys()]) {
      const waiting = this.sessions.get(paneId);
      if (waiting && waiting.status !== "exited" && folderTrusted(waiting.cwd)) this.answerTrust(waiting, true);
    }
  }

  private forkOrigin(sessionId: string, cwd: string): { from: string | null; at: string | null } | null {
    const saved = transcriptExists(sessionId, [cwd]);
    for (const session of this.sessions.values()) {
      if (session.sessionId !== sessionId) continue;
      if (!session.hasTranscript() && !saved) return session.forkedFrom ? { from: session.forkedFrom, at: session.forkedAt } : { from: null, at: null };
      if (session.rewindAt) return { from: sessionId, at: session.rewindAt };
    }
    if (saved) return null;
    return this.forkOrigins.get(sessionId) ?? null;
  }

  private remember(pane: PaneState, session: AgentPaneSession): void {
    if (session.sessionId && session.forkedFrom) this.forkOrigins.set(session.sessionId, { from: session.forkedFrom, at: session.forkedAt });
    if (!session.sessionId || !this.daemon.state.panes.has(pane.id)) return;
    const run = session.runState();
    if (JSON.stringify(run) !== JSON.stringify(pane.agentRun)) {
      pane.agentRun = run;
      this.daemon.scheduleSave();
    }
    const limit = session.savedLimit;
    if (JSON.stringify(limit) !== JSON.stringify(pane.agentLimit)) {
      pane.agentLimit = limit;
      this.daemon.scheduleSave();
      if (limit?.unfinished) setImmediate(() => claudeProfiles()?.limited?.(pane.id));
    }
    const argv = resumeArgv(session);
    const sameSession = pane.agentSession?.value === session.sessionId;
    const sameArgv = pane.agentResume?.argv.join("\u0000") === argv.join("\u0000");
    if (sameSession && sameArgv) return;
    pane.agentSession = { source: SESSION_SOURCE, agent: "claude", kind: "id", value: session.sessionId };
    pane.agentResume = { source: SESSION_SOURCE, agent: "claude", argv };
    if (!sameSession) this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) });
    this.daemon.scheduleSave();
  }

  private report(session: AgentPaneSession): void {
    if (!this.sink) return;
    if (session.stopped && session.status === "exited") {
      if (this.reported.delete(session.paneId)) this.sink.reportRuntimeExit(session.paneId);
      return;
    }
    const status = runtimeStatus(session);
    const card = session.cards()[0];
    const reason = session.trustRequired ? "trust" : card ? `${card.kind}:${card.toolName}` : session.status === "exited" ? "exited" : null;
    const last = this.reported.get(session.paneId);
    if (last && last.status === status && last.sessionId === session.sessionId && last.reason === reason) return;
    const known = this.daemon.state.panes.get(session.paneId)?.agentSession?.value;
    const replaced = !!known && !!session.sessionId && known !== session.sessionId;
    this.reported.set(session.paneId, { status, sessionId: session.sessionId, reason });
    this.sink.reportRuntimeStatus(session.paneId, {
      agent: "claude",
      status,
      sessionId: session.sessionId,
      sessionStartSource: replaced ? "clear" : session.startSource,
      reason,
    });
  }

  processId(paneId: string): number | null {
    return this.chat(paneId)?.processId ?? null;
  }

  kill(paneId: string): void {
    if (this.providers.kill(paneId)) return;
    const session = this.sessions.get(paneId);
    if (!session) return;
    this.sessions.delete(paneId);
    this.reported.delete(paneId);
    this.activities.delete(paneId);
    this.awaitingTrust.delete(paneId);
    session.discard();
    this.sink?.reportRuntimeExit(paneId);
  }

  async shutdown(handoff = false): Promise<void> {
    if (this.titleTimer) clearInterval(this.titleTimer);
    if (this.limitTimer) clearInterval(this.limitTimer);
    this.providers.shutdown();
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    for (const session of sessions) {
      if (handoff) session.detach();
      else session.terminate();
    }
  }

  private requireSession(params: Params): AgentPaneSession {
    const requested = reqStr(params, "pane_id");
    const pane = requirePane(this.daemon, requested);
    const session = this.sessions.get(pane.id);
    if (!session) throw new ApiFailure("pane_not_agent", `pane ${requested} is not an agent pane`);
    return session;
  }

  private openParams(params: Params): OpenPaneRequest {
    const placement = (optStr(params, "placement") ?? "tab") as OpenPaneRequest["placement"];
    if (!["split", "tab", "workspace"].includes(placement)) throw new ApiFailure("invalid_request", `unknown placement ${placement}`);
    const focus = optBool(params, "focus", true);
    const label = optStr(params, "label");
    if (placement === "split") {
      const target = requirePane(this.daemon, optStr(params, "target_pane_id") ?? this.daemon.state.focusedPaneId() ?? "");
      return {
        placement,
        targetPaneId: target.id,
        direction: (optStr(params, "direction") ?? "right") as SplitDirection,
        ratio: optNum(params, "ratio"),
        focus,
        cwd: optStr(params, "cwd") ?? this.daemon.newTerminalCwd(target.cwd),
        kind: "agent",
        label,
      };
    }
    if (placement === "tab") {
      const workspaceId = optStr(params, "workspace_id");
      const workspace = workspaceId ? requireWorkspace(this.daemon, workspaceId) : this.daemon.requireFocusedWorkspace();
      return { placement, workspaceId: workspace.id, focus, cwd: optStr(params, "cwd") ?? this.daemon.teamCwd(workspace), kind: "agent", label, tabLabel: optStr(params, "tab_label") };
    }
    return { placement, focus, cwd: optStr(params, "cwd") ?? this.daemon.focusedCwdIn(this.daemon.state.focusedWorkspace()), kind: "agent", label, workspaceLabel: optStr(params, "workspace_label") };
  }

  private launchFromParams(params: Params, context: MethodContext): ClaudeLaunch {
    const launch = emptyLaunch();
    launch.model = optStr(params, "model");
    const effort = optStr(params, "effort");
    if (effort !== null && !EFFORTS.includes(effort)) throw new ApiFailure("invalid_request", `unknown effort ${effort}`);
    launch.effort = effort;
    const profile = optStr(params, "profile");
    launch.profile = profileNamed(profile);
    launch.profileFixed = profile !== null;
    const mode = optStr(params, "permission_mode");
    if (mode !== null && !PERMISSION_MODES.includes(mode as PermissionMode)) throw new ApiFailure("invalid_request", `unknown permission mode ${mode}`);
    launch.permissionMode = mode as PermissionMode | null;
    if (mode === "bypassPermissions") launch.allowDangerouslySkipPermissions = true;
    launch.resume = optStr(params, "resume");
    launch.forkSession = optBool(params, "fork_session");
    launch.sessionId = optStr(params, "session_id");
    launch.prompt = optStr(params, "prompt");
    launch.promptTyped = typedByUser(params, context);
    if (launch.forkSession && !launch.resume) throw new ApiFailure("invalid_request", "fork_session needs resume");
    return launch;
  }

  private leadOf(workspace: WorkspaceState): AnySession | null {
    if (workspace.kind !== "team") return null;
    const lead = this.leadPane(workspace, (pane) => this.chat(pane.id) !== null);
    return lead ? this.chat(lead.id) : null;
  }

  private leadPane(workspace: WorkspaceState, talks: (pane: PaneState) => boolean): PaneState | null {
    if (workspace.kind !== "team") return null;
    const panes = this.daemon.workspacePanes(workspace).filter((pane) => !pane.parentPaneId && talks(pane));
    return panes.find((pane) => this.daemon.tabRole(this.daemon.state.tab(pane.tabId))?.rank === "lead") ?? panes[0] ?? null;
  }

  private isLead(session: AnySession): boolean {
    const pane = this.daemon.state.panes.get(session.paneId);
    return pane !== undefined && this.leadOf(this.daemon.state.workspace(pane.workspaceId)) === session;
  }

  private inTeam(pane: PaneState): boolean {
    const session = this.chat(pane.id);
    if (!session || this.daemon.state.workspace(pane.workspaceId).kind !== "team") return false;
    return this.isLead(session) || this.daemon.tabRole(this.daemon.state.tab(pane.tabId))?.rank === "member";
  }

  private get handingOver(): boolean {
    return this.daemon.stopping || this.options.holder?.handingOver === true;
  }

  claudeSessions(): ClaudeSession[] {
    if (this.handingOver) return [];
    const held = this.daemon.state.sidebar.collapsedSpaceKeys;
    return [...this.sessions.values()].map((session) => {
      const { running, approvals, tasks } = session.forkSource();
      return {
        paneId: session.paneId,
        workspaceId: this.daemon.state.panes.get(session.paneId)?.workspaceId ?? null,
        profile: session.launch.profile,
        fixed: session.launch.profileFixed,
        limit: session.savedLimit,
        lead: this.isLead(session),
        held: holdKeyOf(held, session.paneId) !== null,
        ready: session.readyToContinue,
        working: running || approvals.length > 0,
        tasks,
        use: (profile) => session.setProfile(profileNamed(profile)),
        continueWith: (move) =>
          session.continueAfterLimit(async () => {
            await this.daemon.saveNow();
            return !this.handingOver;
          }, move),
      };
    });
  }

  private async continueLimited(): Promise<void> {
    if (this.continuing || this.handingOver) return;
    const now = Date.now();
    if (now - this.continuedAt < options().session.limit_continue_gap_seconds * 1000) return;
    const held = this.daemon.state.sidebar.collapsedSpaceKeys;
    const waiting = [...this.sessions.values(), ...this.providers.all()].filter((session) => session.limitDue(now) && holdKeyOf(held, session.paneId) === null);
    const [next] = waiting.sort((a, b) => Number(this.isLead(b)) - Number(this.isLead(a)) || a.savedLimit!.resets_at! - b.savedLimit!.resets_at!);
    if (!next) return;
    this.continuing = true;
    this.continuedAt = now;
    try {
      await next.continueAfterLimit(async () => {
        await this.daemon.saveNow();
        return !this.handingOver;
      });
    } catch (err) {
      console.error(`agent ${next.paneId}: continue after limit: ${(err as Error).message}`);
    } finally {
      this.continuing = false;
    }
  }

  private publishWorkLine(session: AnySession): void {
    const workspace = this.daemon.state.workspaces.find((item) => this.leadOf(item) === session);
    if (workspace) this.daemon.publish("workspace_updated", { workspace: this.daemon.workspaceInfo(workspace) });
  }

  register(): void {
    void this.workLines.load();
    void usageReadings.load();
    this.daemon.workLineOf = (workspace) => {
      const lead = options().session.summarize_workspaces ? this.leadOf(workspace) : null;
      return lead ? this.workLines.of(lead) : null;
    };
    this.daemon.claudeCommandHandler = (pane, commandLine) => this.handleCommandLine(pane, commandLine);
    this.daemon.paneInfoHooks.push((pane, info) => {
      const session = this.sessions.get(pane.id);
      const other = session ? null : this.providers.title(pane.id);
      if (!session && !other) return;
      const title = session ? terminalTitle(session) : other;
      if (!session) info.agent_features = this.providers.features(pane.id);
      info.terminal_title = title;
      info.terminal_title_stripped = title === null ? null : stripTitle(title);
      const activity = this.activities.get(pane.id);
      if (!activity) return;
      info.agent_gist = activity.gist;
      info.agent_stuck = activity.stuck;
      if (activity.asks.length > 0) info.agent_asks = activity.asks;
      if (activity.requests.length > 0) info.agent_requests = activity.requests;
      if (activity.since) info.agent_since = activity.since;
      if (activity.step) info.agent_step = activity.step;
      if (activity.limit) info.agent_limit = activity.limit;
      if (activity.end) info.agent_end = activity.end;
      if (activity.helpers.length > 0) info.agent_helpers = activity.helpers;
      if (activity.background.length > 0) info.agent_background = activity.background;
    });
    setInterval(() => {
      this.mcp.check().catch((err: Error) => console.error(`mcp refresh: ${err.message}`));
    }, MCP_REFRESH_MS).unref();
    let ticked = Date.now();
    this.titleTimer = setInterval(() => {
      const slept = Date.now() - ticked > SLEEP_GAP_MS;
      ticked = Date.now();
      for (const session of this.sessions.values()) {
        session.refreshTitle().catch((err: Error) => console.error(`agent ${session.paneId}: title: ${err.message}`));
        this.daemon.contain(`agent ${session.paneId}`, () => {
          if (session.profileArrived) this.begin(session);
        });
      }
      for (const session of [...this.sessions.values(), ...this.providers.all()]) {
        this.daemon.contain(`agent ${session.paneId}`, () => {
          if (slept) session.touch();
          const pane = this.daemon.state.panes.get(session.paneId);
          if (pane) this.syncActivity(pane, session);
        });
      }
      for (const workspace of options().session.summarize_workspaces ? this.daemon.state.workspaces : []) {
        this.daemon.contain(`work line ${workspace.id}`, () => {
          const lead = this.leadOf(workspace);
          if (lead) this.workLines.check(lead);
        });
      }
    }, TITLE_REFRESH_MS);
    this.titleTimer.unref();
    this.limitTimer = setInterval(() => void this.continueLimited(), LIMIT_CHECK_MS);
    this.limitTimer.unref();
    this.registerFor(this.methods());
  }

  private methods(): Record<string, MethodHandler> {
    return {
      ...agentConfigMethods((params) => this.requireSession(params)),
      [AGENT_UI_METHODS.report]: async (params) => {
        const session = this.requireSession(params);
        if (this.reports.has(session.paneId)) throw new ApiFailure("agent_report_busy", tr("agent.a_report_for_this_pane_is"));
        const name = this.paneName(session);
        this.reports.add(session.paneId);
        try {
          return { type: "agent_report", ...(await writeReport(session, name, session.abortSignal)) };
        } catch (err) {
          throw new ApiFailure("agent_report_failed", (err as Error).message);
        } finally {
          this.reports.delete(session.paneId);
        }
      },
      [AGENT_UI_METHODS.todos]: (params) => ({ type: "agent_todos", list: this.requireSession(params).todoView() }),
      [AGENT_UI_METHODS.todo]: (params, context) => {
        const session = this.requireSession(params);
        const op = parseTodoOp(params.op);
        if (!op) throw new ApiFailure("invalid_request", "unknown todo op");
        try {
          return { type: "agent_todos", list: session.changeTodos(op, typedByUser(params, context)) };
        } catch (err) {
          throw new ApiFailure("invalid_request", (err as Error).message);
        }
      },
      [AGENT_UI_METHODS.work]: () => ({ type: "agent_work", panes: [...this.sessions.values(), ...this.providers.all()].map((session) => ({ pane_id: session.paneId, work: session.work() })) }),
      [AGENT_UI_METHODS.providers]: () => ({ type: "agent_providers", providers: this.providers.list().map((provider) => (provider.agent === "claude" && this.options.claudeExecutable() ? { ...provider, view: "chat" as const } : provider)), default: options().agents.default }),
      [AGENT_UI_METHODS.taskOutput]: async (params) => {
        const session = this.requireSession(params);
        try {
          return { type: "agent_task_output", ...(await session.taskOutput(reqStr(params, "task_id"))) };
        } catch (err) {
          throw new ApiFailure("task_output_failed", (err as Error).message);
        }
      },
      [AGENT_UI_METHODS.open]: (params, context) => {
        const agent = optStr(params, "agent") ?? (this.namesClaude(params) ? "claude" : this.agentFor(this.workspaceOf(params)));
        if (agent !== "claude") {
          const given = { ...params, agent };
          const opened = openWith(params, { prompt: optStr(params, "prompt"), clientId: context.clientId, agent }, () => this.providers.open(this.openParams(params), this.providers.launchFrom(given, typedByUser(params, context))));
          return { type: "agent_ui_opened", pane: this.daemon.paneInfo(opened) };
        }
        const launch = this.launchFromParams(params, context);
        const request = this.openParams(params);
        const holder = { launch, env: {} as Record<string, string> };
        const opened = this.withOpeners(params, launch, context, () => this.openWithLaunch(request, holder));
        return { type: "agent_ui_opened", pane: this.daemon.paneInfo(opened) };
      },
      [AGENT_UI_METHODS.trust]: (params) => {
        const session = this.requireSession(params);
        if (!this.awaitingTrust.has(session.paneId)) throw new ApiFailure("invalid_request", "pane is not waiting for folder trust");
        this.answerTrust(session, optBool(params, "accept"));
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.inputHistory]: async (params) => ({ type: "agent_input_history", entries: await this.requireSession(params).inputHistory(optNum(params, "limit") ?? 100) }),
      [AGENT_UI_METHODS.convert]: (params, context) => {
        const requested = reqStr(params, "pane_id");
        const pane = requirePane(this.daemon, requested);
        const agent = optStr(params, "agent");
        if (agent && agent !== "claude") {
          this.providers.convert(pane, agent, { prompt: strArray(params, "argv")[0] ?? null }, typedByUser(params, context));
          return { type: "pane_info", pane: this.daemon.paneInfo(pane) };
        }
        let launch: ClaudeLaunch;
        try {
          launch = parseClaudeArgs(strArray(params, "argv"));
        } catch (err) {
          claudeError(err);
        }
        launch.promptTyped = typedByUser(params, context);
        const opened = this.withOpeners(params, launch, context, () => {
          if (pane.popupId === sideConsoleKey(pane.tabId)) return this.openBesideConsole(pane, launch, {});
          this.convert(pane, launch, {});
          return pane;
        });
        return { type: "pane_info", pane: this.daemon.paneInfo(opened) };
      },
      [AGENT_UI_METHODS.history]: (params) => {
        const session = this.requireSession(params);
        return { type: "agent_history", messages: laterPictures(params) ? withLaterPictures(session.messages) : session.messages, ...session.writing(), state: session.state(), requests: session.requests(), work: session.work(), opening_draft: session.openingDraft };
      },
      [AGENT_UI_METHODS.earlier]: async (params) => ({ type: "agent_earlier", ...(await this.requireSession(params).earlier({ head: optBool(params, "head"), count: optNum(params, "count"), before: optNum(params, "before"), pictures: laterPictures(params) })) }),
      [AGENT_UI_METHODS.send]: (params, context) => {
        const session = this.requireSession(params);
        const images = Array.isArray(params.images) ? (params.images as AgentUiImage[]) : [];
        const priority = optStr(params, "priority");
        if (priority !== null && !PRIORITIES.includes(priority)) throw new ApiFailure("invalid_request", `unknown priority ${priority}`);
        session.send(optStr(params, "text") ?? "", images, priority as SendPriority | null, null, typedByUser(params, context));
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.limitResume]: (params) => {
        try {
          this.requireSession(params).setLimitResume(optBool(params, "on"));
        } catch (err) {
          if (err instanceof ApiFailure) throw err;
          throw new ApiFailure("agent_not_limited", (err as Error).message);
        }
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.draft]: (params) => {
        const session = this.requireSession(params);
        const mode = optStr(params, "mode") === "append" ? "append" : "replace";
        session.setDraft(reqStr(params, "text"), mode);
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.respond]: (params) => {
        const session = this.requireSession(params);
        const requestId = reqStr(params, "request_id");
        const kind = session.pendingKind(requestId);
        if (!kind) throw new ApiFailure("request_not_found", `request ${requestId} not pending`);
        const result = params.result as Record<string, unknown> | undefined;
        if (!result || typeof result !== "object") throw new ApiFailure("invalid_request", "result is required");
        if (kind === "permission" && result.behavior !== "allow" && result.behavior !== "deny") throw new ApiFailure("invalid_request", "result must be a PermissionResult");
        if (kind === "elicitation" && !["accept", "decline", "cancel"].includes(String(result.action))) throw new ApiFailure("invalid_request", "result must be an ElicitationResult");
        if (kind === "dialog" && result.behavior !== "completed" && result.behavior !== "cancelled") throw new ApiFailure("invalid_request", "result must be a UserDialogResult");
        try {
          session.respond(requestId, result as PermissionResult, "ui");
        } catch (err) {
          throw new ApiFailure("request_not_found", (err as Error).message);
        }
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.interrupt]: async (params) => {
        await this.requireSession(params).interrupt();
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.setModel]: async (params) => {
        await this.requireSession(params).setModel(optStr(params, "model"));
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.setEffort]: async (params) => {
        const effort = optStr(params, "effort");
        if (effort !== null && !EFFORTS.includes(effort)) throw new ApiFailure("invalid_request", `unknown effort ${effort}`);
        await this.requireSession(params).setEffort(effort);
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.setProfile]: async (params) => {
        const session = this.requireSession(params);
        const profile = profileNamed(reqStr(params, "profile"));
        const { running, approvals, tasks } = session.forkSource();
        if (profile !== session.launch.profile) {
          if (running || approvals.length > 0) throw new ApiFailure("agent_busy", tr("agent.profile_busy"));
          if (tasks.length > 0 && !optBool(params, "force")) throw new ApiFailure("agent_tasks_running", tr("agent.profile_ends_tasks", { count: tasks.length, tasks: tasks.join(", ") }));
        }
        await session.setProfile(profile);
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.moveTeam]: async (params) => {
        const workspace = requireWorkspace(this.daemon, reqStr(params, "workspace_id"));
        const cwd = userPath(reqStr(params, "cwd"));
        const settings = patchTeamSettings(workspace.settings, { cwd });
        if (!trustsFolder(cwd, params)) return { type: "folder_untrusted", cwd };
        const before = new Set([workspace.settings.cwd, this.daemon.state.panes.get(workspace.tabs[0]!.rootPaneId)?.cwd]);
        workspace.settings = settings;
        const sessions = this.daemon.workspacePanes(workspace).flatMap((pane) => this.sessions.get(pane.id) ?? []).filter((session) => before.has(session.cwd) && session.cwd !== cwd);
        const moved = await Promise.all(sessions.map((session) => session.moveTo(cwd, false)));
        this.daemon.scheduleSave();
        this.daemon.publish("workspace_updated", { workspace: this.daemon.workspaceInfo(workspace) });
        return { type: "agent_team_moved", cwd, moved: moved.filter(Boolean).length, waiting: moved.filter((done) => !done).length, workspace: this.daemon.workspaceInfo(workspace) };
      },
      [AGENT_UI_METHODS.setPermissionMode]: async (params) => {
        const mode = reqStr(params, "mode");
        if (!PERMISSION_MODES.includes(mode as PermissionMode)) throw new ApiFailure("invalid_request", `unknown permission mode ${mode}`);
        await this.requireSession(params).setPermissionMode(mode as PermissionMode);
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.remote]: async (params) => {
        const session = this.requireSession(params);
        await session.setRemote(optBool(params, "enabled"));
        return { type: "agent_remote", remote: session.state().remote };
      },
      [AGENT_UI_METHODS.remoteAll]: async (params) => ({ type: "agent_remote_all", ...(await this.setRemoteAll(optBool(params, "enabled"))) }),
      [AGENT_UI_METHODS.commands]: async (params) => {
        const { commands, models } = await this.requireSession(params).commands();
        return { type: "agent_commands", commands, models, modes: claudeModes(), efforts: CLAUDE_EFFORTS };
      },
      [AGENT_UI_METHODS.control]: async (params) => {
        const op = reqStr(params, "op");
        if (!(AGENT_UI_CONTROL_OPS as readonly string[]).includes(op)) throw new ApiFailure("invalid_request", `unknown control ${op}`);
        const args = Array.isArray(params.args) ? params.args : [];
        try {
          return { type: "agent_control", result: (await this.requireSession(params).control(op, args)) ?? null };
        } catch (err) {
          throw new ApiFailure("agent_control_failed", (err as Error).message);
        }
      },
      [AGENT_UI_METHODS.attachImage]: async (params) => {
        const session = this.requireSession(params);
        try {
          const attachment = await session.attachImage(reqStr(params, "path"), optStr(params, "caption"));
          return { type: "agent_image_attached", uuid: attachment.uuid, path: attachment.path };
        } catch (err) {
          throw new ApiFailure("invalid_request", (err as Error).message);
        }
      },
      [AGENT_UI_METHODS.image]: async (params) => {
        const session = this.requireSession(params);
        const uuid = reqStr(params, "uuid");
        const toolUseId = optStr(params, "tool_use_id");
        const image = toolUseId ? await session.toolPicture({ message: uuid, toolUseId, index: optNum(params, "index") ?? 1, at: optNum(params, "at") }) : await session.imageData(uuid);
        if (!image) throw new ApiFailure("image_not_found", `image ${String(params.uuid)} not found`);
        return { type: "agent_image", media_type: image.media_type, data: image.data };
      },
      [AGENT_UI_METHODS.rateLimits]: (params) => ({
        type: "agent_rate_limits",
        windows: Object.fromEntries(Object.entries(usageReadings.of(this.requireSession(params).launch.profile)).map(([key, { used, resets_at }]) => [key, { used_percentage: used, resets_at }])),
      }),
      [AGENT_UI_METHODS.usage]: async () => {
        const sessions = [...this.sessions.entries()].map(([paneId, session]) => ({ pane_id: paneId, ...session.usage() }));
        let account: unknown = null;
        for (const session of this.sessions.values()) {
          if (session.launch.profile) continue;
          try {
            account = await session.accountInfo();
          } catch {
            account = null;
          }
          if (account) break;
        }
        return { type: "agent_ui_usage", sessions, rate_limit: this.rateLimit, account };
      },
      [AGENT_UI_METHODS.sessions]: async (params) => ({ type: "agent_sessions", sessions: await this.requireSession(params).sessions() }),
      [AGENT_UI_METHODS.resume]: async (params) => {
        const session = this.requireSession(params);
        await session.resumeSession(reqStr(params, "session_id"), optBool(params, "fork_session"));
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.recentFolders]: async (params) => {
        const raw = optStr(params, "cwd");
        const cwd = raw === null ? null : userPath(raw);
        const open = [...this.daemon.state.panes.values()].map((pane) => pane.cwd);
        return { type: "agent_folders", cwd, folders: await recentFolders(open, cwd, optNum(params, "limit") ?? 40) };
      },
      [AGENT_UI_METHODS.forkInfo]: async (params) => {
        const { info } = await this.planFork(this.requireSession(params), optStr(params, "message_uuid"));
        return { type: "agent_fork_info", info };
      },
      [AGENT_UI_METHODS.fork]: async (params, context) => {
        const forked = await this.fork(this.requireSession(params), params, context);
        return { type: "agent_ui_forked", pane: this.daemon.paneInfo(forked.pane), session_id: forked.sessionId, source_session_id: forked.sourceId, info: forked.info };
      },
      [AGENT_UI_METHODS.close]: (params) => {
        this.requireSession(params).stop();
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.unqueue]: async (params) => ({ type: "agent_unqueued", ...(await this.requireSession(params).unqueue(optStr(params, "uuid"))) }),
      [AGENT_UI_METHODS.rewind]: async (params, context) => {
        try {
          const mode = optStr(params, "mode") ?? "both";
          const text = optStr(params, "text");
          if (mode === "summarize_from" || mode === "summarize_up_to") throw new ApiFailure("unsupported", "summarize rewind is not available through the Agent SDK");
          if (!["both", "conversation", "code"].includes(mode)) throw new ApiFailure("invalid_request", `unknown rewind mode ${mode}`);
          await this.requireSession(params).rewind(reqStr(params, "user_message_uuid"), mode as "both" | "conversation" | "code", text === null ? null : { text, typed: typedByUser(params, context) });
        } catch (err) {
          if (err instanceof ApiFailure) throw err;
          throw new ApiFailure("invalid_request", (err as Error).message);
        }
        return { type: "ok" };
      },
      [AGENT_UI_METHODS.rewindInfo]: async (params) => {
        try {
          return { type: "agent_rewind_info", ...(await this.requireSession(params).rewindInfo(reqStr(params, "user_message_uuid"))) };
        } catch (err) {
          if (err instanceof ApiFailure) throw err;
          throw new ApiFailure("invalid_request", (err as Error).message);
        }
      },
      [AGENT_UI_METHODS.files]: async (params) => {
        const files = await this.requireSession(params).files(optStr(params, "query") ?? "", optNum(params, "limit") ?? 50);
        return { type: "agent_files", files };
      },
    };
  }

  private workspaceOf(params: Params): string | null {
    const target = optStr(params, "target_pane_id");
    return optStr(params, "workspace_id") ?? (target ? (this.daemon.state.panes.get(target)?.workspaceId ?? null) : (this.daemon.state.focusedWorkspace()?.id ?? null));
  }

  private namesClaude(params: Params): boolean {
    return ["resume", "session_id", "fork_session"].some((name) => params[name] !== undefined && params[name] !== null && params[name] !== false);
  }

  private registerFor(methods: Record<string, MethodHandler>): void {
    const claude: AgentDesk = { owns: (paneId) => this.sessions.has(paneId), nameOf: () => "Claude", handlers: methods };
    this.daemon.registerMethods(deskMethods([this.providers, claude], claude));
    const sdkStatus = () => ({ type: "claude_sdk", ...claudeSdkStatus() });
    this.daemon.registerMethods({
      "claude_sdk.status": sdkStatus,
      "claude_sdk.install": async () => {
        await this.getSdk().catch((err: Error) => {
          throw new ApiFailure("claude_sdk_failed", err.message);
        });
        return sdkStatus();
      },
    });
  }

  private takenNames(): Set<string> {
    const labels = [...this.daemon.state.panes.values()].map((pane) => pane.label);
    const tabs = this.daemon.state.workspaces.flatMap((workspace) => workspace.tabs.map((tab) => tab.customName));
    return new Set([...labels, ...tabs].filter((name): name is string => !!name));
  }

  private async forkEntries(session: AgentPaneSession, source: ForkSource): Promise<TranscriptEntry[]> {
    const last = source.limit || source.running ? null : session.lastMessageUuid();
    const deadline = Date.now() + TRANSCRIPT_WAIT_MS;
    for (;;) {
      const entries = source.path ? await this.transcripts.entries(source.path) : [];
      const settled = last ? entries.some((entry) => entry.uuid === last) : entries.length > 0 || session.lastMessageUuid() === null;
      if (settled || Date.now() >= deadline) return entries;
      await sleep(TRANSCRIPT_POLL_MS);
    }
  }

  private async planFork(session: AgentPaneSession, messageUuid: string | null): Promise<{ source: ForkSource; point: ForkPoint; info: AgentUiForkInfo }> {
    const pane = this.daemon.state.pane(session.paneId);
    const source = session.forkSource();
    const entries = await this.forkEntries(session, source);
    if (entries.length === 0 && session.lastMessageUuid() !== null) throw new ApiFailure("transcript_not_found", tr("agent.the_conversation_file_couldnt_be_found"));
    let point: ForkPoint;
    try {
      point = forkPoint(entries, source, messageUuid);
    } catch (err) {
      if (err instanceof ForkPointError) throw new ApiFailure("invalid_request", err.message);
      throw err;
    }
    const name = this.paneName(session);
    return {
      source,
      point,
      info: {
        session_id: source.sessionId,
        name,
        label: cloneName(name, this.takenNames()),
        cwd: session.cwd,
        model: session.launch.model ?? session.model,
        effort: session.effort,
        permission_mode: newPaneMode(this.daemon.state.workspace(pane.workspaceId).settings, this.daemon.newAgentPermissionMode) ?? session.permissionMode,
        draft: point.draft,
        ...point.coverage,
        left_text: leftText(point.coverage.left),
      },
    };
  }

  private async fork(session: AgentPaneSession, params: Params, context: MethodContext): Promise<{ pane: PaneState; sessionId: string; info: AgentUiForkInfo; sourceId: string | null }> {
    const placement = (optStr(params, "placement") ?? "right") as AgentUiForkPlacement;
    if (!FORK_PLACEMENTS.includes(placement)) throw new ApiFailure("invalid_request", `unknown placement ${placement}`);
    const messageUuid = optStr(params, "message_uuid");
    const planned = await this.planFork(session, messageUuid);
    const { source, point } = planned;
    const label = optStr(params, "label")?.trim() || planned.info.label;
    const info = { ...planned.info, label };
    let sessionId: string = randomUUID();
    let resume = point.at ? source.sessionId : null;
    let resumeAt = point.at;
    if (point.at && source.sessionId && source.path) {
      let anchor: string | null = point.at;
      if (point.compacted) {
        ({ sessionId } = await forkSession(source.sessionId, { upToMessageId: point.at, title: label }));
        resume = sessionId;
        resumeAt = null;
        const copied = await readTranscript(join(dirname(source.path), `${sessionId}.jsonl`));
        anchor = copied.findLast((entry) => entry.type === "user" || entry.type === "assistant")?.uuid ?? null;
      } else {
        await copyExtras(await session.extras(), sessionId, point.kept);
      }
      await saveForkMark(sessionId, forkNote(info.name, info, messageUuid !== null), anchor);
    }
    const pane = this.daemon.state.panes.get(session.paneId);
    if (!pane || this.sessions.get(session.paneId) !== session) throw new ApiFailure("pane_not_found", tr("agent.the_original_pane_was_closed_while"));
    const launch: ClaudeLaunch = {
      ...session.launch,
      nextCwd: null,
      remote: false,
      remoteSession: null,
      sessionId: resume === sessionId ? null : sessionId,
      resume,
      resumeAt,
      transcriptCwd: null,
      forkSession: resume !== null && resume !== sessionId,
      continueLast: false,
      model: info.model,
      effort: session.effort,
      permissionMode: info.permission_mode as PermissionMode,
      allowDangerouslySkipPermissions: session.launch.allowDangerouslySkipPermissions || info.permission_mode === "bypassPermissions",
      prompt: optStr(params, "prompt"),
      promptTyped: typedByUser(params, context),
    };
    const env = { ...(this.daemon.paneEnv.get(pane.id) ?? {}) };
    const common = { focus: optBool(params, "focus", true), cwd: session.cwd, kind: "agent" as const, label, env };
    const request: OpenPaneRequest =
      placement === "tab"
        ? { ...common, placement: "tab", workspaceId: pane.workspaceId, tabLabel: label }
        : { ...common, placement: "split", targetPaneId: pane.id, direction: placement };
    const opened = this.openWithLaunch(request, { launch, env });
    const clone = this.sessions.get(opened.id);
    if (clone && !launch.prompt) clone.openingDraft = point.draft;
    return { pane: opened, sessionId, info, sourceId: source.sessionId };
  }

  private withOpeners(params: Params, launch: ClaudeLaunch, context: MethodContext, open: () => PaneState): PaneState {
    const names = openerNames(params);
    if (names.length > 0 && (launch.resume || launch.continueLast)) throw new ApiFailure("invalid_request", `${names.join(", ")} cannot be used with a resumed session`);
    return openWith(params, { prompt: launch.prompt, clientId: context.clientId, agent: "claude" }, open);
  }

  private openWithLaunch(request: OpenPaneRequest, prepared: { launch: ClaudeLaunch; env: Record<string, string> }): PaneState {
    this.pendingOpen = prepared;
    try {
      return this.daemon.openPane(request).pane;
    } finally {
      this.pendingOpen = null;
    }
  }
}
