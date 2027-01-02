import { tr } from "@handler/shared/i18n";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { AGENT_UI_EVENTS, AGENT_UI_METHODS, PANE_FEATURES, type AgentUiForkInfo, type AgentUiImage, type AgentUiProvider } from "@handler/shared";
import type { Daemon, MethodContext, MethodHandler, OpenPaneRequest, Params } from "../../daemon.js";
import { optBool, optNum, optStr, reqStr } from "../../methods/params.js";
import { ApiFailure, isDirectory, type AgentChatState, type PaneState } from "../../state.js";
import { startAgentResumes } from "../../agent-resume.js";
import { writeFiles } from "../../settings/files.js";
import { keepsTalks, pastTalks } from "../../search/past-talks.js";
import type { AgentDesk } from "../desk.js";
import { extractReport, saveReport } from "../runtime/report.js";
import { agentProfiles, profileEnv, profileNamed } from "../runtime/profiles.js";
import { configFiles, instructionFiles } from "./agent-files.js";
import type { AgentPaneRuntime, AgentRuntimeSink, AgentStartOptions, RuntimeStatus } from "../runtime-port.js";
import { withLaterPictures } from "../runtime/later-pictures.js";
import type { SendPriority } from "../runtime/session.js";
import { parseTodoOp } from "../runtime/todos.js";
import { findProgram, listProviders, onProviderAdded, providerOf, viewOf, type Provider } from "./catalog.js";
import { missingText, ProviderSession, type ProviderLaunch } from "./session.js";

type Answer = ReturnType<MethodHandler>;
type Handler = (session: ProviderSession, params: Params, context: MethodContext) => Answer;

export interface ChatLaunch extends ProviderLaunch {
  agent: Provider["agent"];
}

export interface PaneHooks {
  environment(pane: PaneState, extra: Record<string, string>): Record<string, string>;
  sink(): AgentRuntimeSink | null;
  shown(pane: PaneState, session: ProviderSession): void;
  forget(paneId: string): void;
  stagger(begin: () => void): void;
  name(pane: PaneState, session: ProviderSession): string;
  cloneName(name: string): string;
  rules(pane: PaneState): string | null;
  inTeam(pane: PaneState): boolean;
  defaults(pane: PaneState, agent: string): { model: string | null; effort: string | null; mode: string | null };
  resumeOnRestore: boolean;
}

const PRIORITIES: readonly string[] = ["now", "next", "later"];
const PLACEMENTS: readonly string[] = ["right", "down", "tab"];

function statusOf(session: ProviderSession): RuntimeStatus {
  return session.status === "working" || session.status === "blocked" ? session.status : "idle";
}

const REWINDS: readonly string[] = ["both", "conversation", "code"];
const CHAT_OPTIONS: Record<string, "model" | "effort" | "mode" | "resume"> = { "--model": "model", "--effort": "effort", "--permission-mode": "mode", "--mode": "mode", "--resume": "resume" };

function expanded(path: string, cwd: string): string {
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : resolve(cwd, path);
}

function chatArgs(args: string[]): Pick<ProviderLaunch, "model" | "effort" | "mode" | "resume" | "prompt"> {
  const found: ReturnType<typeof chatArgs> = { model: null, effort: null, mode: null, resume: null, prompt: null };
  for (let i = 0; i < args.length; i += 1) {
    const key = CHAT_OPTIONS[args[i]!];
    if (key && args[i + 1] !== undefined) found[key] = args[(i += 1)]!;
    else if (found.prompt === null && !args[i]!.startsWith("-")) found.prompt = args[i]!;
    else throw new ApiFailure("invalid_agent_argument", `a chat pane takes one prompt and ${Object.keys(CHAT_OPTIONS).join(", ")}`);
  }
  return found;
}

export class ProviderPanes implements AgentDesk {
  private readonly sessions = new Map<string, ProviderSession>();
  private readonly reported = new Map<string, string>();
  private readonly featured = new Map<string, string>();
  private opening: { launch: ChatLaunch; env: Record<string, string> } | null = null;

