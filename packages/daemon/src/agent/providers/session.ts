import { tr } from "@handler/shared/i18n";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { HUMAN_ORIGIN, recordError, type AgentUiBackground, type AgentUiEnd, type AgentUiFile, type AgentUiImage, type AgentUiInputHistoryEntry, type AgentUiMessage, type AgentUiQueued, type AgentUiRequest, type AgentUiState, type AgentUiStatus, type AgentUiStuck, type AgentUiTodoList, type AgentUiTodoOp, type AgentUiWork, type ReadFormat, type ReadSource, type Talk } from "@handler/shared";
import type { AgentRunState } from "../../state.js";
import type { Agent } from "../agents.js";
import { answerText, gist, questionOf, StuckTracker } from "../runtime/activity.js";
import { readTurn, userTurn, type Turn } from "../runtime/asked.js";
import { filesIn, findFiles, normalizeKey, PASTE_END, PASTE_START, TERMINAL_KEYS, type AgentSessionEvents, type SendPriority } from "../runtime/session.js";
import { pictureOf, type PictureAsk } from "../runtime/later-pictures.js";
import { PartialAnswer } from "../runtime/partial-answer.js";
import { PlanTracker } from "../runtime/plan.js";
import { renderScreen, type PromptView } from "../runtime/render.js";
import { ShellOutput } from "../runtime/shell-output.js";
import { stopper } from "../runtime/shell-stop.js";
import { shellLine } from "../../terminal-config.js";
import { applyTodo, deliveryText, emptyTodos, finishSent, loadTodos, markSent, moveTodos, parseMarkers, propose, publicTodos, reopenSent, saveTodos, todoTarget, type StoredTodo, type StoredTodoList } from "../runtime/todos.js";
import { AcpLink } from "./acp-link.js";
import type { Provider } from "./catalog.js";
import { CodexLink } from "./codex-link.js";
import { emptyInfo, type AgentLink, type AskAnswer, type LinkAsk, type LinkConfig, type LinkFeatures, type LinkHost, type LinkInfo, type LinkUsage, type TurnEnd } from "./link.js";
import { PiLink } from "./pi-link.js";
import { TalkPort } from "../talks.js";
import { recentTalk } from "../runtime/work-line.js";
import { noteBlock, TalkWriter } from "./talk-writer.js";

export interface ProviderLaunch {
  model: string | null;
  effort: string | null;
  mode: string | null;
  resume: string | null;
  prompt: string | null;
  promptTyped: boolean;
}

export interface ProviderSessionConfig {
  provider: Provider;
  program: () => string | null;
  cwd: string;
  env: Record<string, string>;
  launch: ProviderLaunch;
  workspaceId: () => string;
  interrupted: AgentRunState | null;
  link?: (config: LinkConfig, host: LinkHost) => AgentLink;
}

export type ProviderRequest = AgentUiRequest & Required<Pick<AgentUiRequest, "choices">>;
export type ProviderState = AgentUiState & Required<Pick<AgentUiState, "agent" | "modes" | "efforts" | "features">>;

interface Pending {
  request: ProviderRequest;
  resolve: (answer: AskAnswer | null) => void;
  selected: number;
  questionIndex: number;
  answers: Record<string, string>;
}

interface Outgoing {
  uuid: string;
  text: string;
  images: AgentUiImage[];
  typed: boolean;
  sentAt: string;
  priority: SendPriority | null;
}

interface Shell {
  id: string;
  command: string;
  startedAt: string;
  stop: () => void;
}