  constructor(
    private readonly daemon: Daemon,
    private readonly hooks: PaneHooks,
  ) {
    onProviderAdded((agent) => this.revive(agent));
  }

  private revive(agent: string): void {
    for (const pane of this.daemon.state.panes.values()) {
      if (pane.kind !== "agent" || pane.agentChat?.agent !== agent || this.sessions.has(pane.id)) continue;
      pane.restoreError = null;
      try {
        this.spawn(pane);
      } catch (err) {
        pane.restoreError = (err as Error).message;
      }
      this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) });
    }
  }

  all(): ProviderSession[] {
    return [...this.sessions.values()];
  }

  session(paneId: string): ProviderSession | null {
    return this.sessions.get(paneId) ?? null;
  }

  takes(pane: PaneState): boolean {
    return this.opening !== null || pane.agentChat !== null;
  }

  list(): AgentUiProvider[] {
    return listProviders((command) => findProgram(command));
  }

  private usable(agent: string): Provider {
    const provider = providerOf(agent);
    if (!provider) throw new ApiFailure("unsupported_agent_kind", `unsupported agent ${agent}`);
    if (viewOf(provider, (command) => findProgram(command)) === "missing") throw new ApiFailure("agent_not_installed", missingText({ ...provider, command: provider.cli }));
    return provider;
  }

  open(request: OpenPaneRequest, launch: ChatLaunch, env: Record<string, string> = {}): PaneState {
    const provider = this.usable(launch.agent);
    if (!findProgram(provider.command)) return this.openTerminal(request, provider);
    this.opening = { launch, env };
    try {
      return this.daemon.openPane({ ...request, kind: "agent" }).pane;
    } finally {
      this.opening = null;
    }
  }

  private openTerminal(request: OpenPaneRequest, provider: Provider): PaneState {
    const { pane } = this.daemon.openPane({ ...request, kind: "terminal" });
    const plan = { paneId: pane.id, agent: provider.agent, argv: [provider.cli], dedupeKey: pane.id };
    startAgentResumes([plan], (paneId) => this.daemon.terminals.get(paneId), 0).catch((err: Error) => console.error(`agent ${pane.id}: ${err.message}`));
    return pane;
  }

  reopen(request: OpenPaneRequest, chat: AgentChatState): PaneState {
    const { agent, session, model, effort, mode, folders, profile } = chat;
    return this.open(request, { agent, resume: session, model, effort, mode, folders, profile, prompt: null, promptTyped: false });
  }

  async start(paneId: string, { kind, args, timeoutMs }: AgentStartOptions): Promise<{ argv: string[] }> {
    const provider = this.convert(this.daemon.state.pane(paneId), kind, chatArgs(args), false);
    await this.sessions.get(paneId)!.waitReady(timeoutMs);
    return { argv: [provider.command, ...provider.args] };
  }

  convert(pane: PaneState, agent: string, given: Partial<ProviderLaunch>, promptTyped: boolean): Provider {
    const provider = this.usable(agent);
    if (!findProgram(provider.command)) throw new ApiFailure("agent_start_unsupported", missingText(provider));
    const paneId = pane.id;
    const env = this.daemon.paneEnv.get(paneId) ?? {};
    this.daemon.killTerminal(paneId);
    if (Object.keys(env).length > 0) this.daemon.paneEnv.set(paneId, env);
    pane.kind = "agent";
    pane.launchArgv = null;
    pane.restoreError = null;
    this.opening = { launch: { agent: provider.agent, model: null, effort: null, mode: null, resume: null, prompt: null, ...given, promptTyped }, env };
    try {
      this.spawn(pane);
    } finally {
      this.opening = null;
    }
    this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) });
    this.daemon.scheduleSave();
    return provider;
  }

  spawn(pane: PaneState): void {
    const prepared = this.opening;
    this.opening = null;
    const chat = pane.agentChat;
    const launch: ChatLaunch = prepared?.launch ?? { agent: chat!.agent, resume: chat!.session, model: chat!.model, effort: chat!.effort, mode: chat!.mode, folders: chat!.folders, profile: chat!.profile, limit: pane.agentLimit, prompt: null, promptTyped: false };
    const env = this.hooks.environment(pane, prepared?.env ?? this.daemon.paneEnv.get(pane.id) ?? {});
    const provider = providerOf(launch.agent);
    if (!provider) throw new ApiFailure("unsupported_agent_kind", tr("agent.its_plugin_is_off", { agent: launch.agent }));
    const run = prepared ? null : pane.agentRun;
    if (prepared && !launch.resume) {
      const { model, effort, mode } = this.hooks.defaults(pane, launch.agent);
      Object.assign(launch, { model: launch.model ?? model, effort: launch.effort ?? effort, mode: launch.mode ?? mode });
    }
    const session: ProviderSession = new ProviderSession(pane.id, {
      provider,
      program: () => findProgram(provider.command, env),
      cwd: pane.cwd,
      env,
      launch,
      interrupted: run,
      workspaceId: () => pane.workspaceId,
      rules: () => this.hooks.rules(pane),
      hasProfiles: () => agentProfiles(launch.agent) !== null,
      profileEnv: (given, profile) => profileEnv(given, profile, launch.agent),
      continuesAfterLimit: () => this.hooks.inTeam(pane),
      ...(keepsTalks(launch.agent) ? { pastTalks: () => pastTalks(launch.agent, session.cwd) } : {}),
    });
    this.sessions.set(pane.id, session);
    pane.agentChat = { agent: launch.agent, session: launch.resume, model: launch.model, effort: launch.effort, mode: launch.mode, folders: launch.folders, profile: launch.profile };
    this.wire(pane, session);
    if (!prepared && (run?.stopped || !this.hooks.resumeOnRestore)) {
      session.park();
      return;
    }
    const begin = () => {
      if (!session.isClosed) session.start().catch((err: Error) => console.error(`agent ${pane.id}: start failed: ${err.message}`));
    };
    if (prepared) begin();
    else this.hooks.stagger(begin);
  }

  private wire(pane: PaneState, session: ProviderSession): void {
    const live = () => this.sessions.get(pane.id) === session && this.daemon.state.panes.has(pane.id);
    session.on("message", ({ seq, message }) => this.daemon.publish(AGENT_UI_EVENTS.message, { pane_id: pane.id, seq, message }));
    session.on("request", (request) => this.daemon.publish(AGENT_UI_EVENTS.request, { pane_id: pane.id, request }));
    session.on("resolved", (requestId, by) => this.daemon.publish(AGENT_UI_EVENTS.requestResolved, { pane_id: pane.id, request_id: requestId, by }));
    session.on("todos", (list) => live() && this.daemon.publish(AGENT_UI_EVENTS.todos, { pane_id: pane.id, list }));
    session.on("work", (work) => live() && this.daemon.publish(AGENT_UI_EVENTS.work, { pane_id: pane.id, work }));
    session.on("draft", (text, mode) => this.daemon.publish(AGENT_UI_EVENTS.draft, { pane_id: pane.id, text, mode }));
    session.on("title", () => live() && this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) }));
    session.on("state", (state) => {
      if (!live()) return;
      this.daemon.publish(AGENT_UI_EVENTS.state, { pane_id: pane.id, state });
      if (pane.cwd !== session.cwd) {
        pane.cwd = session.cwd;
        this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) });
        this.daemon.scheduleSave();
      }
      const features = PANE_FEATURES.filter((name) => state.features?.[name]).join(" ");
      if (this.featured.get(pane.id) !== features) {
        this.featured.set(pane.id, features);
        this.daemon.publish("pane_updated", { pane: this.daemon.paneInfo(pane) });
      }
      this.hooks.shown(pane, session);
      this.tell(session);
      this.remember(pane, session);
    });
  }

  private remember(pane: PaneState, session: ProviderSession): void {
    const chat: AgentChatState = { agent: session.agent, session: session.resumable, model: session.model, effort: session.effort, mode: session.mode, ...(session.addedFolders.length > 0 ? { folders: session.addedFolders } : {}), ...(session.profileName ? { profile: session.profileName } : {}) };
    const run = session.runState();
    const limit = session.savedLimit;
    if (JSON.stringify([chat, run, limit]) === JSON.stringify([pane.agentChat, pane.agentRun, pane.agentLimit])) return;
    pane.agentChat = chat;
    pane.agentRun = run;
    pane.agentLimit = limit;
    this.daemon.scheduleSave();
  }

  reportAll(): void {
    this.reported.clear();
    for (const session of this.sessions.values()) this.tell(session);
  }

  private tell(session: ProviderSession): void {
    const sink = this.hooks.sink();
    if (!sink) return;
    const card = session.cards()[0];
    const report = {
      agent: session.agent,
      status: statusOf(session),
      sessionId: session.resumable,
      sessionStartSource: "resume",
      reason: card ? `${card.kind}:${card.toolName}` : session.status === "exited" ? "exited" : null,
    };
    const key = JSON.stringify(report);
    if (this.reported.get(session.paneId) === key) return;
    this.reported.set(session.paneId, key);
    sink.reportRuntimeStatus(session.paneId, report);
  }

  runtime(paneId: string): AgentPaneRuntime | null {
    const session = this.sessions.get(paneId);
    if (!session) return null;
    return {
      agent: session.agent,
      prompt: async (text) => session.send(text, []),
      sendKeys: (keys) => session.pressKeys(keys),
      read: (source, lines, format) => session.read(source, lines, format),
      interrupt: () => void session.interrupt(),
      explain: () => ({ status: session.status, sdkState: null, sdkStateAt: null, cards: session.cards() }),
    };
  }

  features(paneId: string): string[] {
    return this.featured.get(paneId)?.split(" ").filter(Boolean) ?? [];
  }

  title(paneId: string): string | null {
    const session = this.sessions.get(paneId);
    return session ? `${session.status === "working" ? "◐" : "✳"} ${session.title}` : null;
  }

  kill(paneId: string): boolean {
    const session = this.sessions.get(paneId);
    if (!session) return false;
    this.sessions.delete(paneId);
    this.reported.delete(paneId);
    this.featured.delete(paneId);
    this.hooks.forget(paneId);
    session.close();
    this.hooks.sink()?.reportRuntimeExit(paneId);
    const pane = this.daemon.state.panes.get(paneId);
    if (pane) {
      pane.agentChat = null;
      pane.agentRun = null;
      pane.agentLimit = null;
    }
    return true;
  }

  shutdown(): void {
    for (const session of this.sessions.values()) session.close();
    this.sessions.clear();
  }

  launchFrom(params: Params, typed: boolean): ChatLaunch {
    const agent = reqStr(params, "agent");
    return {
      agent: this.usable(agent).agent,
      model: optStr(params, "model"),
      effort: optStr(params, "effort"),
      mode: optStr(params, "permission_mode"),
      resume: optStr(params, "resume"),
      profile: profileNamed(optStr(params, "profile"), agent),
      prompt: optStr(params, "prompt"),
      promptTyped: typed,
    };
  }

  owns(paneId: string): boolean {
    return this.sessions.has(paneId);
  }

  nameOf(paneId: string): string {
    return this.sessions.get(paneId)?.name ?? "";
  }

  get handlers(): Record<string, MethodHandler> {
    return Object.fromEntries(Object.entries(this.seats).map(([name, handler]) => [name, (params: Params, context: MethodContext) => this.call(handler, this.sessions.get(reqStr(params, "pane_id"))!, params, context)]));
  }

  private async call(handler: Handler, session: ProviderSession, params: Params, context: MethodContext): Promise<Awaited<Answer>> {
    try {
      return await handler(session, params, context);
    } catch (err) {
      if (err instanceof ApiFailure) throw err;
      throw new ApiFailure("agent_request_failed", (err as Error).message);
    }
  }

  private typed(params: Params, context: MethodContext): boolean {
    return context.clientId !== null && optBool(params, "typed");
  }

  private forkInfo(session: ProviderSession): AgentUiForkInfo {
    const pane = this.daemon.state.pane(session.paneId);
    const name = this.hooks.name(pane, session);
    const said = session.said();
    return {
      session_id: session.sessionId,
      name,
      label: this.hooks.cloneName(name),
      cwd: session.cwd,
      model: session.model,
      effort: session.effort,
      permission_mode: session.mode ?? "default",
      permission_name: session.state().modes.find(({ id }) => id === session.mode)?.name,
      draft: null,
      busy: session.status === "working" || session.status === "blocked",
      prompts: said.prompts,
      last: said.last,
      left: { tools: [], answer: false, approvals: 0, queued: session.state().queued.length, tasks: [], prompts: 0, images: 0 },
      left_text: [],
    };
  }

  private async fork(session: ProviderSession, params: Params, context: MethodContext): Promise<Awaited<Answer>> {
    const placement = optStr(params, "placement") ?? "right";
    if (!PLACEMENTS.includes(placement)) throw new ApiFailure("invalid_request", `unknown placement ${placement}`);
    const at = optStr(params, "message_uuid");
    const info = this.forkInfo(session);
    const label = optStr(params, "label")?.trim() || info.label;
    const { sessionId: resume, draft } = at ? await session.forkFrom(at) : { sessionId: await session.forkSession(), draft: null };
    const pane = this.daemon.state.panes.get(session.paneId);
    if (!pane || this.sessions.get(session.paneId) !== session) throw new ApiFailure("pane_not_found", tr("agent.the_original_pane_was_closed_while"));
    const common = { focus: optBool(params, "focus", true), cwd: session.cwd, label };
    const request: OpenPaneRequest =
      placement === "tab" ? { ...common, placement: "tab", workspaceId: pane.workspaceId, tabLabel: label } : { ...common, placement: "split", targetPaneId: pane.id, direction: placement as "right" | "down" };
    const launch: ChatLaunch = { agent: session.agent, model: session.model, effort: session.effort, mode: session.mode, folders: session.addedFolders, profile: session.profileName, resume, openingDraft: draft, prompt: optStr(params, "prompt"), promptTyped: this.typed(params, context) };
    const opened = this.open(request, launch, { ...(this.daemon.paneEnv.get(pane.id) ?? {}) });
    return { type: "agent_ui_forked", pane: this.daemon.paneInfo(opened), session_id: resume ?? "", source_session_id: session.sessionId, info: { ...info, label } };
  }

  private editable(session: ProviderSession): { memory: ReturnType<typeof instructionFiles>; configs: ReturnType<typeof configFiles> } {
    const { files } = session.provider;
    return files ? { memory: instructionFiles(files, session.cwd, session.env), configs: configFiles(files, session.cwd, session.env) } : { memory: [], configs: [] };
  }

  private editablePath(session: ProviderSession, params: Params): string {
    const path = reqStr(params, "path");
    const { memory, configs } = this.editable(session);
    if (![...memory, ...configs].some((file) => file.path === path)) throw new ApiFailure("invalid_request", `${path} is not an instruction or settings file of ${session.name}`);
    return path;
  }

  private folderOf(session: ProviderSession, params: Params): string {
    const path = expanded(reqStr(params, "path"), session.cwd);
    if (!isDirectory(path)) throw new ApiFailure("directory_not_found", tr("agent.the_folder_doesnt_exist", { path }));
    return path;
  }

  private async written(session: ProviderSession): Promise<{ path: string; text: string }> {
    const text = extractReport(await session.askAside(tr("agent.report_prompt"), true));
    if (!text) throw new Error(tr("agent.claude_answered_with_an_empty_report"));
    return await saveReport(this.hooks.name(this.daemon.state.pane(session.paneId), session), text);
  }

  private readonly seats: Record<string, Handler> = {
    [AGENT_UI_METHODS.history]: (session, params) => ({
      type: "agent_history",
      messages: optStr(params, "pictures") === "later" ? withLaterPictures(session.messages) : session.messages,
      ...session.writing(),
      state: session.state(),
      requests: session.requests(),
      work: session.work(),
      opening_draft: session.openingDraft,
    }),
    [AGENT_UI_METHODS.earlier]: () => ({ type: "agent_earlier", messages: [], before: null }),
    [AGENT_UI_METHODS.send]: (session, params, context) => {
      const priority = optStr(params, "priority");
      if (priority !== null && !PRIORITIES.includes(priority)) throw new ApiFailure("invalid_request", `unknown priority ${priority}`);
      session.send(optStr(params, "text") ?? "", Array.isArray(params.images) ? (params.images as AgentUiImage[]) : [], priority as SendPriority | null, null, this.typed(params, context));
      return { type: "ok" };
    },
    [AGENT_UI_METHODS.draft]: (session, params) => {
      session.setDraft(reqStr(params, "text"), optStr(params, "mode") === "append" ? "append" : "replace");
      return { type: "ok" };
    },
    [AGENT_UI_METHODS.respond]: (session, params) => {
      const requestId = reqStr(params, "request_id");
      if (!session.pendingKind(requestId)) throw new ApiFailure("request_not_found", `request ${requestId} not pending`);
      if (!params.result || typeof params.result !== "object") throw new ApiFailure("invalid_request", "result is required");
      session.respond(requestId, params.result as Record<string, unknown>, "ui");
      return { type: "ok" };
    },
    [AGENT_UI_METHODS.interrupt]: async (session) => {
      await session.interrupt();
      return { type: "ok" };
    },
    [AGENT_UI_METHODS.setModel]: async (session, params) => {
      await session.setModel(optStr(params, "model"));
      return { type: "ok" };
    },
    [AGENT_UI_METHODS.setEffort]: async (session, params) => {
      await session.setEffort(optStr(params, "effort"));
      return { type: "ok" };
    },
    [AGENT_UI_METHODS.setPermissionMode]: async (session, params) => {
      await session.setPermissionMode(reqStr(params, "mode"));
      return { type: "ok" };
    },
    [AGENT_UI_METHODS.commands]: async (session) => ({ type: "agent_commands", ...(await session.commands()), modes: session.state().modes, efforts: session.state().efforts }),
    [AGENT_UI_METHODS.unqueue]: async (session, params) => ({ type: "agent_unqueued", ...(await session.unqueue(optStr(params, "uuid"))) }),
    [AGENT_UI_METHODS.files]: async (session, params) => ({ type: "agent_files", files: await session.files(optStr(params, "query") ?? "", optNum(params, "limit") ?? 50) }),
    [AGENT_UI_METHODS.inputHistory]: async (session, params) => ({ type: "agent_input_history", entries: await session.inputHistory(optNum(params, "limit") ?? 100) }),
    [AGENT_UI_METHODS.sessions]: async (session) => ({ type: "agent_sessions", sessions: await session.sessions() }),
    [AGENT_UI_METHODS.image]: (session, params) => {
      const image = session.toolPicture({ message: reqStr(params, "uuid"), toolUseId: reqStr(params, "tool_use_id"), index: optNum(params, "index") ?? 1, at: optNum(params, "at") });
      if (!image) throw new ApiFailure("image_not_found", `image ${String(params.uuid)} not found`);
      return { type: "agent_image", ...image };
    },
    [AGENT_UI_METHODS.resume]: async (session, params) => {
      const id = optStr(params, "session_id");
      if (optBool(params, "fork_session")) {
        await session.resumeSession(await session.forkSession());
        return { type: "ok" };
      }
      const opening = id && id !== session.sessionId ? session.resumeSession(id) : session.start();
      opening.catch((err: Error) => console.error(`agent ${session.paneId}: resume ${id}: ${err.message}`));
      return { type: "ok" };
    },
    [AGENT_UI_METHODS.close]: (session) => {
      session.stop();
      return { type: "ok" };
    },
    [AGENT_UI_METHODS.todos]: (session) => ({ type: "agent_todos", list: session.todoView() }),
    [AGENT_UI_METHODS.todo]: (session, params, context) => {
      const op = parseTodoOp(params.op);
      if (!op) throw new ApiFailure("invalid_request", "unknown todo op");
      return { type: "agent_todos", list: session.changeTodos(op, this.typed(params, context)) };
    },
    [AGENT_UI_METHODS.rateLimits]: (session) => ({ type: "agent_rate_limits", windows: session.limitWindows }),
    [AGENT_UI_METHODS.limitResume]: (session, params) => {
      session.setLimitResume(optBool(params, "on"));
      return { type: "ok" };
    },
    [AGENT_UI_METHODS.rewind]: async (session, params, context) => {
      const mode = optStr(params, "mode") ?? "both";
      if (!REWINDS.includes(mode) || (mode === "code" && !session.features.rewindFiles)) throw new ApiFailure("invalid_request", `unknown rewind mode ${mode}`);
      const text = optStr(params, "text");
      const draft = await session.rewind(reqStr(params, "user_message_uuid"), mode === "code" ? "files" : mode === "both" && session.features.rewindFiles ? "both" : "conversation", text === null ? null : { text, typed: this.typed(params, context) });
      return { type: "ok", ...(draft === null ? {} : { draft }) };
    },
    [AGENT_UI_METHODS.rewindInfo]: (session) => ({ type: "agent_rewind_info", can_restore_code: session.features.rewindFiles, files: [] }),
    [AGENT_UI_METHODS.btw]: async (session, params) => {
      const question = reqStr(params, "question").trim();
      if (!question) throw new ApiFailure("invalid_request", "question is empty");
      return { type: "agent_btw", question, answer: await session.askAside(question, true) };
    },
    [AGENT_UI_METHODS.report]: async (session) => ({ type: "agent_report", ...(await this.written(session)) }),
    [AGENT_UI_METHODS.addDir]: async (session, params) => {
      const path = this.folderOf(session, params);
      return { type: "agent_add_dir", path, remember: false, added_directories: await session.addFolder(path) };
    },
    [AGENT_UI_METHODS.cd]: async (session, params) => {
      const path = this.folderOf(session, params);
      await session.move(path);
      return { type: "agent_moved", cwd: path, moved: true };
    },
    [AGENT_UI_METHODS.remote]: async (session, params) => {
      await session.setRemote(optBool(params, "enabled"));
      return { type: "agent_remote", remote: session.state().remote };
    },
    [AGENT_UI_METHODS.setProfile]: async (session, params) => {
      await session.setProfile(profileNamed(reqStr(params, "profile"), session.agent));
      return { type: "ok" };
    },
    [AGENT_UI_METHODS.control]: async (session, params) => {
      const op = reqStr(params, "op");
      if (op !== "stopTask") throw new ApiFailure("unsupported", tr("agent.not_available_in_pane", { agent: session.name }));
      await session.stopTask(String((params.args as unknown[])[0]));
      return { type: "agent_control", result: null };
    },
    [AGENT_UI_METHODS.settings]: (session) => ({ type: "agent_settings", cwd: session.cwd, files: [], ...this.editable(session), keybindings: { path: "", exists: false }, added_directories: session.addedFolders }),
    [AGENT_UI_METHODS.readFile]: async (session, params) => {
      const path = this.editablePath(session, params);
      return { type: "agent_file", path, exists: existsSync(path), content: existsSync(path) ? await readFile(path, "utf8") : "" };
    },
    [AGENT_UI_METHODS.writeFile]: async (session, params) => {
      const path = this.editablePath(session, params);
      const content = reqStr(params, "content");
      await writeFiles([{ path, content }]);
      return { type: "agent_file", path, exists: true, content };
    },
    [AGENT_UI_METHODS.forkInfo]: (session) => ({ type: "agent_fork_info", info: this.forkInfo(session) }),
    [AGENT_UI_METHODS.fork]: (session, params, context) => this.fork(session, params, context),
  };
}

export function chatName(session: ProviderSession): string {
  return session.title === session.name ? basename(session.cwd) : session.title;
}