const FILES_REUSE_MS = 5_000;
const WORK_NOTICE_MS = 100;
const VISIBLE_LINES = 50;
const RECENT_LINES = 80;
const MAX_READ_LINES = 1000;
const TITLE_MAX = 60;
const START_OVER = /^\/(?:clear|new|reset)$/;
const NOT_PROMPT = /^(?:$|<bash-|\[Request interrupted)/;
const NO_ANSWER: AskAnswer = { choice: null, result: {} };

const LINKS = { codex: CodexLink, pi: PiLink, acp: AcpLink };

function linkFor(provider: Provider, config: LinkConfig, host: LinkHost): AgentLink {
  if (provider.link === "claude") throw new Error("claude has its own session");
  return new LINKS[provider.link](config, host);
}

function wordsOf(message: unknown): string {
  const content = (message as { message?: { content?: string | { text?: string }[] } }).message?.content ?? "";
  return typeof content === "string" ? content : content.flatMap((block) => block.text ?? []).join("\n");
}

function prompted(message: unknown): boolean {
  return (message as { type?: string }).type === "user" && !NOT_PROMPT.test(wordsOf(message));
}

export function missingText({ name, install, cli, command, adapter }: Provider): string {
  if (cli === command) return tr("agent.not_installed", { agent: name, url: install });
  return tr("agent.not_installed", { agent: command, url: adapter });
}

export class ProviderSession extends EventEmitter<AgentSessionEvents> {
  readonly messages: AgentUiMessage[] = [];
  status: AgentUiStatus = "starting";
  error: string | null = null;
  draft = "";
  openingDraft: string | null = null;
  stopped = false;
  private info: LinkInfo = emptyInfo();
  private link: AgentLink | null = null;
  private ready = false;
  private toldMisheard = false;
  private running = false;
  private closed = false;
  private stopping = false;
  private used = false;
  private typed = false;
  private ended: AgentUiEnd | null = null;
  private turnStarted = 0;
  private context: LinkUsage = { used: null, window: null, cost: null };
  private queue: Outgoing[] = [];
  private notes: string[] = [];
  private shells: Shell[] = [];
  private shellSeq = 0;
  private seq = 0;
  private starting: Promise<void> | null = null;
  private readyWaiters: (() => void)[] = [];
  private workTimer: NodeJS.Timeout | null = null;
  private lastWork = "";
  private listed: { at: number; files: Promise<AgentUiFile[]> } | null = null;
  private lastTurn: { key: string; turn: Turn } | null = null;
  private todoList: StoredTodoList = emptyTodos();
  private todoSession: string | null = null;
  private readonly pending = new Map<string, Pending>();
  private readonly partial = new PartialAnswer();
  private readonly plan = new PlanTracker();
  private readonly stuckTracker = new StuckTracker();
  private readonly lifetime = new AbortController();
  private readonly writer = new TalkWriter((message) => this.record(message));
  private readonly visits: TalkPort;

  constructor(
    readonly paneId: string,
    private readonly config: ProviderSessionConfig,
  ) {
    super();
    const { model, effort, mode, resume } = config.launch;
    this.info = { ...this.info, sessionId: resume, model, effort, mode };
    this.used = resume !== null;
    this.visits = new TalkPort(this.asTalk());
  }

  private asTalk(): Talk {
    const session = this;
    return {
      paneId: this.paneId,
      agent: this.agent,
      get workspaceId() {
        return session.config.workspaceId();
      },
      get sessionId() {
        return session.sessionId;
      },
      forkedFrom: null,
      can: (skill) => skill === "prompt_note",
      recent: () => recentTalk(this.messages)?.lines ?? [],
      give: async () => "unsupported",
      facts: () => ({ cwd: this.cwd, status: this.status, limit: null, used: { five_hour: 0, weekly: 0 }, asks: 0, background: [], tokens: 0, replaying: false }),
      messages: () => this.messages,
      saidByUser: (message) => userTurn(message),
      say: (text, typed) => this.send(text, [], null, null, typed),
    };
  }

  get agent(): Agent {
    return this.config.provider.agent;
  }

  get name(): string {
    return this.config.provider.name;
  }

  get cwd(): string {
    return this.config.cwd;
  }

  get env(): Record<string, string> {
    return this.config.env;
  }

  get sessionId(): string | null {
    return this.info.sessionId;
  }

  get resumable(): string | null {
    return this.used && (!this.ready || this.info.features.resume) ? this.info.sessionId : null;
  }

  get model(): string | null {
    return this.info.model;
  }

  get effort(): string | null {
    return this.info.effort;
  }

  get mode(): string | null {
    return this.info.mode;
  }

  get features(): LinkFeatures {
    return this.info.features;
  }

  get title(): string {
    if (this.info.title) return this.info.title;
    const first = this.messages.find(({ message }) => prompted(message));
    return (first && gist(wordsOf(first.message), TITLE_MAX)) ?? this.name;
  }

  get abortSignal(): AbortSignal {
    return this.lifetime.signal;
  }

  get processId(): number | null {
    return this.link?.pid ?? null;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get end(): AgentUiEnd | null {
    return this.ended;
  }

  async start(): Promise<void> {
    if (this.starting) return await this.starting;
    this.starting = this.open(this.resumeId());
    try {
      await this.starting;
    } finally {
      this.starting = null;
      this.restore();
    }
    const { prompt, promptTyped } = this.config.launch;
    this.config.launch.prompt = null;
    if (prompt) this.send(prompt, [], null, null, promptTyped);
    else this.pump();
  }

  private resumeId(): string | null {
    return this.used ? this.info.sessionId : null;
  }

  private async open(resume: string | null): Promise<void> {
    const { provider, cwd, env } = this.config;
    this.error = null;
    this.stopped = false;
    this.toldMisheard = false;
    const command = this.config.program();
    if (!command) return this.fail(missingText(provider));
    const { model, effort, mode } = this.info;
    this.writer.forget();
    let link: AgentLink | null = null;
    const host: LinkHost = {
      writer: this.writer,
      ask: (request, signal) => this.ask(request, signal),
      update: (patch) => this.update(patch),
      usage: (usage) => Object.assign(this.context, usage),
      replaying: () => this.wipe(),
      broken: (error) => this.misheard(error),
      exited: (reason) => {
        if (this.link === link) this.gone(reason);
      },
    };
    const config: LinkConfig = { name: provider.name, command, args: provider.args, login: provider.login, cwd, env };
    link = this.config.link ? this.config.link(config, host) : linkFor(provider, config, host);
    this.link = link;
    this.refresh();
    try {
      await link.start({ resume, model, effort, mode });
    } catch (err) {
      if (this.link !== link) return;
      this.link = null;
      link.close();
      return this.fail((err as Error).message);
    }
    if (this.link !== link) return;
    this.ready = true;
    this.release();
    this.refresh();
    this.visits.opened(new Set(this.messages.map(({ message }) => (message as { uuid?: string }).uuid ?? "")));
    this.emit("todos", this.todoView());
  }

  private fail(reason: string): never {
    this.gone(reason);
    throw new Error(reason);
  }

  private gone(reason: string | null): void {
    const link = this.link;
    this.link = null;
    this.ready = false;
    this.running = false;
    this.error = reason;
    link?.close();
    this.writer.close();
    this.dropAsks();
    this.returnQueue();
    this.release();
    this.refresh();
  }

  private release(): void {
    for (const resolve of this.readyWaiters.splice(0)) resolve();
  }

  private restore(): void {
    const run = this.config.interrupted;
    this.config.interrupted = null;
    if (!run) return;
    if (run.turn) this.writer.notice("warning", tr("agent.answer_cut_off_by_restart", { agent: this.name }));
    const texts = run.queued.map((item) => item.text);
    if (texts.length === 0) return;
    this.setDraft([...texts, this.draft].filter(Boolean).join("\n"), "replace");
    this.openingDraft = this.draft;
  }

  private update(patch: Partial<LinkInfo>): void {
    const before = { session: this.info.sessionId, title: this.title };
    this.info = { ...this.info, ...patch };
    if (this.info.sessionId !== before.session) {
      this.carryTodos(before.session);
      if (before.session) this.visits.moved();
    }
    if (this.title !== before.title) this.emit("title", this.title);
    this.publishState();
  }

  private record(message: Record<string, unknown>): void {
    this.seq += 1;
    const entry = { seq: this.seq, message };
    this.partial.apply(message);
    this.stuckTracker.handle(message);
    if (message.type !== "stream_event") {
      const titled = this.messages.length > 0 ? this.title : null;
      this.messages.push(entry);
      this.plan.apply(message);
      this.noteWork();
      const text = this.writer.live ? answerText(message) : null;
      if (message.subtype === "compact_boundary" && this.writer.live) this.visits.summarized(String(message.uuid));
      if (text) this.updateTodos(propose(this.todos(), parseMarkers(text)));
      if (this.title !== titled) this.emit("title", this.title);
    }
    this.emit("message", entry);
  }

  send(text: string, images: AgentUiImage[], priority: SendPriority | null = null, todoUuid: string | null = null, typed = false): void {
    if (text.trim().length === 0 && images.length === 0) return;
    if (images.length > 0 && this.ready && !this.features.images) throw new Error(tr("agent.no_images", { agent: this.name }));
    this.openingDraft = null;
    if (images.length === 0 && text.startsWith("!")) {
      void this.runShell(text.slice(1).trim());
      return;
    }
    if (typed) this.ended = null;
    this.queue.push({ uuid: todoUuid ?? randomUUID(), text, images, typed, sentAt: new Date().toISOString(), priority });
    if (!this.link && !this.starting) {
      this.start().catch((err: Error) => console.error(`agent ${this.paneId}: ${err.message}`));
      return;
    }
    this.publishState();
    if (!this.running) this.pump();
    else if (priority === "now") void this.sendFirst();
    else if (priority !== "later") void this.steer();
  }

  private notesFor(text: string, typed: boolean): void {
    for (const make of typed ? this.visits.beforePrompt() : []) {
      const note = make();
      if (!note) continue;
      const uuid = randomUUID();
      this.writer.user(note.text, [], uuid);
      this.notes.push(note.text);
      note.handed?.(uuid);
    }
    const note = this.visits.promptNote({ text, typed });
    if (note) this.notes.push(note);
  }

  private async sendFirst(): Promise<void> {
    const item = this.queue.pop();
    if (item) this.queue.unshift(item);
    await this.stopTurn();
  }

  private async steer(): Promise<void> {
    const link = this.link;
    const item = this.queue.at(-1);
    if (!link?.steer || !item || this.pending.size > 0) return;
    if (!(await link.steer(this.withNotes(item.text), item.images)) || this.link !== link) return;
    const at = this.queue.indexOf(item);
    if (at < 0) return;
    this.queue.splice(at, 1);
    this.notes = [];
    this.heard(item);
    this.publishState();
  }

  private withNotes(text: string): string {
    return [...this.notes.map(noteBlock), text].join("\n\n");
  }

  private heard({ uuid, text, images, typed, sentAt }: Outgoing): void {
    this.typed ||= typed;
    this.stuckTracker.reset();
    this.updateTodos(finishSent(this.todos(), new Set([uuid, ...this.queue.map((item) => item.uuid)])));
    this.writer.user(text, images, uuid, { timestamp: sentAt, ...(typed ? { origin: HUMAN_ORIGIN } : {}) });
  }

  private pump(): void {
    if (this.running || this.pending.size > 0 || !this.ready || !this.link || this.closed) return;
    const item = this.queue.shift();
    if (item) void this.deliver(item);
    else this.pumpTodos();
  }

  private async deliver(item: Outgoing): Promise<void> {
    const link = this.link!;
    const text = item.text.trim();
    const work = START_OVER.test(text) ? () => this.startOver() : text === "/compact" && this.features.compact && link.compact ? () => link.compact!() : null;
    this.running = true;
    this.stopping = false;
    this.turnStarted = Date.now();
    if (!work) this.notesFor(item.text, item.typed);
    this.heard(item);
    const sent = work ? text : this.withNotes(item.text);
    if (!work) {
      this.notes = [];
      this.used = true;
    }
    this.refresh();
    let end: TurnEnd;
    try {
      end = await (work ?? (() => link.send(sent, item.images)))();
    } catch (err) {
      end = { status: this.stopping ? "interrupted" : "failed", error: this.stopping ? null : (err as Error).message };
    }
    if (this.closed) return;
    this.finish(end, this.link === link);
  }

  private misheard(error: Error): void {
    recordError(`agent:${this.agent}`, error, this.paneId);
    if (this.closed || this.toldMisheard) return;
    this.toldMisheard = true;
    this.writer.notice("warning", tr("agent.message_not_read", { agent: this.name }));
  }

  private wipe(): void {
    if (this.messages.length === 0) return;
    this.writer.forget();
    this.messages.length = 0;
    this.partial.clear();
    this.plan.clear();
    this.record({ type: "conversation_reset", uuid: randomUUID() });
  }

  private async startOver(): Promise<TurnEnd> {
    this.wipe();
    this.visits.cleared();
    this.used = false;
    this.context = { used: null, window: null, cost: null };
    await this.link!.reset();
    return { status: "done", error: null };
  }

  private finish({ status, error }: TurnEnd, alive: boolean): void {
    if (this.context.used !== null) this.writer.used(this.context.used);
    this.writer.end({ status, error, durationMs: Date.now() - this.turnStarted, model: this.model, window: this.context.window, cost: this.context.cost ?? 0 });
    const queued = this.queue.length > 0;
    if (status === "failed" && !queued) this.stopAutoTodos();
    this.running = false;
    this.stopping = false;
    if (!queued) {
      this.ended = { failed: status === "failed", typed: this.typed };
      this.typed = false;
    }
    this.refresh();
    if (alive) this.pump();
  }

  private returnQueue(): void {
    const texts = this.queue.filter((item) => !this.fromTodos(item.uuid)).map((item) => item.text);
    for (const item of this.queue) this.updateTodos(reopenSent(this.todos(), item.uuid));
    this.queue = [];
    if (texts.length > 0) this.setDraft([...texts, this.draft].filter(Boolean).join("\n"), "replace");
  }

  async interrupt(): Promise<void> {
    if (!this.running) for (const shell of this.shells) shell.stop();
    this.stopAutoTodos();
    await this.stopTurn();
  }

  private async stopTurn(): Promise<void> {
    this.dropAsks();
    if (!this.link || !this.running || this.stopping) return;
    this.stopping = true;
    await this.link.interrupt();
  }

  async unqueue(only: string | null = null): Promise<{ texts: string[]; images: AgentUiImage[]; typed: boolean }> {
    const taken = this.queue.filter((item) => only === null || item.uuid === only);
    this.queue = this.queue.filter((item) => !taken.includes(item));
    const own = taken.filter((item) => !this.fromTodos(item.uuid));
    for (const item of taken) this.updateTodos(reopenSent(this.todos(), item.uuid));
    this.publishState();
    return { texts: own.map((item) => item.text), images: own.flatMap((item) => item.images), typed: own.every((item) => item.typed) };
  }

  private live(): AgentLink {
    if (!this.ready || !this.link) throw new Error(this.error ?? tr("agent.starting", { agent: this.name }));
    return this.link;
  }

  async setModel(model: string | null): Promise<void> {
    const link = this.live();
    if (model === null || !link.setModel) return;
    await link.setModel(model);
  }

  async setEffort(effort: string | null): Promise<void> {
    const link = this.live();
    if (effort === null || !link.setEffort) return;
    await link.setEffort(effort);
  }

  async setPermissionMode(mode: string): Promise<void> {
    const link = this.live();
    if (!this.info.modes.some((item) => item.id === mode)) throw new Error(tr("agent.no_such_mode", { agent: this.name, mode }));
    await link.setMode?.(mode);
  }

  async commands(): Promise<{ commands: unknown[]; models: unknown[] }> {
    if (this.starting) await this.starting;
    const own = [{ name: "clear", description: tr("agent.starts_a_new_conversation"), argumentHint: "" }, ...(this.features.compact ? [{ name: "compact", description: tr("agent.compacts_the_conversation"), argumentHint: "" }] : [])];
    const names = new Set(own.map(({ name }) => name));
    return { commands: [...own, ...this.info.commands.filter(({ name }) => !names.has(name))], models: this.info.models };
  }

  async sessions(): Promise<unknown[]> {
    const link = this.live();
    return this.features.sessions && link.sessions ? await link.sessions() : [];
  }

  async resumeSession(sessionId: string): Promise<void> {
    this.leave();
    this.info = { ...this.info, sessionId, title: null };
    this.used = true;
    this.context = { used: null, window: null, cost: null };
    this.emit("todos", this.todoView());
    await this.start();
  }

  async forkSession(): Promise<string> {
    const link = this.live();
    if (!this.features.fork || !link.fork || !this.used) throw new Error(tr("agent.cant_be_duplicated", { agent: this.name }));
    return await link.fork();
  }

  async files(query: string, limit: number): Promise<AgentUiFile[]> {
    if (!this.listed || Date.now() - this.listed.at > FILES_REUSE_MS) this.listed = { at: Date.now(), files: filesIn(this.config.cwd) };
    return await findFiles(this.listed.files, query, limit);
  }

  async inputHistory(limit: number): Promise<AgentUiInputHistoryEntry[]> {
    return this.messages
      .filter(({ message }) => userTurn(message))
      .slice(-limit)
      .map(({ message }) => {
        return { display: wordsOf(message), timestamp: Date.parse((message as { timestamp?: string }).timestamp ?? "") || 0 };
      })
      .reverse();
  }

  said(): { prompts: number; last: { role: "user" | "assistant"; text: string } | null } {
    let prompts = 0;
    let last: { role: "user" | "assistant"; text: string } | null = null;
    for (const { message } of this.messages) {
      const answer = answerText(message);
      if (answer) last = { role: "assistant", text: answer };
      if (!prompted(message)) continue;
      prompts += 1;
      last = { role: "user", text: wordsOf(message) };
    }
    return { prompts, last };
  }

  writing(): { partial: Record<string, unknown>[]; seq: number } {
    return { partial: this.partial.messages(), seq: this.seq };
  }

  toolPicture(ask: PictureAsk): { media_type: string; data: string } | null {
    const message = this.messages.map((entry) => entry.message as { uuid?: string }).find(({ uuid }) => uuid === ask.message);
    return message ? pictureOf(message, ask) : null;
  }

  usage(): { session_id: string | null; model: string | null; total_cost_usd: number; model_usage: Record<string, Record<string, number>> } {
    return { session_id: this.sessionId, model: this.model, total_cost_usd: this.context.cost ?? 0, model_usage: {} };
  }

  private ask(asked: LinkAsk, signal?: AbortSignal): Promise<AskAnswer | null> {
    if (this.stopping || signal?.aborted) return Promise.resolve(null);
    const { kind, toolName, toolUseId, input, title, description, choices, payload } = asked;
    const request: ProviderRequest = {
      id: randomUUID(),
      kind,
      payload,
      tool_name: toolName,
      tool_use_id: toolUseId,
      input,
      title,
      display_name: null,
      description,
      decision_reason: null,
      blocked_path: null,
      suggestions: [],
      default_to_no: false,
      no_always: true,
      agent_id: null,
      choices,
    };
    return new Promise((resolve) => {
      this.pending.set(request.id, { request, resolve, selected: 0, questionIndex: 0, answers: {} });
      signal?.addEventListener("abort", () => this.settle(request.id, null, "abort"), { once: true });
      this.emit("request", request);
      this.refresh();
    });
  }

  private settle(id: string, answer: AskAnswer | null, by: "ui" | "api" | "abort"): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    entry.resolve(answer);
    this.stuckTracker.touch();
    this.emit("resolved", id, by);
    this.refresh();
  }

  private dropAsks(): void {
    for (const id of [...this.pending.keys()]) this.settle(id, null, "abort");
  }

  pendingKind(id: string): AgentUiRequest["kind"] | null {
    return this.pending.get(id)?.request.kind ?? null;
  }

  respond(id: string, result: Record<string, unknown>, by: "ui" | "api"): void {
    const entry = this.pending.get(id);
    if (!entry) throw new Error(`request ${id} not pending`);
    const { choices } = entry.request;
    const chosen = choices.find((choice) => choice.id === result.choice);
    const fallback = result.behavior === "allow" ? choices.find((choice) => choice.kind === "allow") : choices.find((choice) => choice.kind === "deny");
    if (choices.length > 0 && !chosen && !fallback) return this.settle(id, null, by);
    if (choices.length === 0 && result.behavior === "deny") return this.settle(id, null, by);
    this.settle(id, { ...NO_ANSWER, choice: (chosen ?? fallback)?.id ?? null, result }, by);
  }

  requests(): ProviderRequest[] {
    return [...this.pending.values()].map((entry) => entry.request);
  }

  cards(): { kind: AgentUiRequest["kind"]; toolName: string }[] {
    return this.requests().map((request) => ({ kind: request.kind, toolName: request.tool_name }));
  }

  private labels({ request, questionIndex }: Pending): string[] {
    if (request.tool_name === "AskUserQuestion") return ((request.input.questions as { options: { label: string }[] }[])[questionIndex]?.options ?? []).map((option) => option.label);
    return request.choices.length > 0 ? request.choices.map((choice) => choice.name) : ["Cancel"];
  }

  private choose(entry: Pending, index: number): void {
    const { request } = entry;
    const label = this.labels(entry)[index];
    if (label === undefined) return;
    if (request.tool_name === "AskUserQuestion") {
      const questions = request.input.questions as { question: string }[];
      entry.answers[questions[entry.questionIndex]!.question] = label;
      if (entry.questionIndex + 1 < questions.length) {
        entry.questionIndex += 1;
        entry.selected = 0;
        this.emit("request", request);
        return;
      }
      this.settle(request.id, { choice: null, result: { behavior: "allow", updatedInput: { ...request.input, answers: entry.answers } } }, "api");
      return;
    }
    const choice = request.choices[index];
    this.settle(request.id, choice ? { choice: choice.id, result: {} } : null, "api");
  }

  setDraft(text: string, mode: "replace" | "append"): void {
    this.draft = mode === "append" ? this.draft + text : text;
    this.emit("draft", this.draft, "replace");
  }

  typeText(text: string): void {
    for (let i = 0; i < text.length; ) {
      if (text.startsWith(PASTE_START, i)) {
        const from = i + PASTE_START.length;
        const end = text.indexOf(PASTE_END, from);
        this.draft += text.slice(from, end < 0 ? text.length : end);
        i = end < 0 ? text.length : end + PASTE_END.length;
        continue;
      }
      const sequence = TERMINAL_KEYS.find(([bytes]) => text.startsWith(bytes, i));
      if (sequence?.[1]) this.pressKeys([sequence[1]]);
      else if (!sequence && this.pending.size > 0 && /^[1-9]$/.test(text[i]!)) this.pressKeys([text[i]!]);
      else if (!sequence) this.draft += text[i]!;
      i += sequence?.[0].length ?? 1;
    }
    this.emit("draft", this.draft, "replace");
  }

  pressKeys(keys: string[]): void {
    for (const raw of keys) {
      const key = normalizeKey(raw);
      const entry = this.pending.values().next().value;
      if (entry) {
        const count = this.labels(entry).length;
        if (key === "enter") this.choose(entry, entry.selected);
        else if (key === "escape" || key === "ctrl+c") this.settle(entry.request.id, null, "api");
        else if (key === "up") entry.selected = (entry.selected + count - 1) % count;
        else if (key === "down" || key === "tab") entry.selected = (entry.selected + 1) % count;
        else if (/^[1-9]$/.test(key)) this.choose(entry, Number(key) - 1);
        continue;
      }
      if (key === "enter") {
        const text = this.draft;
        this.setDraft("", "replace");
        if (text) this.send(text, []);
      } else if (key === "escape") void this.interrupt();
      else if (key === "ctrl+c") {
        if (this.running) void this.interrupt();
        else this.setDraft("", "replace");
      } else if (key === "backspace") this.setDraft(this.draft.slice(0, -1), "replace");
      else if (key === "space") this.setDraft(" ", "append");
      else if (key.length === 1) this.setDraft(key, "append");
    }
  }

  read(source: ReadSource, lines: number | null, _format: ReadFormat): { text: string; truncated: boolean } {
    const entry = this.pending.values().next().value ?? null;
    if (source === "detection") return { text: `source: ${this.config.provider.link}\nstatus: ${this.status}\ncard: ${entry ? `${entry.request.kind}:${entry.request.tool_name}` : "none"}`, truncated: false };
    const prompt: PromptView | null = entry ? { request: entry.request, choices: this.labels(entry), selected: entry.selected, questionIndex: entry.questionIndex } : null;
    const screen = renderScreen({ messages: this.messages, prompt, status: this.status, draft: this.draft, queued: this.queue.map((item) => item.text), error: this.error });
    const shown = screen.slice(-(source === "visible" ? VISIBLE_LINES : Math.min(lines ?? RECENT_LINES, MAX_READ_LINES)));
    return { text: shown.join("\n"), truncated: shown.length < screen.length };
  }

  private async runShell(command: string): Promise<void> {
    if (!command) return;
    this.writer.user(`<bash-input>${command}</bash-input>`);
    const line = shellLine(command, this.config.env);
    const child = spawn(line.file, line.args, { ...line.options, cwd: this.config.cwd, env: this.config.env, detached: true });
    const shell: Shell = { id: `shell:${(this.shellSeq += 1)}`, command, startedAt: new Date().toISOString(), stop: stopper(child) };
    this.shells.push(shell);
    this.publishState();
    const stdout = new ShellOutput();
    const stderr = new ShellOutput();
    child.stdout.on("data", (data: Buffer) => stdout.add(data));
    child.stderr.on("data", (data: Buffer) => stderr.add(data));
    child.on("error", (err) => stderr.add(err.message));
    await new Promise<void>((resolve) => child.once("close", () => resolve()));
    this.shells = this.shells.filter((item) => item !== shell);
    if (this.closed) return;
    const [out, err] = [stdout.text(), stderr.text()];
    this.writer.user(`<bash-stdout>${out}</bash-stdout><bash-stderr>${err}</bash-stderr>`);
    this.notes.push(`The user ran this command in the working directory:\n$ ${command}\n${[out, err].filter(Boolean).join("\n")}`);
    this.publishState();
  }

  private computeStatus(): AgentUiStatus {
    if (!this.link) return "exited";
    if (this.pending.size > 0) return "blocked";
    if (this.running) return "working";
    return this.ready ? "idle" : "starting";
  }

  private refresh(): void {
    this.status = this.computeStatus();
    this.publishState();
  }

  private publishState(): void {
    if (this.closed) return;
    this.emit("state", this.state());
    this.noteWork();
  }

  state(): ProviderState {
    const { model, effort, mode, turnMode, modes, efforts, features } = this.info;
    return {
      agent: this.agent,
      modes,
      efforts,
      features,
      status: this.status,
      session_id: this.sessionId,
      cwd: this.config.cwd,
      next_cwd: null,
      profile: null,
      model,
      effort,
      permission_mode: mode ?? "default",
      turn_mode: turnMode && turnMode !== mode ? turnMode : null,
      approval: !this.ready || modes.length > 0 ? null : this.config.provider.link === "pi" ? "never" : "own",
      queued: this.queue.map((item): AgentUiQueued => ({ uuid: item.uuid, text: item.text, images: item.images.length })),
      error: this.error,
      transcript_path: null,
      trust_required: false,
      helpers: [],
      background: this.background(),
      remote: { status: "off", url: null, name: null, reason: null },
      limit: null,
    };
  }

  background(): AgentUiBackground[] {
    return this.shells.map(({ command }) => ({ name: command, kind: "shell" }));
  }

  work(): AgentUiWork {
    return { plan: this.plan.list(), tasks: [], todos: this.todoView().items.filter((item) => item.status !== "done").length };
  }

  private noteWork(): void {
    if (this.workTimer || this.closed) return;
    this.workTimer = setTimeout(() => {
      this.workTimer = null;
      const work = this.work();
      const text = JSON.stringify(work);
      if (this.closed || text === this.lastWork) return;
      this.lastWork = text;
      this.emit("work", work);
    }, WORK_NOTICE_MS);
    this.workTimer.unref();
  }

  runState(): AgentRunState | null {
    if (!this.running && this.queue.length === 0 && !this.stopped) return null;
    return { stopped: this.stopped, turn: this.running, tasks: [], queued: this.queue.map(({ uuid, text, images, typed, sentAt }) => ({ uuid, text, images, typed, sent_at: sentAt })) };
  }

  gist(): string | null {
    const request = this.requests()[0];
    const question = request ? gist(questionOf(request)) : null;
    if (question) return question;
    for (const { message } of this.messages.toReversed()) {
      const line = gist(answerText(message));
      if (line) return line;
      if (this.running && userTurn(message)) return null;
    }
    return null;
  }

  turn(): Turn {
    const running = this.status === "working" || this.status === "blocked";
    const queued = this.queue.filter((item) => item.typed);
    const key = [this.messages.at(-1)?.seq ?? 0, running, ...queued.map((item) => item.uuid)].join(" ");
    if (this.lastTurn?.key !== key) this.lastTurn = { key, turn: readTurn(this.messages, running, queued.map((item) => item.text)) };
    return this.lastTurn.turn;
  }

  step(): string | null {
    const plan = this.plan.list();
    const now = plan.find((item) => item.status === "in_progress");
    return now ? `${now.text} (${plan.filter((item) => item.status === "completed").length}/${plan.length})` : null;
  }

  stuck(): AgentUiStuck | null {
    return this.status === "working" ? this.stuckTracker.current() : null;
  }

  touch(): void {
    this.stuckTracker.touch();
  }

  async waitReady(timeoutMs: number): Promise<boolean> {
    if (this.ready || !this.link) return this.ready;
    await Promise.race([new Promise<void>((resolve) => this.readyWaiters.push(resolve)), sleep(timeoutMs, undefined, { ref: false })]);
    return this.ready;
  }

  private todos(): StoredTodoList {
    if (this.sessionId !== this.todoSession) {
      this.todoSession = this.sessionId;
      this.todoList = this.sessionId ? loadTodos(this.sessionId) : emptyTodos();
    }
    return this.todoList;
  }

  private updateTodos(list: StoredTodoList): void {
    if (list === this.todos()) return;
    this.todoList = list;
    if (this.sessionId) saveTodos(this.sessionId, list);
    this.emit("todos", publicTodos(list));
    this.noteWork();
  }

  private carryTodos(before: string | null): void {
    if (!before || !this.sessionId) return;
    this.todoList = moveTodos(before, this.sessionId);
    this.todoSession = this.sessionId;
    this.emit("todos", publicTodos(this.todoList));
  }

  private fromTodos(uuid: string): boolean {
    return this.todos().items.some((item) => item.message_uuid === uuid);
  }

  private stopAutoTodos(): void {
    if (this.todos().auto) this.updateTodos({ ...this.todos(), auto: false });
  }

  todoView(): AgentUiTodoList {
    return publicTodos(this.todos());
  }

  changeTodos(op: AgentUiTodoOp, typed = false): AgentUiTodoList {
    const list = this.todos();
    const target = todoTarget(op);
    if (target && !list.items.some((item) => item.id === target)) throw new Error(tr("agent.theres_no_to_do", { target }));
    if ("send_next" in op) {
      const next = list.items.find((item) => item.status === "todo");
      if (!next) throw new Error(tr("agent.there_are_no_to_dos_to"));
      this.sendTodo(next, this.running ? "later" : null);
    } else if ("send_now" in op) {
      const item = list.items.find((entry) => entry.id === op.send_now)!;
      if (item.status !== "todo") throw new Error(tr("agent.this_to_do_wasnt_accepted_or"));
      this.sendTodo(item, "now");
    } else {
      this.updateTodos(applyTodo(list, op, undefined, typed));
      this.pump();
    }
    return this.todoView();
  }

  private sendTodo(item: StoredTodo, priority: SendPriority | null): void {
    const uuid = randomUUID();
    this.updateTodos(markSent(this.todos(), item.id, uuid));
    this.send(deliveryText(item.text), [], priority, uuid, item.typed === true);
  }

  private pumpTodos(): void {
    if (!this.todos().auto) return;
    const next = this.todos().items.find((item) => item.status === "todo");
    if (next) this.sendTodo(next, null);
  }

  private leave(): void {
    const link = this.link;
    this.link = null;
    this.ready = false;
    this.running = false;
    this.dropAsks();
    this.queue = [];
    link?.close();
  }

  park(): void {
    this.stopped ||= this.config.interrupted?.stopped === true;
    this.refresh();
  }

  stop(): void {
    this.stopped = true;
    this.leave();
    this.refresh();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.leave();
    this.writer.forget();
    this.visits.close();
    this.lifetime.abort();
    for (const shell of this.shells) shell.stop();
  }
}
