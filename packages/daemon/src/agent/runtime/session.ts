import { tr } from "@handler/shared/i18n";
import { ALL_FEATURES, CLAUDE_EFFORTS, claudeModes, hasTool, HUMAN_ORIGIN, keepsWatch, type Talk, type TalkFacts, type TalkGiven, type TalkNote, type TalkNoteMaker } from "@handler/shared";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readSync } from "node:fs";
import { execFile, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFile, mkdir, open, readFile, readdir, stat, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
  CanUseTool,
  OnElicitation,
  OnUserDialog,
  EffortLevel,
  HookCallback,
  HookInput,
  HookJSONOutput,
  Options,
  PermissionMode,
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { AgentUiBackground, AgentUiEnd, AgentUiFile, AgentUiImage, AgentUiInputHistoryEntry, AgentUiLimit, AgentUiMessage, AgentUiQueued, AgentUiRequest, AgentUiState, AgentUiStatus, AgentUiStuck, AgentUiTask, AgentUiTodoList, AgentUiTodoOp, AgentUiWork, ReadFormat, ReadSource } from "@handler/shared";
import type { AgentRunState } from "../../state.js";
import { ClaudeSdkMissing, claudeSdkReady, forkSession, getSessionInfo, getSessionMessages, listSessions, query } from "../claude-sdk.js";
import { TalkPort } from "../talks.js";
import type { ClaudeProfileChoice } from "@handler/shared/plugin-daemon";
import { profileEnv, profilesFor, profileUsable } from "./profiles.js";
import { ABORTED, answerText, gist, HelperTracker, questionOf, startsWork, StuckTracker, taskCallOf } from "./activity.js";
import { haltedByUser, readTurn, typedTurn, userTurn, waitsForUser, type Turn } from "./asked.js";
import { profileMark, IMAGE_MESSAGE_TYPE, isRestartMark, keepMark, loadAttachments, readImage, saveAttachment, saveInterruption, type ImageAttachment, type SessionExtra } from "./attachments.js";
import type { ClaudeLaunch } from "./claude-args.js";
import { earlierHead, earlierPage, earlierPicture, loadEarlier, type EarlierAsk, type EarlierHead, type EarlierPage } from "./earlier.js";
import { keptUuids, readTranscript, scanTranscript, transcriptChain, type ForkSource } from "./fork.js";
import { headMemory } from "./head-memory.js";
import { hookAnswers, replayedMessages, type AttachedProcess, type HeldProcess, type ProcessHolder } from "./held-process.js";
import { claudeMissing } from "./executable.js";
import { continueText, interruptionText, movedText, stoppedTasks, type InterruptionCause } from "./interruption.js";
import { pictureOf, type PictureAsk } from "./later-pictures.js";
import { limitContinueText, LIMIT_ERROR, LIMIT_GRACE_MS, continuesItself, limitDue, limitHit, type ProfileMove } from "./limit.js";
import { withoutCopies } from "./image-copy.js";
import { PartialAnswer } from "./partial-answer.js";
import { PlanTracker } from "./plan.js";
import { folderRefusesRemote, RemoteControl, type RemoteQuery } from "./remote.js";
import { REJECT_MESSAGE, renderScreen, type PromptView } from "./render.js";
import { ShellOutput } from "./shell-output.js";
import { stopper } from "./shell-stop.js";
import { shellLine } from "../../terminal-config.js";
import { entryIn, TalkFile } from "./talk-file.js";
import { handover, loadRules, noRules, openedWith, saveRules, summarized, typedPrompt, type HandedRules, type TeamRules } from "./team-rules.js";
import { chooseTitle, DEFAULT_TITLE, TranscriptTitleReader, type TranscriptTitles } from "./title.js";
import { applyTodo, deliveryText, emptyTodos, finishSent, loadTodos, markSent, moveTodos, parseMarkers, propose, publicTodos, rebindSent, reopenSent, saveTodos, todoTarget, type StoredTodo, type StoredTodoList } from "./todos.js";
import { recentTalk } from "./work-line.js";
import { usageReadings } from "../../usage-readings.js";

export type SessionStartSource = "startup" | "resume" | "fork";

export interface AgentSessionConfig {
  cwd: string;
  env: Record<string, string>;
  launch: ClaudeLaunch;
  chooseProfile: (() => ClaudeProfileChoice | null) | null;
  teamRules: () => TeamRules;
  claudeExecutable: () => string | null;
  forkOrigin: (sessionId: string, cwd: string) => { from: string | null; at: string | null } | null;
  interrupted: AgentRunState | null;
  limit: AgentUiLimit | null;
  continueInterrupted: boolean;
  continuesAfterLimit: () => boolean;
  noticesLimit: () => boolean;
  pluginsReady: () => Promise<void>;
  keepAlive: boolean;
  holder: ProcessHolder | null;
  held: boolean;
  pace: () => Promise<void>;
  remoteName: () => string;
  remoteByDefault: (cwd: string) => boolean;
  workspaceId: () => string;
}

export interface AgentSessionEvents {
  message: [AgentUiMessage];
  request: [AgentUiRequest];
  resolved: [string, "ui" | "api" | "abort"];
  state: [AgentUiState];
  draft: [string, "replace" | "append"];
  work: [AgentUiWork];
  title: [string];
  todos: [AgentUiTodoList];
  exit: [];
}

interface Pending {
  request: AgentUiRequest;
  resolve: (result: never) => void;
  selected: number;
  questionIndex: number;
  answers: Record<string, string>;
}

interface Queued {
  message: SDKUserMessage & { uuid: string };
  text: string;
  images: AgentUiImage[];
}

type OutgoingMessage = SDKUserMessage & { uuid: string };

interface CutSession {
  run: AgentRunState | null;
  cause: InterruptionCause;
  gone: Promise<void>;
  unread: OutgoingMessage[];
}

export type SendPriority = NonNullable<SDKUserMessage["priority"]>;

const REVIVE_DELAY_MS = 2000;
const REVIVE_WINDOW_MS = 6 * 3600_000;
const REVIVE_LIMIT = 3;
const START_NOTICE_MS = 120_000;
const END_WAIT_MS = 5_000;
const BACKGROUND_SETTLE_MS = 2_000;
const HOOK_WAIT_SECONDS = 86_400;
const TOOL_HOOK_SECONDS = 3;
const NOTED_TOOLS = "Read|Edit|Write|Bash|Grep";
const TOPIC_LETTERS = 3_000;
const TOPIC_LOOKBACK = 300;
const TOPIC_ANSWERS = 3;
export const PASTE_START = "\u001b[200~";
export const PASTE_END = "\u001b[201~";
export const TERMINAL_KEYS: [string, string | null][] = [
  ["\u001b[A", "up"],
  ["\u001bOA", "up"],
  ["\u001b[B", "down"],
  ["\u001bOB", "down"],
  ["\u001b[C", null],
  ["\u001bOC", null],
  ["\u001b[D", null],
  ["\u001bOD", null],
  ["\u001b[Z", "shift+tab"],
  ["\u001b", "escape"],
  ["\r\n", "enter"],
  ["\r", "enter"],
  ["\u0003", "ctrl+c"],
  ["\u007f", "backspace"],
  ["\b", "backspace"],
  ["\t", "tab"],
];
const INPUT_HISTORY_PATH = join(homedir(), ".claude", "history.jsonl");
const VISIBLE_LINES = 50;
const RECENT_LINES = 80;
const MAX_READ_LINES = 1000;
const STARTS_OVER = /^\/(?:clear|compact|reset|new)\b/;
const MODE_CYCLE: PermissionMode[] = ["default", "acceptEdits", "plan", "auto"];
const PLAN_CHOICES = ["Yes, auto-accept edits", "Yes, manually approve edits", "No, keep planning"];

class InputQueue implements AsyncIterable<SDKUserMessage> {
  private readonly items: SDKUserMessage[] = [];
  private waiter: ((result: IteratorResult<SDKUserMessage>) => void) | null = null;
  private closed = false;

  push(message: SDKUserMessage): void {
    if (this.closed) return;
    const waiter = this.waiter;
    if (waiter) {
      this.waiter = null;
      waiter({ value: message, done: false });
    } else {
      this.items.push(message);
    }
  }

  close(): void {
    this.closed = true;
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item) return Promise.resolve({ value: item, done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => {
          this.waiter = resolve;
        });
      },
    };
  }
}

export function transcriptPath(cwd: string, sessionId: string): string {
  return join(homedir(), ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), `${sessionId}.jsonl`);
}

const BLOCKED_CONNECTORS = "Warning: claude.ai MCP servers blocked by enterprise policy";
const SCAN_CHUNK = 1 << 16;
const talked = new Set<string>();

export function holdsConversation(path: string): boolean {
  let file: number;
  try {
    file = openSync(path, "r");
  } catch {
    talked.delete(path);
    return false;
  }
  try {
    if (talked.has(path)) return true;
    const chunk = Buffer.alloc(SCAN_CHUNK);
    let tail = "";
    for (let size = readSync(file, chunk); size > 0; size = readSync(file, chunk)) {
      const text = tail + chunk.toString("latin1", 0, size);
      if (/"type":"(user|assistant)"/.test(text)) {
        talked.add(path);
        return true;
      }
      tail = text.slice(-20);
    }
    return false;
  } catch {
    return true;
  } finally {
    closeSync(file);
  }
}

const RESTORABLE_PERMISSION_MODES = new Set<string>(["default", "acceptEdits", "plan", "dontAsk", "auto"]);
const PERMISSION_SCAN_CHUNK = 1 << 20;

async function lastPermissionMode(path: string): Promise<PermissionMode | null> {
  let file: FileHandle;
  try {
    file = await open(path, "r");
  } catch {
    return null;
  }
  try {
    const marker = Buffer.from('"permissionMode":"');
    let end = (await file.stat()).size;
    let carry = Buffer.alloc(0);
    while (end > 0) {
      const start = Math.max(0, end - PERMISSION_SCAN_CHUNK);
      const chunk = Buffer.alloc(end - start);
      await file.read(chunk, 0, chunk.length, start);
      const buffer = Buffer.concat([chunk, carry]);
      let lineEnd = buffer.length;
      for (;;) {
        const at = lineEnd > 0 ? buffer.lastIndexOf(10, lineEnd - 1) : -1;
        if (at < 0 && start > 0) break;
        const line = buffer.subarray(at + 1, lineEnd);
        if (line.includes(marker)) {
          try {
            const entry = JSON.parse(line.toString("utf8")) as { type?: string; permissionMode?: string };
            if ((entry.type === "permission-mode" || entry.type === "user") && typeof entry.permissionMode === "string" && RESTORABLE_PERMISSION_MODES.has(entry.permissionMode)) return entry.permissionMode as PermissionMode;
          } catch {
            void 0;
          }
        }
        if (at < 0) break;
        lineEnd = at;
      }
      carry = start > 0 ? Buffer.from(buffer.subarray(0, lineEnd)) : Buffer.alloc(0);
      end = start;
    }
    return null;
  } finally {
    await file.close();
  }
}

function textContent(text: string, images: AgentUiImage[]): SDKUserMessage["message"]["content"] {
  if (images.length === 0) return text;
  return [
    ...images.map((image) => ({ type: "image" as const, source: { type: "base64" as const, media_type: image.media_type as "image/png", data: image.data } })),
    ...(text.length > 0 ? [{ type: "text" as const, text }] : []),
  ];
}

interface Shell {
  id: string;
  command: string;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  output: string;
  bytes: number;
  stop: () => void;
}

type TaskOutputQuery = Query & { getTaskOutput(taskId: string): Promise<{ output: string; total_bytes: number; truncated: boolean }> };

const WORK_NOTICE_MS = 300;
const RECENT_SHELLS = 5;
const SHELL_TAIL_CHARS = 8192;
const DOWNLOADS_SHOWN = 5;
const DOWNLOAD_DAYS_MS = 7 * 24 * 3600_000;

function shellTask({ id, command, startedAt, endedAt, exitCode }: Shell): AgentUiTask {
  return {
    id,
    name: command,
    kind: "shell",
    helper: null,
    status: endedAt === null ? "working" : exitCode === 0 ? "done" : exitCode === null ? "stopped" : "error",
    background: true,
    command,
    prompt: null,
    started_at: startedAt,
    ended_at: endedAt,
    exit_code: exitCode,
    tool: null,
    target: null,
    tool_uses: null,
    text: null,
    note: null,
    has_output: true,
    can_stop: endedAt === null,
  };
}

const FILES_REUSE_MS = 5_000;

export class AgentPaneSession extends EventEmitter<AgentSessionEvents> {
  readonly messages: AgentUiMessage[] = [];
  sessionId: string | null = null;
  model: string | null;
  effort: string | null;
  permissionMode: string;
  status: AgentUiStatus = "starting";
  error: string | null = null;
  draft = "";
  startSource: SessionStartSource = "startup";
  trustRequired = false;
  sdkState: string | null = null;
  private usageBase: { cost: number; models: Record<string, Record<string, number>> } = { cost: 0, models: {} };
  private lastResult: { cost: number; models: Record<string, Record<string, number>> } | null = null;
  sdkStateAt: number | null = null;
  private queued: Queued[] = [];
  private listed: { cwd: string; at: number; files: Promise<AgentUiFile[]> } | null = null;
  private readonly pending = new Map<string, Pending>();
  private seq = 0;
  private input: InputQueue | null = null;
  private q: Query | null = null;
  private running = false;
  private initialized = false;
  private renewed: Query | null = null;
  private closed = false;
  private readyWaiters: (() => void)[] = [];
  private backgroundTasks: string[] = [];
  private stopping = false;
  private takenAfterStop = false;
  private moveForced = false;
  private interrupted: AgentRunState | null;
  private limit: AgentUiLimit | null;
  private hit: ReturnType<typeof limitHit> = null;
  private typed = false;
  private failed = false;
  private ended: AgentUiEnd | null = null;
  stopped = false;
  private process: HeldProcess | null = null;
  private attached: AttachedProcess | null = null;
  private replaying = false;
  private readonly helpers = new HelperTracker((toolUseId, description) => taskCallOf(this.messages, toolUseId, description));
  private readonly plan = new PlanTracker();
  private shells: Shell[] = [];
  private shellSeq = 0;
  private workTimer: NodeJS.Timeout | null = null;
  private lastWork = "";
  private lastTurn: { key: string; turn: Turn } | null = null;
  private readonly partial = new PartialAnswer();
  private loadedFrom: { path: string; uuids: string[] } | null = null;
  private hadBackground = false;
  private settlingUntil = 0;
  private readonly stuckTracker = new StuckTracker();
  private readonly lifetime = new AbortController();
  private revivals: number[] = [];
  private adopted = false;
  private unread: OutgoingMessage[] = [];
  private holderLoss: Promise<void> | null = null;
  private cut: CutSession | null = null;
  private todoList: StoredTodoList = emptyTodos();
  private todoSession: string | null = null;
  private rules: HandedRules = noRules();
  private handing: string | null = null;
  private readonly remote: RemoteControl;
  private readonly visits: TalkPort;
  private readonly notes = new Set<string>();
  private addingNote = false;
  private owedNotes: TalkNoteMaker[] = [];

  constructor(
    readonly paneId: string,
    private config: AgentSessionConfig,
  ) {
    super();
    this.model = config.launch.model;
    this.effort = config.launch.effort;
    this.interrupted = config.interrupted;
    this.limit = config.limit;
    this.remote = new RemoteControl(paneId, config.launch.remoteSession, () => this.publishState());
    this.permissionMode = config.launch.permissionMode ?? "default";
    this.transcriptCwd = config.launch.transcriptCwd ?? config.cwd;
    this.assignIdentity();
    this.visits = new TalkPort(this.asTalk());
  }

  onTrust: ((accept: boolean) => void) | null = null;

  get cwd(): string {
    return this.config.cwd;
  }

  get remoteSession(): string | null {
    return this.remote.session;
  }

  get launch(): ClaudeLaunch {
    return this.config.launch;
  }

  get paneEnv(): Record<string, string> {
    return this.config.env;
  }

  get env(): Record<string, string> {
    return profileEnv(this.config.env, this.config.launch.profile);
  }

  get claudeExecutable(): string | null {
    return this.config.claudeExecutable();
  }

  get skills(): string[] {
    for (let i = this.messages.length - 1; i >= 0; i -= 1) {
      const message = this.messages[i]!.message as { type?: string; subtype?: string; skills?: unknown };
      if (message.type === "system" && message.subtype === "init") return Array.isArray(message.skills) ? message.skills.map(String) : [];
    }
    return [];
  }

  get addedDirectories(): string[] {
    return [...this.config.launch.additionalDirectories];
  }

  async addDirectory(path: string): Promise<string[]> {
    const dirs = this.config.launch.additionalDirectories.includes(path) ? this.config.launch.additionalDirectories : [...this.config.launch.additionalDirectories, path];
    this.config = { ...this.config, launch: { ...this.config.launch, additionalDirectories: dirs } };
    if (this.q) await this.q.applyFlagSettings({ permissions: { additionalDirectories: dirs } });
    return [...dirs];
  }

  async applyEnv(values: Record<string, string>): Promise<void> {
    this.config = { ...this.config, env: { ...this.config.env, ...values } };
    if (this.q) await this.q.applyFlagSettings({ env: values });
  }

  async moveTo(cwd: string, force: boolean): Promise<boolean> {
    if (this.starting) await this.starting;
    this.moveForced = force;
    this.config = { ...this.config, launch: { ...this.config.launch, nextCwd: cwd === this.config.cwd ? null : cwd } };
    this.move();
    if (this.config.launch.nextCwd) this.publishState();
    return this.config.launch.nextCwd === null;
  }

  private move(): void {
    const cwd = this.config.launch.nextCwd;
    if (!cwd || this.closed || this.starting || (this.q && !this.initialized)) return;
    if (this.running || this.pending.size > 0 || this.queued.length > 0) return;
    if (!this.moveForced && this.helpers.work().length > 0) return;
    if (this.config.launch.remote && folderRefusesRemote(cwd)) {
      this.keepRemote(false);
      void this.leaveRemote().then(() => this.move());
      return;
    }
    const { q, sessionId, backgroundTasks } = this;
    const written = this.hasTranscript();
    if (q) this.closeQuery("cwd changed");
    if (!written) this.transcriptCwd = cwd;
    this.config = { ...this.config, cwd, env: { ...this.config.env, PWD: cwd }, launch: { ...this.config.launch, transcriptCwd: this.transcriptCwd, nextCwd: null } };
    if (!q || !sessionId) {
      this.publishState();
      return;
    }
    this.config = { ...this.config, launch: { ...this.config.launch, resume: sessionId, resumeAt: this.rewindAt, forkSession: false, continueLast: false, sessionId: null, prompt: null } };
    this.startSource = "resume";
    this.resolveEmptyFork();
    this.openQuery();
    if (backgroundTasks.length > 0) this.deliver(this.userMessage(movedText(cwd, backgroundTasks), [], null), true);
  }

  async setProfile(profile: string | null): Promise<void> {
    if (this.starting) await this.starting;
    const same = profile === this.config.launch.profile;
    this.config = { ...this.config, launch: { ...this.config.launch, profile, profileFixed: true } };
    if (same) {
      this.publishState();
      return;
    }
    this.limit = null;
    if (this.waitsForProfile) {
      await this.start();
      return;
    }
    if (!this.q) {
      this.publishState();
      return;
    }
    this.closeQuery("profile changed");
    this.ensureOpen();
  }

  noteProfile(text: string): void {
    if (!this.sessionId) return;
    const mark = profileMark(this.sessionId, text, this.lastMessageUuid());
    this.record(mark);
    keepMark(mark).catch((err: Error) => console.error(`agent ${this.paneId}: profile mark: ${err.message}`));
  }

  private closeQuery(reason: string): void {
    const old = this.q;
    this.q = null;
    this.remote.reset(false);
    this.input?.close();
    old?.close();
    for (const [id, entry] of this.pending) {
      this.settle(entry, cancelResult(entry, reason));
      this.emit("resolved", id, "abort");
    }
    this.pending.clear();
    this.running = false;
    this.ownTurn = false;
    this.dropQueued();
    this.helpers.stopAll();
  }

  transcriptCwd: string;
  forkedFrom: string | null = null;
  forkedAt: string | null = null;
  private pendingRewind: { from: string; at: string } | null = null;
  rewindAt: string | null = null;
  private ownTurn = false;
  private starting: Promise<void> | null = null;
  private trustAccepted = false;
  private childPid: number | null = null;
  title: string = DEFAULT_TITLE;
  private readonly titleReader = new TranscriptTitleReader();
  private titles: TranscriptTitles | null = null;
  private originTranscript: string | null = null;
  openingDraft: string | null = null;
  private refreshingTitle = false;

  async refreshTitle(): Promise<void> {
    if (this.refreshingTitle || !this.sessionId) return;
    this.refreshingTitle = true;
    try {
      const sessionId = this.sessionId;
      const own = await this.titleReader.read(transcriptPath(this.transcriptCwd, sessionId));
      const titles = own ?? (this.originTranscript ? await this.titleReader.read(this.originTranscript) : null);
      if (this.closed || this.sessionId !== sessionId) return;
      if (titles?.custom === this.titles?.custom && titles?.ai === this.titles?.ai) return;
      this.titles = titles;
      const title = chooseTitle(titles, this.booleanSetting("terminalTitleFromRename", true));
      if (title === this.title) return;
      this.title = title;
      this.emit("title", title);
    } finally {
      this.refreshingTitle = false;
    }
  }

  private resolveEmptyFork(): void {
    const launch = this.config.launch;
    if (!launch.resume) return;
    const origin = this.config.forkOrigin(launch.resume, this.transcriptCwd);
    if (!origin) return;
    if (origin.from === null) {
      this.config = { ...this.config, launch: { ...launch, resume: null, resumeAt: null, forkSession: false, sessionId: launch.forkSession ? launch.sessionId : launch.resume } };
      return;
    }
    if (origin.from === launch.resume) {
      this.config = { ...this.config, launch: { ...launch, resumeAt: launch.resumeAt ?? origin.at } };
      return;
    }
    const sessionId = launch.forkSession ? launch.sessionId : launch.resume;
    this.config = { ...this.config, launch: { ...launch, resume: origin.from, resumeAt: launch.resumeAt ?? origin.at, forkSession: true, sessionId } };
  }

  hasTranscript(): boolean {
    return !!this.sessionId && holdsConversation(transcriptPath(this.transcriptCwd, this.sessionId));
  }

  private assignIdentity(): void {
    this.originTranscript = null;
    this.resolveEmptyFork();
    const launch = this.config.launch;
    this.forkedFrom = launch.resume && launch.forkSession ? launch.resume : null;
    this.forkedAt = launch.forkSession ? launch.resumeAt : null;
    if (launch.resume && !launch.forkSession) {
      this.sessionId = launch.resume;
      this.startSource = "resume";
      this.rewindAt = launch.resumeAt;
    } else {
      this.sessionId = launch.continueLast ? null : (launch.sessionId ?? randomUUID());
      this.startSource = launch.forkSession ? "fork" : launch.continueLast ? "resume" : "startup";
    }
    if (launch.forkSession && this.sessionId && !launch.sessionId) this.config = { ...this.config, launch: { ...launch, sessionId: this.sessionId } };
  }

  private async locateTranscript(sessionId: string): Promise<string | null> {
    if (existsSync(transcriptPath(this.transcriptCwd, sessionId))) return this.transcriptCwd;
    try {
      const info = await getSessionInfo(sessionId);
      if (info?.cwd && existsSync(transcriptPath(info.cwd, sessionId))) return info.cwd;
    } catch (err) {
      console.error(`agent ${this.paneId}: locate ${sessionId}: ${(err as Error).message}`);
    }
    return null;
  }

  private waitsForSdk = false;
  private waitsForProfile = false;

  async start(): Promise<void> {
    const starting = this.doStart();
    this.starting = starting;
    try {
      await starting;
    } finally {
      if (this.starting === starting) this.starting = null;
    }
  }

  private async ready(): Promise<void> {
    if (this.starting) await this.starting;
    if (this.waitsForSdk) throw new ClaudeSdkMissing();
    if (this.cut) await this.reopenCut(true);
    if (this.profileArrived) await this.start();
    this.ensureOpen();
  }

  get profileArrived(): boolean {
    return !this.closed && !this.starting && this.waitsForProfile && profileUsable(this.config.launch.profile);
  }

  private waitForProfile(): void {
    this.waitsForProfile = true;
    this.markExited(tr("agent.profile_not_found", { name: this.config.launch.profile! }));
  }

  get needsSdk(): boolean {
    return !this.closed && this.waitsForSdk;
  }

  private async doStart(): Promise<void> {
    this.waitsForSdk = !claudeSdkReady();
    if (this.waitsForSdk) {
      this.markExited(new ClaudeSdkMissing().message);
      return;
    }
    this.waitsForProfile = false;
    if (this.config.launch.profile || this.config.chooseProfile) {
      await this.config.pluginsReady();
      if (this.closed) return;
      const chosen = this.config.chooseProfile?.();
      this.config = { ...this.config, chooseProfile: null, launch: chosen ? { ...this.config.launch, profile: chosen.profile, profileFixed: chosen.fixed } : this.config.launch };
      if (chosen?.note) this.noteProfile(chosen.note);
    }
    const launch = this.config.launch;
    if (launch.resume && this.messages.length === 0) {
      const dir = await this.locateTranscript(launch.resume);
      if (dir && !launch.forkSession) this.transcriptCwd = dir;
      if (dir && launch.forkSession) this.originTranscript = transcriptPath(dir, launch.resume);
      if (dir) await this.loadHistory(launch.resume, dir);
      if (dir && !launch.permissionMode) await this.restorePermissionMode(launch.resume, dir);
    }
    if (this.trustAccepted) {
      this.trustRequired = false;
      this.trustAccepted = false;
    }
    if (this.config.held) {
      this.config = { ...this.config, held: false };
      const attached = await this.config.holder!.attach(this.paneId, this.logStderr);
      if (this.closed) {
        attached?.process.detach();
        return;
      }
      if (attached) {
        this.adopt(attached);
        return;
      }
    }
    if (!profileUsable(launch.profile)) {
      this.waitForProfile();
      return;
    }
    const interrupted = this.interrupted;
    try {
      await this.config.holder?.ready();
    } catch (err) {
      if (this.closed) return;
      this.cut = { run: interrupted, cause: "daemon", gone: Promise.resolve(), unread: [] };
      if (launch.prompt) this.setDraft(launch.prompt, "replace");
      this.markExited((err as Error).message);
      return;
    }
    if (this.closed) return;
    if (interrupted) await this.markInterruption(interrupted, this.config.continueInterrupted, "daemon");
    this.openQuery();
    if (interrupted && this.config.continueInterrupted) this.continueRun(interrupted, "daemon");
    else if (interrupted) for (const { uuid } of interrupted.queued) this.updateTodos(reopenSent(this.todos(), uuid));
    if (launch.prompt) this.send(launch.prompt, [], null, null, launch.promptTyped === true);
  }

  private adopt(attached: AttachedProcess): void {
    const answers = hookAnswers(attached.replay);
    if (answers) attached.process.stdin.write(answers);
    this.rules = loadRules(this.sessionId) ?? noRules();
    this.visits.opened(null);
    if (answers !== "" || this.rules.hooked === hookedBy(attached.process)) attached.process.keepHooks();
    this.running = this.interrupted?.turn ?? false;
    this.queued = (this.interrupted?.queued ?? []).map(({ uuid, text, images, typed, sent_at }) => ({ message: this.userMessage(text, images, null, uuid, typed, sent_at ?? null), text, images }));
    const known = new Set(this.messages.map((entry) => (entry.message as { uuid?: string }).uuid));
    this.backgroundTasks = this.interrupted?.tasks ?? [];
    this.helpers.restore(this.interrupted?.background, this.backgroundTasks);
    this.replaying = true;
    const replayed = replayedMessages(attached.replay);
    const compacted = replayed.findLastIndex(({ subtype, uuid }) => subtype === "compact_boundary" && known.has(uuid as string));
    for (const [at, message] of replayed.entries()) this.handle(message as unknown as SDKMessage, at < compacted || (typeof message.uuid === "string" && known.has(message.uuid)));
    this.replaying = false;
    this.hadBackground = this.background().length > 0;
    this.ownTurn = this.running;
    this.typed = (this.running || this.hadBackground) && typedTurn(this.messages);
    this.attached = attached;
    this.openQuery();
  }

  private readonly logStderr = (text: string): void => {
    const told = text.split("\n").filter((line) => line.trim() && !line.startsWith(BLOCKED_CONNECTORS)).join("\n");
    if (told) console.error(`agent ${this.paneId}: ${told}`);
  };

  private continueRun(run: AgentRunState, cause: InterruptionCause): void {
    this.typed ||= run.turn && typedTurn(this.messages);
    this.deliver(this.userMessage(continueText(run, cause), [], null), true);
    this.requeue(run);
  }

  private async markInterruption(interrupted: AgentRunState, continues: boolean, cause: InterruptionCause): Promise<void> {
    if (!this.sessionId) return;
    if (!interrupted.turn && stoppedTasks(interrupted).length === 0 && (continues || interrupted.queued.length === 0)) return;
    const text = interruptionText(interrupted, continues, cause);
    if (!text) return;
    try {
      this.record(await saveInterruption(this.sessionId, text, this.lastMessageUuid()));
    } catch (err) {
      console.error(`agent ${this.paneId}: interruption mark: ${(err as Error).message}`);
    }
  }

  runState(): AgentRunState | null {
    if (this.stopped) return { stopped: true, turn: false, tasks: [], queued: [] };
    if (this.interrupted) return this.interrupted;
    const turn = this.running || this.pending.size > 0;
    return turn || this.backgroundTasks.length > 0 ? { stopped: false, turn, tasks: this.backgroundTasks, background: this.helpers.saved(), queued: this.queued.map(({ message, text, images }) => ({ uuid: message.uuid, text, images, typed: message.origin?.kind === "human", ...(message.timestamp ? { sent_at: message.timestamp } : {}) })) } : null;
  }

  get end(): AgentUiEnd | null {
    return this.status === "idle" ? this.ended : null;
  }

  get savedLimit(): AgentUiLimit | null {
    return this.limit;
  }

  setLimitResume(on: boolean): void {
    if (!this.limit?.resets_at) throw new Error(tr("agent.this_session_wasnt_stopped_by_a"));
    this.limit = { ...this.limit, resume: on, unfinished: on };
    this.publishState();
  }

  limitDue(now: number): boolean {
    return limitDue(this.limit, now) && this.canContinue;
  }

  get readyToContinue(): boolean {
    return !this.stopped && this.canContinue;
  }

  private limitedBy(hit: Omit<AgentUiLimit, "resume">): AgentUiLimit {
    if (this.limit && this.limit.kind === hit.kind && this.limit.resets_at === hit.resets_at) return this.limit;
    const unfinished = !this.stopping && !haltedByUser(this.messages) && !waitsForUser(this.messages);
    return { ...hit, resume: unfinished && this.config.continuesAfterLimit() && continuesItself(hit, Date.now()), ...(unfinished && this.config.noticesLimit() ? { unfinished: true } : {}) };
  }

  private get canContinue(): boolean {
    if (this.closed || this.starting || this.cut || this.trustRequired || this.replaying) return false;
    return !this.running && this.pending.size === 0 && this.queued.length === 0 && (this.initialized || !this.q);
  }

  async continueAfterLimit(save: () => Promise<boolean>, move: ProfileMove | null = null): Promise<void> {
    const limit = this.limit;
    this.limit = null;
    this.publishState();
    const sends = await save();
    if (this.limit || !this.canContinue) return;
    if (!sends) {
      this.limit = limit;
      this.publishState();
      return;
    }
    if (!move) {
      this.ensureOpen();
      this.deliver(this.userMessage(limitContinueText(), [], null), true);
      return;
    }
    try {
      if (move.profile) profilesFor(move.profile).prepare(move.profile, this.config.cwd);
    } catch (err) {
      this.limit = { ...limit!, unfinished: false };
      this.publishState();
      throw err;
    }
    const { backgroundTasks } = this;
    this.noteProfile(move.note);
    this.config = { ...this.config, launch: { ...this.config.launch, profile: move.profile } };
    this.closeQuery("profile changed");
    this.ensureOpen();
    this.deliver(this.userMessage(move.text(backgroundTasks), [], null), true);
  }

  forkSource(): ForkSource {
    const own = this.hasTranscript();
    return {
      sessionId: own ? this.sessionId : this.forkedFrom,
      path: own ? transcriptPath(this.transcriptCwd, this.sessionId!) : this.originTranscript,
      limit: own ? this.rewindAt : this.forkedAt,
      running: this.running,
      approvals: [...this.pending.values()].map((entry) => entry.request.tool_name),
      queued: this.queued.length,
      tasks: this.helpers.work().map((task) => task.name),
    };
  }

  async extras(): Promise<SessionExtra[]> {
    const own = this.sessionId ? await loadAttachments(this.sessionId) : [];
    return own.length > 0 || !this.forkedFrom || this.hasTranscript() ? own : await loadAttachments(this.forkedFrom);
  }

  writing(): { partial: Record<string, unknown>[]; seq: number } {
    return { partial: this.partial.messages(), seq: this.seq };
  }

  async earlier(ask: EarlierAsk): Promise<EarlierHead | EarlierPage | Pick<EarlierPage, "messages">> {
    const from = this.loadedFrom;
    if (!from || this.messages.some((entry) => (entry.message as { type?: string }).type === "conversation_reset")) return { messages: [], before: null };
    if (ask.head) return await earlierHead(from.path, from.uuids, headMemory);
    const shown = new Set(this.messages.map((entry) => (entry.message as { uuid?: string }).uuid));
    const extras = (await this.extras()).filter((extra) => !shown.has(extra.uuid) && !isRestartMark(extra));
    if (ask.count !== null) return await earlierPage(from.path, from.uuids, extras, ask.count, ask.before, ask.pictures);
    return { messages: await loadEarlier(from.path, from.uuids, extras) };
  }

  lastMessageUuid(): string | null {
    const anchor = [...this.messages].reverse().find((m) => {
      const message = m.message as { type?: string; uuid?: unknown };
      return (message.type === "user" || message.type === "assistant") && typeof message.uuid === "string";
    });
    return anchor ? (anchor.message as { uuid: string }).uuid : null;
  }

  private async loadHistory(sessionId: string, dir: string): Promise<void> {
    try {
      const [all, { lost, usesPlan }] = await Promise.all([getSessionMessages(sessionId, { dir, includeSystemMessages: true }), scanTranscript(transcriptPath(dir, sessionId))]);
      const at = this.config.launch.resumeAt;
      const entries = at ? await readTranscript(transcriptPath(dir, sessionId)) : [];
      const known = new Set(entries.map((entry) => entry.uuid));
      const chain = at && known.has(at) ? keptUuids(entries, at) : null;
      const past = chain ? all.filter((m) => chain.has(m.uuid)) : all;
      this.loadedFrom = { path: transcriptPath(dir, sessionId), uuids: past.map((m) => m.uuid) };
      this.plan.begin(usesPlan ? await this.earlierPlan(transcriptPath(dir, sessionId), past.map((m) => m.uuid)) : []);
      const own = this.config.launch.forkSession && this.sessionId ? await loadAttachments(this.sessionId) : [];
      const extras = own.length > 0 ? own : await loadAttachments(sessionId);
      const attachments = extras.filter((extra) => !isRestartMark(extra) && (!chain || !extra.after_uuid || !known.has(extra.after_uuid) || chain.has(extra.after_uuid)));
      const anchors = await this.shownAnchors(transcriptPath(dir, sessionId), attachments, past.map((message) => message.uuid));
      const byAnchor = new Map<string, SessionExtra[]>();
      for (const attachment of attachments) {
        const anchor = attachment.after_uuid && anchors.get(attachment.after_uuid);
        if (!anchor) continue;
        const list = byAnchor.get(anchor) ?? [];
        list.push(attachment);
        byAnchor.set(anchor, list);
      }
      for (const attachment of attachments) if (!attachment.after_uuid) this.record(attachment, false);
      for (const message of past) {
        this.record({ ...message, ...lost.get(message.uuid) }, false);
        for (const attachment of byAnchor.get(message.uuid) ?? []) this.record(attachment, false);
      }
    } catch (err) {
      console.error(`agent ${this.paneId}: history ${sessionId}: ${(err as Error).message}`);
    }
  }

  private async shownAnchors(path: string, extras: SessionExtra[], loaded: string[]): Promise<Map<string, string>> {
    const anchors = new Map(loaded.map((uuid) => [uuid, uuid]));
    if (extras.every((extra) => !extra.after_uuid || anchors.has(extra.after_uuid))) return anchors;
    const shown = new Set(loaded);
    let last: string | null = null;
    for (const { uuid } of await readTranscript(path)) {
      if (shown.has(uuid)) last = uuid;
      else if (last) anchors.set(uuid, last);
    }
    return anchors;
  }

  private async earlierPlan(path: string, loaded: string[]): Promise<unknown[]> {
    const last = loaded.at(-1);
    if (!last) return [];
    const known = new Set(loaded);
    return transcriptChain(await readTranscript(path), last).filter((entry) => !known.has(entry.uuid));
  }

  private leaveEmptyTranscript(): void {
    const id = this.sessionId;
    if (!id || ![this.transcriptCwd, this.config.cwd].some((cwd) => existsSync(transcriptPath(cwd, id))) || this.hasTranscript()) return;
    this.sessionId = randomUUID();
    this.config = { ...this.config, launch: { ...this.config.launch, sessionId: this.sessionId } };
  }

  private openQuery(resumeAt?: string): void {
    const usable = profileUsable(this.config.launch.profile);
    if (!usable && !this.attached) {
      this.waitForProfile();
      profilesFor(this.config.launch.profile!);
    }
    const executable = this.claudeExecutable;
    if (!executable && !this.attached) {
      this.markExited(claudeMissing());
      throw new Error(claudeMissing());
    }
    if (!this.attached && !this.config.launch.continueLast && (!this.config.launch.resume || this.config.launch.forkSession)) this.leaveEmptyTranscript();
    const launch = this.config.launch;
    if (launch.profile && usable) profilesFor(launch.profile).prepare(launch.profile, this.config.cwd);
    const fresh = !launch.resume && !launch.continueLast;
    const team = this.config.teamRules();
    const append = [launch.appendSystemPrompt, team.prompt].filter(Boolean).join("\n\n");
    this.handing = null;
    if (!this.attached) this.keepRules(openedWith(loadRules(this.sessionId) ?? loadRules(this.forkedFrom) ?? noRules(), team, !launch.systemPrompt), true);
    if (!this.attached) this.visits.opened(new Set(this.messages.map((entry) => (entry.message as { uuid?: string }).uuid ?? "")));
    this.addingNote = false;
    const options: Options = {
      cwd: this.config.cwd,
      env: usable ? this.env : this.paneEnv,
      settingSources: ["user", "project", "local"],
      systemPrompt: launch.systemPrompt ?? { type: "preset", preset: "claude_code", ...(append ? { append } : {}) },
      includePartialMessages: true,
      forwardSubagentText: true,
      enableFileCheckpointing: true,
      canUseTool: this.canUseTool,
      onElicitation: this.onElicitation,
      onUserDialog: this.onUserDialog,
      hooks: {
        UserPromptSubmit: [{ timeout: HOOK_WAIT_SECONDS, hooks: [this.passRules] }],
        PostToolUse: [{ matcher: NOTED_TOOLS, timeout: TOOL_HOOK_SECONDS, hooks: [this.passToolNote] }],
        PreToolUse: [{ timeout: TOOL_HOOK_SECONDS, hooks: [this.refuseTool] }],
      },
      perTaskStopAffordance: true,
      supportedDialogKinds: ["refusal_fallback_prompt"],
      promptSuggestions: true,
      agentProgressSummaries: true,
      spawnClaudeCodeProcess: (spawnOptions) => {
        const holder = this.config.holder;
        if (holder) {
          const held = this.attached?.process ?? holder.spawn(this.paneId, spawnOptions, this.logStderr);
          this.attached = null;
          this.process = held;
          spawnOptions.signal.addEventListener("abort", () => held.kill("SIGTERM"), { once: true });
          held.on("exit", () => {
            if (this.process !== held) return;
            this.process = null;
            if (held.lost) this.holderLoss = held.gone;
          });
          return held;
        }
        const child = spawn(spawnOptions.command, spawnOptions.args, {
          cwd: spawnOptions.cwd,
          env: spawnOptions.env,
          signal: spawnOptions.signal,
          stdio: ["pipe", "pipe", "pipe"],
        });
        child.stderr.on("data", (data: Buffer) => this.logStderr(data.toString()));
        this.childPid = child.pid ?? null;
        child.on("exit", () => {
          if (this.childPid === child.pid) this.childPid = null;
        });
        return child;
      },
    };
    if (executable) options.pathToClaudeCodeExecutable = executable;
    if (launch.model) options.model = launch.model;
    if (launch.fallbackModel) options.fallbackModel = launch.fallbackModel;
    if (launch.effort) options.effort = launch.effort as EffortLevel;
    if (launch.permissionMode) options.permissionMode = launch.permissionMode;
    if (launch.allowDangerouslySkipPermissions) options.allowDangerouslySkipPermissions = true;
    if (launch.additionalDirectories.length > 0) options.additionalDirectories = launch.additionalDirectories;
    if (launch.allowedTools.length > 0) options.allowedTools = launch.allowedTools;
    if (launch.disallowedTools.length > 0) options.disallowedTools = launch.disallowedTools;
    if (launch.settings) {
      options.settings = launch.settings;
      options.settingsDelivery = this.attached ? "argv" : "initialize";
    }
    if (launch.agent) options.agent = launch.agent;
    if (launch.continueLast) options.continue = true;
    if (launch.resume) {
      options.resume = launch.resume;
      if (launch.forkSession) {
        options.forkSession = true;
        options.sessionId = this.sessionId!;
      }
      const at = resumeAt ?? launch.resumeAt;
      if (at) options.resumeSessionAt = at;
      this.pendingRewind = resumeAt && !launch.forkSession ? { from: launch.resume, at: resumeAt } : null;
    } else if (fresh) {
      options.sessionId = this.sessionId!;
    }
    this.foldUsage();
    this.stopped = false;
    this.stopping = false;
    this.takenAfterStop = false;
    this.interrupted = null;
    this.adopted = this.attached !== null;
    if (!this.adopted) this.backgroundTasks = [];
    this.unread = [];
    this.holderLoss = null;
    this.cut = null;
    this.input = new InputQueue();
    this.q = query({ prompt: this.input, options });
    this.initialized = false;
    this.waitsForProfile = false;
    this.closed = false;
    this.error = null;
    this.status = this.running ? "working" : "starting";
    this.remote.reset(launch.remote);
    this.publishState();
    const q = this.q;
    const adopted = this.adopted;
    void q
      .initializationResult()
      .then(({ hooks_applied: applied }: { hooks_applied?: boolean }) => {
        if (this.q !== q) return;
        this.initialized = true;
        if (applied && this.process) this.keepRules({ ...this.rules, hooked: hookedBy(this.process) });
        this.unread = [];
        this.error = null;
        this.refresh();
        this.renewHooks();
        for (const make of this.owedNotes.splice(0)) void this.give(make).catch((err: Error) => console.error(`agent ${this.paneId}: note: ${err.message}`));
        for (const waiter of this.readyWaiters.splice(0)) waiter();
        if (this.config.launch.remote && !this.closed) void this.connectRemote(q, adopted);
      })
      .catch((err: Error) => {
        if (this.q === q) this.error = err.message;
      });
    this.watchStart(q);
    void this.consume(q);
  }

  private renewHooks(): void {
    const { q, process } = this;
    if (!q || !process || !this.initialized || this.running || this.queued.length > 0 || this.renewed === q || this.rules.hooked === hookedBy(process)) return;
    this.renewed = q;
    void q
      .reinitialize()
      .then(({ hooks_applied: applied }: { hooks_applied?: boolean }) => {
        if (this.q === q && applied) this.keepRules({ ...this.rules, hooked: hookedBy(process) });
      })
      .catch((err: Error) => {
        if (this.q === q) console.error(`agent ${this.paneId}: hooks: ${err.message}`);
      });
  }

  private watchStart(q: Query): void {
    setTimeout(() => {
      if (this.q !== q || this.initialized) return;
      if (this.adopted && this.running) {
        this.watchStart(q);
        return;
      }
      this.error = tr("agent.claude_hasnt_responded_for_more_than", { minutes: START_NOTICE_MS / 60_000 });
      console.error(`agent ${this.paneId}: no initialize answer within ${START_NOTICE_MS / 1000}s`);
      this.publishState();
    }, START_NOTICE_MS).unref();
  }

  private async consume(q: Query): Promise<void> {
    let failure: string | null = null;
    try {
      for await (const message of q) {
        if (this.q !== q) return;
        this.handle(message);
      }
    } catch (err) {
      failure = (err as Error).message;
    }
    if (this.q !== q) return;
    this.finish(failure);
  }

  private finish(failure: string | null): void {
    const run = this.stopped ? null : this.runState();
    const cut: CutSession | null = this.holderLoss && !this.stopped ? { run, cause: "holder", gone: this.holderLoss, unread: this.unread } : null;
    const revives = cut === null && this.canRevive();
    this.interrupted = run;
    this.keepRules({ ...this.rules, hooked: null });
    for (const uuid of [...this.notes]) if (!cut?.unread.some((message) => message.uuid === uuid)) this.noteMoved(uuid, "lost");
    this.backgroundTasks = [];
    this.helpers.stopAll();
    this.partial.clear();
    this.q = null;
    this.input = null;
    this.running = false;
    this.ownTurn = false;
    this.initialized = false;
    this.remote.reset(false);
    this.error = failure;
    for (const [id, entry] of this.pending) {
      this.settle(entry, cancelResult(entry, "session ended"));
      this.emit("resolved", id, "abort");
    }
    this.pending.clear();
    if (cut) {
      this.queued = [];
      this.cut = cut;
      for (const waiter of this.readyWaiters.splice(0)) waiter();
      this.retryCut();
      return;
    }
    if (revives) this.queued = [];
    else this.returnQueued();
    this.status = "exited";
    this.publishState();
    for (const waiter of this.readyWaiters.splice(0)) waiter();
    this.emit("exit");
    if (revives)
      setTimeout(() => {
        this.revive(run).catch((err: Error) => {
          console.error(`agent ${this.paneId}: reopen: ${err.message}`);
          if (!this.q && !this.closed) this.markExited(err.message);
        });
      }, REVIVE_DELAY_MS).unref();
  }

  retryCut(): void {
    if (this.cut && !this.starting) void this.reopenCut(false).catch(() => undefined);
  }

  private async reopenCut(asked: boolean): Promise<void> {
    const reopening = this.openAgain(this.cut!, asked);
    this.starting = reopening;
    try {
      await reopening;
    } finally {
      if (this.starting === reopening) this.starting = null;
    }
    if (this.cut) throw new Error(this.error ?? tr("agent.couldnt_start_claude"));
  }

  private async openAgain(cut: CutSession, asked: boolean): Promise<void> {
    this.status = "starting";
    this.error = null;
    this.publishState();
    try {
      await Promise.all([this.config.holder?.ready(asked), cut.gone]);
    } catch (err) {
      if (!this.closed && this.cut === cut) this.markExited((err as Error).message);
      return;
    }
    await this.config.pace();
    if (this.closed || this.cut !== cut) return;
    const { run, cause, unread } = cut;
    const continues = this.config.continueInterrupted;
    if (run && unread.length === 0) await this.markInterruption(run, continues, cause);
    if (this.closed || this.cut !== cut) return;
    this.cut = null;
    this.ensureOpen();
    if (unread.length > 0) {
      for (const message of unread) this.push(message);
      this.running = true;
      this.ownTurn = true;
      this.refresh();
      this.requeue(run);
    } else if (run && continues) {
      this.continueRun(run, cause);
    } else if (run) {
      for (const { uuid } of run.queued) this.updateTodos(reopenSent(this.todos(), uuid));
    }
  }

  private requeue(run: AgentRunState | null): void {
    for (const { uuid, text, images, typed, sent_at } of run?.queued ?? []) this.updateTodos(rebindSent(this.todos(), uuid, this.enqueue(text, images, null, null, typed, sent_at ?? null)));
  }

  private push(message: OutgoingMessage): void {
    if (!this.initialized && !this.adopted) this.unread.push(message);
    this.input!.push(message);
  }

  private processGone(): Promise<void> {
    const held = this.process;
    if (!held) return Promise.resolve();
    return new Promise((resolve) => {
      const force = setTimeout(() => held.kill("SIGKILL"), END_WAIT_MS);
      const giveUp = setTimeout(resolve, END_WAIT_MS + 1_000);
      held.once("exit", () => {
        clearTimeout(force);
        clearTimeout(giveUp);
        resolve();
      });
    });
  }

  private canRevive(): boolean {
    if (!this.config.keepAlive || this.stopped || this.closed) return false;
    const now = Date.now();
    this.revivals = this.revivals.filter((at) => now - at < REVIVE_WINDOW_MS);
    if (this.revivals.length >= REVIVE_LIMIT) return false;
    this.revivals.push(now);
    return true;
  }

  private async revive(run: AgentRunState | null): Promise<void> {
    if (this.closed || this.stopped) return;
    if (this.q) {
      this.requeue(run);
      return;
    }
    this.ensureOpen();
    if (!run) return;
    await this.markInterruption(run, true, "claude");
    if (this.q) this.continueRun(run, "claude");
  }

  private record(received: unknown, emit = true): AgentUiMessage {
    this.seq += 1;
    const message = withoutCopies(received);
    const entry = { seq: this.seq, message };
    const type = (message as { type?: string }).type;
    this.partial.apply(message as Record<string, unknown>);
    if (type !== "stream_event") {
      this.messages.push(entry);
      this.plan.apply(message);
      this.noteWork();
    }
    if (emit) this.emit("message", entry);
    return entry;
  }

  private handle(message: SDKMessage, recorded = false): void {
    if (this.addingNote && message.type === "result" && message.num_turns === 0) return;
    if (message.type === "system" && (message.subtype as string) === "bridge_state") {
      if (!this.replaying && this.remote.apply(message as object) === "ended") this.keepRemote(false);
      return;
    }
    if (message.type === "user" && (message as { isReplay?: boolean }).isReplay) {
      if (!recorded) this.receive(message as OutgoingMessage);
      return;
    }
    if (!recorded) this.record(message);
    this.stuckTracker.handle(message);
    if (!this.running && startsWork(message)) {
      this.running = true;
      this.refresh();
    }
    if (message.type === "assistant") {
      this.hit = limitHit(message) ?? this.hit;
      if (this.handing !== null && !message.parent_tool_use_id) {
        this.keepRules({ ...this.rules, told: this.handing });
        this.handing = null;
      }
      this.helpers.follow(message);
      const text = recorded ? null : answerText(message);
      if (text) this.updateTodos(propose(this.todos(), parseMarkers(text)));
      return;
    }
    if ((message.type as string) === "conversation_reset") {
      this.rules = summarized(this.rules, null);
      this.visits.cleared();
    }
    if (message.type === "system") {
      if (message.subtype === "compact_boundary") {
        this.keepRules(summarized(this.rules, message.uuid));
        this.visits.summarized(message.uuid);
      }
      const helpersChanged = this.helpers.handle(message as unknown as { subtype?: string } & Record<string, unknown>);
      this.noteBackground();
      if (message.subtype === "init") {
        if (this.pendingRewind && message.session_id !== this.sessionId) {
          this.forkedFrom = this.pendingRewind.from;
          this.forkedAt = this.pendingRewind.at;
        }
        this.pendingRewind = null;
        if (message.session_id !== this.sessionId) this.originTranscript = null;
        const before = this.sessionId;
        this.sessionId = message.session_id;
        this.carryTodos(before);
        if (before !== this.sessionId) {
          this.keepRules(this.rules, true);
          this.visits.moved();
        }
        this.model = message.model;
        this.permissionMode = message.permissionMode;
        this.publishState();
      } else if (message.subtype === "status" && message.permissionMode) {
        this.permissionMode = message.permissionMode;
        this.publishState();
      } else if (message.subtype === "background_tasks_changed") {
        this.backgroundTasks = message.tasks.filter((task) => !(task as { ambient?: boolean }).ambient).map((task) => task.description);
        this.publishState();
      } else if (message.subtype === "session_state_changed") {
        this.sdkState = message.state;
        this.sdkStateAt = Date.now();
        if (message.state === "running" && !this.running) {
          this.running = true;
          this.refresh();
        } else if (message.state === "idle" && this.running) {
          for (const item of [...this.queued]) this.takeQueued(item.message.uuid, true);
          this.turnEnded();
        }
        if (message.state === "idle") {
          this.renewHooks();
          this.pumpTodos();
        }
      } else if (helpersChanged) {
        this.publishState();
      }
    } else if ((message.type as string) === "command_lifecycle") {
      const { command_uuid: uuid, state } = message as unknown as { command_uuid: string; state: string };
      if (this.notes.has(uuid)) this.noteMoved(uuid, state);
      else if (state === "started") this.takeQueued(uuid, true);
      else if (state === "cancelled" || state === "discarded") this.takeQueued(uuid, false);
    } else if (message.type === "result") {
      this.handing = null;
      if (message.is_error && this.queued.length === 0) this.stopAutoTodos();
      if ((message as { api_error?: string }).api_error === LIMIT_ERROR) this.limit = this.limitedBy(this.hit ?? { kind: null, resets_at: null });
      else if (!message.is_error) this.limit = this.limit?.resume && !waitsForUser(this.messages) ? { ...this.limit, resets_at: Math.min(this.limit.resets_at!, Math.floor(Date.now() / 1000)) } : null;
      this.failed = message.is_error && !this.limit && !this.stopping && !ABORTED.has(message.terminal_reason ?? "");
      this.hit = null;
      this.lastResult = { cost: message.total_cost_usd, models: message.modelUsage as unknown as Record<string, Record<string, number>> };
      const next = this.takenAfterStop && ABORTED.has(message.terminal_reason ?? "");
      this.takenAfterStop = false;
      this.stopping = false;
      if (!next) this.turnEnded();
    }
  }

  private noteMoved(uuid: string, state: string): void {
    this.addingNote = state === "started";
    if (state === "started" || state === "queued") return;
    this.notes.delete(uuid);
    if (state !== "completed") this.visits.lost(uuid);
  }

  private asTalk(): Talk {
    const session = this;
    return {
      paneId: this.paneId,
      agent: "claude",
      get workspaceId() {
        return session.config.workspaceId();
      },
      get sessionId() {
        return session.sessionId;
      },
      get forkedFrom() {
        return session.forkedFrom;
      },
      can: () => true,
      recent: () => recentTalk(this.messages)?.lines ?? [],
      give: (make) => this.give(make),
      facts: () => this.facts(),
      messages: () => this.messages,
      saidByUser: (message) => userTurn(message),
      say: (text, typed) => this.send(text, [], null, null, typed),
    };
  }

  private facts(): TalkFacts {
    const { limit } = this;
    const used = usageReadings.of(this.launch.profile);
    const todos = this.todoView();
    const queued = todos.auto && todos.items.some((item) => item.status === "todo");
    const tokens = Object.values(this.usage().model_usage).reduce((sum, each) => sum + (each.inputTokens ?? 0) + (each.outputTokens ?? 0) + (each.cacheCreationInputTokens ?? 0), 0);
    return {
      cwd: this.cwd,
      status: this.trustRequired ? "blocked" : queued && this.status === "idle" ? "working" : this.status,
      limit: limit === null ? null : limit.resets_at !== null && limit.resets_at * 1000 + LIMIT_GRACE_MS <= Date.now() ? "over" : "on",
      used: { five_hour: used.five_hour?.used ?? 0, weekly: used.seven_day?.used ?? 0 },
      asks: this.turn().asks.length,
      background: this.background().map((item) => item.name),
      tokens,
      replaying: this.isReplaying,
    };
  }

  private addNote(make: TalkNoteMaker, priority: SendPriority | null = null): TalkNote | null {
    const note = make();
    if (!note) return null;
    const message = { ...this.userMessage(note.text, [], priority), shouldQuery: false };
    this.notes.add(message.uuid);
    note.handed?.(message.uuid);
    this.rewindAt = null;
    this.record(message);
    this.push(message);
    return note;
  }

  private addNotes(priority: SendPriority | null): void {
    for (const make of [...this.owedNotes.splice(0), ...this.visits.beforePrompt()]) this.addNote(make, priority);
  }

  private async give(make: TalkNoteMaker): Promise<TalkGiven> {
    if (this.trustRequired || (this.status === "starting" && !this.q && !this.starting && !this.cut)) {
      this.owedNotes.push(make);
      return "later";
    }
    try {
      await this.ready();
    } catch (err) {
      this.owedNotes.push(make);
      throw err;
    }
    const busy = this.running || this.pending.size > 0;
    const note = this.addNote(make);
    if (!note) return "empty";
    if (note.reply && !busy && !this.limit) this.deliver(this.userMessage(note.reply, [], null), true);
    return "given";
  }

  private receive(message: OutgoingMessage): void {
    if (this.queued.some((item) => item.message.uuid === message.uuid)) return;
    if (this.messages.some((entry) => (entry.message as { uuid?: string }).uuid === message.uuid)) return;
    if (message.origin?.kind === "human") {
      this.rewindAt = null;
      this.limit = null;
      this.typed = true;
      if (!this.running) this.beginUserTurn(message.uuid);
    }
    this.record(message.timestamp ? message : { ...message, timestamp: new Date().toISOString() });
  }

  private keepRules(rules: HandedRules, moved = false): void {
    const same = rules.system === this.rules.system && rules.told === this.rules.told && rules.boundary === this.rules.boundary && rules.hooked === this.rules.hooked;
    this.rules = rules;
    if (this.sessionId && (!same || moved)) saveRules(this.sessionId, rules);
  }

  private readonly passRules: HookCallback = async (input) => {
    try {
      const rules = this.rulesToPass(input);
      const note = input.hook_event_name === "UserPromptSubmit" && !input.agent_id ? this.visits.promptNote({ text: input.prompt, typed: this.typedNow(input.prompt) }) : null;
      if (!note) return rules;
      const passed = (rules as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput?.additionalContext;
      return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: [passed, note].filter(Boolean).join("\n\n") } };
    } catch (err) {
      console.error(`agent ${this.paneId}: rules: ${(err as Error).message}`);
      return {};
    }
  };

  private typedNow(prompt: string): boolean {
    return typedPrompt([...this.messages.map((entry) => entry.message), ...this.queued.map((item) => item.message)], prompt);
  }

  private rulesToPass(input: HookInput): HookJSONOutput {
    if (input.hook_event_name !== "UserPromptSubmit" || input.agent_id) return {};
    if (!this.typedNow(input.prompt)) return {};
    const next = handover({ ...this.rules, told: this.handing ?? this.rules.told }, this.config.teamRules().rules);
    if (!next) return {};
    this.handing = next.mark;
    return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: next.text } };
  }

  private readonly refuseTool: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const { tool_name: name, tool_input: asked, cwd, agent_id: helper } = input;
    const reason = await this.visits.refuseTool({ name, input: asked, cwd, helper: helper ?? null });
    return reason ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } } : {};
  };

  private readonly passToolNote: HookCallback = async (input) => {
    if (input.hook_event_name !== "PostToolUse") return {};
    const { tool_name: name, tool_input: asked, tool_response: response, cwd, agent_id: helper, tool_use_id: id } = input;
    const text = await this.visits.toolNote({ name, input: asked, response, cwd, helper: helper ?? null, topic: () => this.topicOf(id, helper !== undefined) });
    return text ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } } : {};
  };

  private topicOf(toolUseId: string, helper: boolean): string {
    const recent = this.messages.slice(-TOPIC_LOOKBACK).map(({ message }) => message as TalkMessage).reverse();
    const callOf = (id: string) => recent.find((message) => blocksOf(message).some((block) => block.type === "tool_use" && block.id === id));
    const parent = helper ? (callOf(toolUseId)?.parent_tool_use_id ?? null) : null;
    const answers = recent.filter((message) => message.type === "assistant" && (message.parent_tool_use_id ?? null) === parent).flatMap((message) => blocksOf(message).filter((block) => block.type === "text").map((block) => block.text ?? "")).slice(0, TOPIC_ANSWERS);
    const order = parent ? blocksOf(callOf(parent)).find((block) => block.id === parent)?.input?.prompt : null;
    const typed = recent.find((message) => message.type === "user" && !message.parent_tool_use_id && !message.isSynthetic && textIn(message));
    return [typeof order === "string" ? order : typed ? textIn(typed) : "", ...answers].map((text) => text.slice(0, TOPIC_LETTERS)).join("\n");
  }

  private keepRemote(on: boolean): void {
    if (this.config.launch.remote !== on) this.config = { ...this.config, launch: { ...this.config.launch, remote: on } };
    this.publishState();
  }

  private async connectRemote(q: Query, adopted: boolean): Promise<void> {
    if (await this.remote.connect(q as unknown as RemoteQuery, this.config.remoteName(), adopted)) this.keepRemote(true);
  }

  private async leaveRemote(): Promise<void> {
    if (this.q && this.remote.active) await this.remote.leave(this.q as unknown as RemoteQuery);
    else this.remote.reset(false);
  }

  async setRemote(on: boolean): Promise<void> {
    if (!on) {
      this.keepRemote(false);
      await this.leaveRemote();
      this.publishState();
      return;
    }
    await this.ready();
    const { status } = this.remote.view();
    if (status !== "connecting" && status !== "on") await this.connectRemote(this.q!, false);
  }

  private turnEnded(): void {
    if (this.queued.length > 0) return;
    if (this.running) {
      this.ended = { failed: this.failed, typed: this.typed };
      this.failed = false;
      if (this.background().length === 0) this.typed = false;
    }
    this.stopping = false;
    this.takenAfterStop = false;
    this.running = false;
    this.ownTurn = false;
    this.refresh();
  }

  private takeQueued(uuid: string, delivered: boolean): void {
    const index = this.queued.findIndex((item) => item.message.uuid === uuid);
    if (index < 0) return;
    const [item] = this.queued.splice(index, 1);
    if (delivered) {
      this.takenAfterStop ||= this.stopping || item!.message.priority === "now";
      this.rewindAt = null;
      this.typed ||= item!.message.origin?.kind === "human";
      this.beginUserTurn(uuid);
      if (!this.replaying || !this.messages.some((entry) => (entry.message as { uuid?: string }).uuid === uuid)) this.record(item!.message);
    } else {
      this.updateTodos(reopenSent(this.todos(), uuid));
    }
    this.publishState();
  }

  private dropQueued(): void {
    for (const item of this.queued) this.updateTodos(reopenSent(this.todos(), item.message.uuid));
    this.queued = [];
  }

  private returnQueued(): void {
    const texts = this.queued.filter((item) => !this.fromTodos(item.message.uuid)).map((item) => item.text);
    this.dropQueued();
    if (texts.length === 0) return;
    this.setDraft([...texts, this.draft].filter((text) => text.length > 0).join("\n"), "replace");
  }

  private computeStatus(): AgentUiStatus {
    if (!this.q) return "exited";
    if (this.pending.size > 0) return "blocked";
    if (this.running) return "working";
    return this.initialized ? "idle" : "starting";
  }

  private refresh(): void {
    if (this.replaying) return;
    const next = this.computeStatus();
    this.status = next;
    this.publishState();
  }

  state(): AgentUiState {
    return {
      agent: "claude",
      modes: claudeModes(),
      efforts: CLAUDE_EFFORTS,
      features: ALL_FEATURES,
      plan_mode: "plan",
      status: this.status,
      session_id: this.sessionId,
      cwd: this.config.cwd,
      next_cwd: this.config.launch.nextCwd,
      profile: this.config.launch.profile,
      model: this.model,
      effort: this.effort,
      permission_mode: this.permissionMode,
      queued: this.queued.map((item): AgentUiQueued => ({ uuid: item.message.uuid, text: item.text, images: item.images.length })),
      error: this.error,
      transcript_path: this.sessionId ? transcriptPath(this.transcriptCwd, this.sessionId) : null,
      trust_required: this.trustRequired,
      ...(this.waitsForSdk ? { needs_sdk: true } : {}),
      helpers: this.helpers.list(this.requests()),
      background: this.background(),
      remote: this.remote.view(),
      limit: this.running || this.pending.size > 0 || this.stopped ? null : this.limit,
    };
  }

  background(): AgentUiBackground[] {
    return [...this.shells.filter((shell) => shell.endedAt === null).map(({ command }): AgentUiBackground => ({ name: command, kind: "shell" })), ...this.helpers.work()];
  }

  work(): AgentUiWork {
    return {
      plan: this.plan.list(),
      tasks: [...this.shells.map(shellTask), ...this.helpers.view(this.requests())],
      todos: this.todoView().items.filter((item) => item.status !== "done").length,
    };
  }

  private noteWork(): void {
    if (this.workTimer || this.closed) return;
    this.workTimer = setTimeout(() => {
      this.workTimer = null;
      if (this.closed || this.replaying) return;
      const work = this.work();
      const text = JSON.stringify(work);
      if (text === this.lastWork) return;
      this.lastWork = text;
      this.emit("work", work);
    }, WORK_NOTICE_MS).unref();
  }

  async taskOutput(taskId: string): Promise<{ output: string; total_bytes: number; truncated: boolean }> {
    const shell = this.shells.find((item) => item.id === taskId);
    if (shell) return { output: shell.output, total_bytes: shell.bytes, truncated: shell.bytes > Buffer.byteLength(shell.output) };
    if (!this.q) throw new Error(tr("agent.claude_is_stopped_so_the_output"));
    const { output, total_bytes, truncated } = await (this.q as TaskOutputQuery).getTaskOutput(taskId);
    return { output, total_bytes, truncated };
  }

  get worksBehind(): boolean {
    return this.status === "idle" && (this.background().length > 0 || Date.now() < this.settlingUntil);
  }

  get quiet(): boolean {
    return this.status === "idle" && this.background().every((item) => item.kind === "shell" || item.kind === "monitor");
  }

  get isReplaying(): boolean {
    return this.replaying;
  }

  get resumesWork(): boolean {
    return this.status === "starting" && this.cut?.run != null;
  }

  private noteBackground(): void {
    if (this.replaying) return;
    const has = this.background().length > 0;
    if (this.hadBackground && !has && !this.running) {
      this.settlingUntil = Date.now() + BACKGROUND_SETTLE_MS;
      setTimeout(() => {
        if (!this.closed) this.publishState();
      }, BACKGROUND_SETTLE_MS + 50).unref();
    }
    this.hadBackground = has;
  }

  get abortSignal(): AbortSignal {
    return this.lifetime.signal;
  }

  gist(): string | null {
    const request = this.pending.values().next().value?.request;
    const question = request ? gist(questionOf(request)) : null;
    if (question) return question;
    for (let i = this.messages.length - 1; i >= 0; i -= 1) {
      const { message } = this.messages[i]!;
      const line = gist(answerText(message));
      if (line) return line;
      if (this.running && userTurn(message)) return null;
    }
    return null;
  }

  turn(): Turn {
    const running = this.status === "working" || this.status === "blocked";
    const seq = this.messages.at(-1)?.seq ?? 0;
    const queued = this.queued.filter((item) => item.message.origin?.kind === "human");
    const key = [seq, running, ...queued.map((item) => item.message.uuid)].join(" ");
    if (this.lastTurn?.key !== key) this.lastTurn = { key, turn: readTurn(this.messages, running, queued.map((item) => item.text)) };
    const { asks, since } = this.lastTurn.turn;
    const behind = this.work().tasks.flatMap((task) => (task.background && task.status === "working" && task.started_at && !keepsWatch(task.name, task.command) ? [task.started_at] : []));
    return { asks, since: running ? since : (behind.sort()[0] ?? null) };
  }

  step(): string | null {
    const plan = this.plan.list();
    const now = plan.find((item) => item.status === "in_progress");
    return now ? `${now.active || now.text} (${plan.filter((item) => item.status === "completed").length}/${plan.length})` : null;
  }

  stuck(): AgentUiStuck | null {
    return this.status === "working" ? this.stuckTracker.current() : null;
  }

  touch(): void {
    this.stuckTracker.touch();
  }

  private beginUserTurn(uuid: string): void {
    this.helpers.dropFinished();
    this.stuckTracker.reset();
    this.updateTodos(finishSent(this.todos(), new Set([uuid, ...this.queued.map((item) => item.message.uuid)])));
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
    if (!before || !this.sessionId || before === this.sessionId) return;
    this.todoList = moveTodos(before, this.sessionId);
    this.todoSession = this.sessionId;
    this.emit("todos", publicTodos(this.todoList));
  }

  private fromTodos(uuid: string): boolean {
    return this.todos().items.some((item) => item.message_uuid === uuid);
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
      this.sendTodo(next, this.running || this.pending.size > 0 ? "later" : null);
    } else if ("send_now" in op) {
      const item = list.items.find((entry) => entry.id === op.send_now)!;
      if (item.status !== "todo") throw new Error(tr("agent.this_to_do_wasnt_accepted_or"));
      this.sendTodo(item, "now");
    } else {
      this.updateTodos(applyTodo(list, op));
      this.pumpTodos();
    }
    return this.todoView();
  }

  private sendTodo(item: StoredTodo, priority: SendPriority | null): void {
    const uuid = randomUUID();
    if (item.text.startsWith("!")) {
      this.ensureOpen();
      this.updateTodos(applyTodo(this.todos(), { done: item.id }));
      void this.runShell(item.text.slice(1).trim()).then(() => this.pumpTodos());
      return;
    }
    this.updateTodos(markSent(this.todos(), item.id, uuid));
    try {
      this.send(deliveryText(item.text), [], priority, uuid, item.typed === true);
    } catch (err) {
      this.updateTodos(reopenSent(this.todos(), uuid));
      throw err;
    }
  }

  private pumpTodos(): void {
    if (!this.todos().auto || this.replaying || this.closed || !this.q || !this.initialized) return;
    if (this.running || this.pending.size > 0 || this.queued.length > 0 || this.sdkState === "running") return;
    const next = this.todos().items.find((item) => item.status === "todo");
    if (next) this.sendTodo(next, null);
  }

  private stopAutoTodos(): void {
    if (this.todos().auto) this.updateTodos({ ...this.todos(), auto: false });
  }

  private publishState(): void {
    if (this.replaying) return;
    this.emit("state", this.state());
    this.noteWork();
    if (this.config.launch.nextCwd) setImmediate(() => this.move());
  }

  private foldUsage(): void {
    if (!this.lastResult) return;
    this.usageBase = addUsage(this.usageBase, this.lastResult);
    this.lastResult = null;
  }

  usage(): { session_id: string | null; model: string | null; total_cost_usd: number; model_usage: Record<string, Record<string, number>> } {
    const total = this.lastResult ? addUsage(this.usageBase, this.lastResult) : this.usageBase;
    return { session_id: this.sessionId, model: this.model, total_cost_usd: total.cost, model_usage: total.models };
  }

  async accountInfo(): Promise<unknown> {
    if (!this.q) return null;
    return await this.q.accountInfo();
  }

  cards(): { kind: AgentUiRequest["kind"]; toolName: string }[] {
    return [...this.pending.values()].map((p) => ({ kind: p.request.kind, toolName: p.request.tool_name }));
  }

  requests(): AgentUiRequest[] {
    return [...this.pending.values()].map((p) => p.request);
  }

  waitReady(timeoutMs: number): Promise<boolean> {
    if (this.initialized) return Promise.resolve(true);
    if (!this.q) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(this.initialized), timeoutMs);
      this.readyWaiters.push(() => {
        clearTimeout(timer);
        resolve(this.initialized);
      });
    });
  }

  private ensureOpen(): void {
    if (this.q) return;
    if (this.trustRequired) throw new Error("folder trust is required");
    if (this.cut) throw new Error(this.error ?? tr("agent.claude_is_restarting"));
    if (this.sessionId) {
      this.config = { ...this.config, launch: { ...this.config.launch, resume: this.sessionId, resumeAt: null, forkSession: false, continueLast: false, sessionId: null, prompt: null } };
      this.startSource = "resume";
      this.resolveEmptyFork();
      if (this.config.launch.forkSession) {
        this.forkedFrom = this.config.launch.resume;
        this.forkedAt = this.config.launch.resumeAt;
      }
    }
    this.openQuery();
  }

  send(text: string, images: AgentUiImage[], priority: SendPriority | null = null, todoUuid: string | null = null, typed = false): void {
    if (this.cut && !this.starting) void this.reopenCut(true).catch(() => undefined);
    if (this.profileArrived) void this.start().catch((err: Error) => this.markExited(err.message));
    if (this.starting) {
      const starting = this.starting;
      void starting.catch(() => undefined).then(() => {
        if (!this.cut) {
          try {
            this.send(text, images, priority, todoUuid, typed);
            return;
          } catch (err) {
            console.error(`agent ${this.paneId}: send: ${(err as Error).message}`);
          }
        }
        if (todoUuid) this.updateTodos(reopenSent(this.todos(), todoUuid));
        else this.setDraft([text, this.draft].filter((part) => part.length > 0).join("\n"), "replace");
      });
      return;
    }
    if (this.trustRequired) throw new Error("folder trust is required");
    if (typed) this.limit = null;
    if (typed && text.trim().length > 0 && !todoUuid) void this.rememberInput(text);
    if (images.length === 0 && text.startsWith("!")) {
      void this.runShell(text.slice(1).trim()).catch((err: Error) => {
        console.error(`agent ${this.paneId}: shell: ${err.message}`);
        this.setDraft([text, this.draft].filter((part) => part.length > 0).join("\n"), "replace");
      });
      return;
    }
    if (text.trim().length === 0 && images.length === 0) return;
    this.openingDraft = null;
    this.ensureOpen();
    const plan = /^\/plan(?:\s+([\s\S]+))?$/.exec(text.trim());
    if (plan) {
      void this.setPermissionMode("plan")
        .then(() => (plan[1] || images.length > 0 ? this.sendNow(plan[1] ?? "", images, priority, todoUuid, typed) : undefined))
        .catch((err: Error) => console.error(`agent ${this.paneId}: /plan: ${err.message}`));
      return;
    }
    this.sendNow(text, images, priority, todoUuid, typed);
  }

  private sendNow(text: string, images: AgentUiImage[], priority: SendPriority | null, todoUuid: string | null, typed: boolean): void {
    if (typed && !STARTS_OVER.test(text.trim())) this.addNotes(priority);
    if (this.running || this.pending.size > 0) {
      this.enqueue(text, images, priority, todoUuid, typed);
      return;
    }
    this.deliver(this.userMessage(text, images, priority, todoUuid, typed));
  }

  private enqueue(text: string, images: AgentUiImage[], priority: SendPriority | null, uuid: string | null = null, typed = false, sentAt: string | null = new Date().toISOString()): string {
    const message = this.userMessage(text, images, priority, uuid, typed, sentAt);
    this.queued.push({ message, text, images });
    this.publishState();
    this.input!.push(message);
    return message.uuid;
  }

  private async rememberInput(text: string): Promise<void> {
    const line = JSON.stringify({ display: text, pastedContents: {}, timestamp: Date.now(), project: this.config.cwd, sessionId: this.sessionId });
    try {
      await mkdir(dirname(INPUT_HISTORY_PATH), { recursive: true });
      await appendFile(INPUT_HISTORY_PATH, `${line}\n`);
    } catch (err) {
      console.error(`agent ${this.paneId}: history.jsonl: ${(err as Error).message}`);
    }
  }

  async inputHistory(limit: number): Promise<AgentUiInputHistoryEntry[]> {
    let raw: string;
    try {
      raw = await readFile(INPUT_HISTORY_PATH, "utf8");
    } catch {
      return [];
    }
    const entries: AgentUiInputHistoryEntry[] = [];
    const project = JSON.stringify(this.config.cwd);
    const lines = raw.split("\n");
    for (let at = lines.length - 1; at >= 0 && entries.length < limit; at -= 1) {
      const line = lines[at]!;
      if (!line.includes(project)) continue;
      try {
        const entry = JSON.parse(line) as { display?: unknown; timestamp?: unknown; project?: unknown };
        if (entry.project === this.config.cwd && typeof entry.display === "string" && typeof entry.timestamp === "number") entries.push({ display: entry.display, timestamp: entry.timestamp });
      } catch {
        continue;
      }
    }
    return entries.reverse();
  }

  async park(): Promise<void> {
    const sessionId = this.config.launch.resume ?? this.sessionId;
    this.sessionId = sessionId;
    this.startSource = "resume";
    const dir = sessionId ? await this.locateTranscript(sessionId) : null;
    if (sessionId && dir) {
      this.transcriptCwd = dir;
      await this.loadHistory(sessionId, dir);
      if (!this.config.launch.permissionMode) await this.restorePermissionMode(sessionId, dir);
      if (this.interrupted) {
        await this.markInterruption(this.interrupted, false, "daemon");
        for (const { uuid } of this.interrupted.queued) this.updateTodos(reopenSent(this.todos(), uuid));
      }
    }
    this.interrupted = null;
    this.markExited(null);
  }

  private async restorePermissionMode(sessionId: string, dir: string): Promise<void> {
    const mode = await lastPermissionMode(transcriptPath(dir, sessionId));
    if (!mode) return;
    this.permissionMode = mode;
    this.config = { ...this.config, launch: { ...this.config.launch, permissionMode: mode } };
  }

  async attachImage(path: string, caption: string | null): Promise<ImageAttachment> {
    const attachment = await saveAttachment(this.sessionId, path, caption, this.lastMessageUuid());
    this.record(attachment);
    return attachment;
  }

  async imageData(uuid: string): Promise<{ media_type: string; data: string } | null> {
    const isAsked = (extra: unknown): extra is ImageAttachment => (extra as ImageAttachment).type === IMAGE_MESSAGE_TYPE && (extra as ImageAttachment).uuid === uuid;
    const attachment = this.messages.map((entry) => entry.message).find(isAsked) ?? (await this.extras()).find(isAsked);
    if (!attachment) return null;
    const data = await readImage(attachment);
    return data === null ? null : { media_type: attachment.media_type, data };
  }

  async toolPicture(ask: PictureAsk): Promise<{ media_type: string; data: string } | null> {
    const message = this.messages.map((entry) => entry.message as { uuid?: string }).find(({ uuid }) => uuid === ask.message);
    if (message) return pictureOf(message, ask);
    return this.loadedFrom ? await earlierPicture(this.loadedFrom.path, ask) : null;
  }

  markTrustRequired(): void {
    this.trustRequired = true;
    this.status = "starting";
    this.publishState();
  }

  markTrusted(): void {
    this.trustAccepted = true;
  }

  markExited(reason: string | null, keepTrustGate = false): void {
    if (!keepTrustGate) this.trustRequired = false;
    this.error = reason;
    this.status = "exited";
    this.publishState();
    this.emit("exit");
  }

  private userMessage(text: string, images: AgentUiImage[], priority: SendPriority | null, uuid: string | null = null, typed = false, sentAt: string | null = new Date().toISOString()): SDKUserMessage & { uuid: string } {
    return {
      type: "user",
      message: { role: "user", content: textContent(text, images) },
      parent_tool_use_id: null,
      uuid: (uuid ?? randomUUID()) as ReturnType<typeof randomUUID>,
      session_id: this.sessionId ?? "",
      ...(sentAt ? { timestamp: sentAt } : {}),
      ...(priority ? { priority } : {}),
      ...(typed ? { origin: HUMAN_ORIGIN } : {}),
    };
  }

  private deliver(message: SDKUserMessage & { uuid: string }, automatic = false): void {
    this.process?.mark();
    this.rewindAt = null;
    if (automatic) this.stuckTracker.reset();
    else this.beginUserTurn(message.uuid);
    this.typed ||= message.origin?.kind === "human";
    this.record(message);
    this.running = true;
    this.ownTurn = true;
    this.refresh();
    this.push(message);
  }

  private appendTranscript(text: string, query = false): void {
    const message: SDKUserMessage = {
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      uuid: randomUUID(),
      session_id: this.sessionId ?? "",
      shouldQuery: query,
    };
    this.record(message);
    if (query) {
      this.rewindAt = null;
      this.running = true;
      this.ownTurn = true;
      this.refresh();
    }
    this.input?.push(message);
  }

  private booleanSetting(name: string, fallback: boolean): boolean {
    let result = fallback;
    const files = [join(homedir(), ".claude", "settings.json"), join(this.config.cwd, ".claude", "settings.json"), join(this.config.cwd, ".claude", "settings.local.json")];
    for (const file of files) {
      try {
        const value = (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)[name];
        if (typeof value === "boolean") result = value;
      } catch {
        continue;
      }
    }
    return result;
  }

  private async runShell(command: string): Promise<void> {
    await this.ready();
    this.appendTranscript(`<bash-input>${command}</bash-input>`);
    const shell: Shell = { id: `shell:${(this.shellSeq += 1)}`, command, startedAt: new Date().toISOString(), endedAt: null, exitCode: null, output: "", bytes: 0, stop: () => undefined };
    this.shells = [...this.shells.filter((item) => item.endedAt === null), ...this.shells.filter((item) => item.endedAt !== null).slice(-RECENT_SHELLS), shell];
    this.noteBackground();
    this.publishState();
    return new Promise((resolve) => {
      const line = shellLine(command, this.env);
    const child = spawn(line.file, line.args, { ...line.options, cwd: this.config.cwd, env: this.env, detached: true });
      shell.stop = stopper(child);
      const stdout = new ShellOutput();
      const stderr = new ShellOutput();
      const keep = (into: ShellOutput, data: Buffer | string) => {
        shell.bytes += Buffer.byteLength(data);
        shell.output = (shell.output + into.add(data)).slice(-SHELL_TAIL_CHARS);
      };
      child.stdout.on("data", (data: Buffer) => keep(stdout, data));
      child.stderr.on("data", (data: Buffer) => keep(stderr, data));
      child.on("error", (err) => keep(stderr, err.message));
      child.on("close", (code) => {
        shell.endedAt = new Date().toISOString();
        shell.exitCode = code;
        shell.stop = () => undefined;
        this.noteBackground();
        this.publishState();
        const respond = !this.ownTurn && this.pending.size === 0 && this.booleanSetting("respondToBashCommands", true);
        this.appendTranscript(`<bash-stdout>${stdout.text()}</bash-stdout><bash-stderr>${stderr.text()}</bash-stderr>`, respond);
        resolve();
      });
    });
  }

  private readonly canUseTool: CanUseTool = (toolName, input, options) =>
    new Promise<PermissionResult>((resolve) => {
      const suggestions = options.suggestions ?? [];
      const request: AgentUiRequest = {
        id: options.requestId ?? randomUUID(),
        kind: "permission",
        payload: null,
        tool_name: toolName,
        tool_use_id: options.toolUseID ?? null,
        input,
        title: options.title ?? null,
        display_name: options.displayName ?? null,
        description: options.description ?? null,
        decision_reason: options.decisionReason ?? null,
        blocked_path: options.blockedPath ?? null,
        suggestions,
        default_to_no: options.defaultToNo === true,
        no_always: options.suppressAlwaysAllowRule === true || suggestions.length === 0,
        agent_id: options.agentID ?? null,
      };
      this.ask(request, resolve as (result: never) => void, options.signal, { behavior: "deny", message: "aborted" });
    });

  private readonly onElicitation: OnElicitation = (elicitation, options) =>
    new Promise((resolve) => {
      const request = blankRequest(options.requestId ?? randomUUID(), "elicitation", "mcp_elicitation", elicitation);
      request.title = elicitation.serverName;
      request.description = elicitation.message;
      this.ask(request, resolve as (result: never) => void, options.signal, { action: "cancel" });
    });

  private readonly onUserDialog: OnUserDialog = (dialog, options) =>
    new Promise((resolve) => {
      const request = blankRequest(options.requestId ?? randomUUID(), "dialog", dialog.dialogKind, dialog.payload);
      request.tool_use_id = dialog.toolUseID ?? null;
      this.ask(request, resolve as (result: never) => void, options.signal, { behavior: "cancelled" });
    });

  private ask(request: AgentUiRequest, resolve: (result: never) => void, signal: AbortSignal, onAbort: unknown): void {
    const entry: Pending = { request, resolve, selected: request.default_to_no ? -1 : 0, questionIndex: 0, answers: {} };
    if (entry.selected < 0) entry.selected = this.choices(entry).length - 1;
    this.pending.set(request.id, entry);
    signal.addEventListener("abort", () => {
      if (!this.pending.delete(request.id)) return;
      this.settle(entry, onAbort);
      this.emit("resolved", request.id, "abort");
      this.refresh();
    });
    this.emit("request", request);
    this.refresh();
  }

  private settle(entry: Pending, result: unknown): void {
    entry.resolve(result as never);
  }

  pendingKind(requestId: string): AgentUiRequest["kind"] | null {
    return this.pending.get(requestId)?.request.kind ?? null;
  }

  respond(requestId: string, result: unknown, by: "ui" | "api"): void {
    const entry = this.pending.get(requestId);
    if (!entry) throw new Error(`request ${requestId} not pending`);
    this.pending.delete(requestId);
    this.settle(entry, result);
    this.touch();
    this.emit("resolved", requestId, by);
    this.refresh();
  }

  private firstPending(): Pending | null {
    return this.pending.values().next().value ?? null;
  }

  private choices(entry: Pending): string[] {
    const { request } = entry;
    if (request.kind === "dialog" && request.tool_name === "refusal_fallback_prompt") {
      const payload = (request.payload ?? {}) as { fallbackModel?: unknown };
      return [`Switch to ${String(payload.fallbackModel ?? "fallback model")}`, "Stop"];
    }
    if (request.kind !== "permission") return ["Cancel"];
    if (request.tool_name === "AskUserQuestion") {
      const questions = (request.input.questions as { options: { label: string }[] }[] | undefined) ?? [];
      return (questions[entry.questionIndex]?.options ?? []).map((o) => o.label);
    }
    if (request.tool_name === "ExitPlanMode") return PLAN_CHOICES;
    return ["Yes", ...(request.no_always ? [] : ["Yes, and don't ask again"]), "No, and tell Claude what to do differently (esc)"];
  }

  private choose(entry: Pending, index: number): void {
    const { request } = entry;
    if (request.kind === "dialog" && request.tool_name === "refusal_fallback_prompt" && index === 0) {
      this.respond(request.id, { behavior: "completed", result: "retry_fallback" }, "api");
      return;
    }
    if (request.kind !== "permission") {
      this.reject(entry);
      return;
    }
    const choices = this.choices(entry);
    if (index < 0 || index >= choices.length) return;
    if (request.tool_name === "AskUserQuestion") {
      const questions = (request.input.questions as { question: string }[] | undefined) ?? [];
      entry.answers[questions[entry.questionIndex]!.question] = choices[index]!;
      if (entry.questionIndex + 1 < questions.length) {
        entry.questionIndex += 1;
        entry.selected = 0;
        this.emit("request", request);
        return;
      }
      this.respond(request.id, { behavior: "allow", updatedInput: { ...request.input, answers: entry.answers } }, "api");
      return;
    }
    if (request.tool_name === "ExitPlanMode") {
      if (index === 2) {
        this.respond(request.id, { behavior: "deny", message: REJECT_MESSAGE }, "api");
        return;
      }
      const mode: PermissionMode = index === 0 ? "acceptEdits" : "default";
      this.respond(request.id, { behavior: "allow", updatedInput: request.input, updatedPermissions: [{ type: "setMode", mode, destination: "session" }] }, "api");
      return;
    }
    if (index === choices.length - 1) {
      this.respond(request.id, { behavior: "deny", message: REJECT_MESSAGE, interrupt: true }, "api");
      return;
    }
    const always = index === 1 && !request.no_always;
    this.respond(request.id, always ? { behavior: "allow", updatedInput: request.input, updatedPermissions: request.suggestions as never } : { behavior: "allow", updatedInput: request.input }, "api");
  }

  private reject(entry: Pending): void {
    this.respond(entry.request.id, cancelResult(entry, REJECT_MESSAGE), "api");
  }

  setDraft(text: string, mode: "replace" | "append"): void {
    this.draft = mode === "append" ? this.draft + text : text;
    this.emit("draft", this.draft, "replace");
  }

  typeText(text: string): void {
    let i = 0;
    while (i < text.length) {
      if (text.startsWith(PASTE_START, i)) {
        const end = text.indexOf(PASTE_END, i + PASTE_START.length);
        const stop = end < 0 ? text.length : end;
        this.draft += text.slice(i + PASTE_START.length, stop);
        i = end < 0 ? text.length : end + PASTE_END.length;
        continue;
      }
      const sequence = TERMINAL_KEYS.find(([bytes]) => text.startsWith(bytes, i));
      if (sequence) {
        if (sequence[1]) this.pressKeys([sequence[1]]);
        i += sequence[0].length;
        continue;
      }
      const ch = text[i]!;
      i += 1;
      if (this.firstPending() && /^[1-9]$/.test(ch)) this.pressKeys([ch]);
      else if (this.trustRequired && /^[12]$/.test(ch)) this.pressKeys([ch]);
      else this.draft += ch;
    }
    this.emit("draft", this.draft, "replace");
  }

  pressKeys(keys: string[]): void {
    for (const raw of keys) {
      const key = normalizeKey(raw);
      if (this.trustRequired && this.onTrust) {
        if (key === "enter" || key === "1") this.onTrust(true);
        else if (key === "escape" || key === "ctrl+c" || key === "2") this.onTrust(false);
        continue;
      }
      const entry = this.firstPending();
      if (entry) {
        const count = this.choices(entry).length;
        if (key === "enter") this.choose(entry, entry.selected);
        else if (key === "escape" || key === "ctrl+c") this.reject(entry);
        else if (key === "up") entry.selected = (entry.selected + count - 1) % count;
        else if (key === "down" || key === "tab") entry.selected = (entry.selected + 1) % count;
        else if (/^[1-9]$/.test(key)) this.choose(entry, Number(key) - 1);
        continue;
      }
      if (key === "enter") {
        const text = this.draft;
        this.draft = "";
        this.emit("draft", "", "replace");
        if (text.length > 0) this.send(text, []);
      } else if (key === "escape") {
        if (this.running) void this.interrupt();
      } else if (key === "ctrl+c") {
        if (this.running) void this.interrupt();
        else this.setDraft("", "replace");
      } else if (key === "backspace") {
        this.setDraft(this.draft.slice(0, -1), "replace");
      } else if (key === "shift+tab") {
        const index = MODE_CYCLE.indexOf(this.permissionMode as PermissionMode);
        void this.setPermissionMode(MODE_CYCLE[(index + 1) % MODE_CYCLE.length]!);
      } else if (key.length === 1) {
        this.setDraft(key, "append");
      } else if (key === "space") {
        this.setDraft(" ", "append");
      }
    }
  }

  async interrupt(): Promise<void> {
    for (const entry of [...this.pending.values()]) this.reject(entry);
    if (!this.running) this.stopShells();
    if (!this.q || !this.running) return;
    this.stopAutoTodos();
    this.stopping = true;
    if (this.limit) this.limit = { ...this.limit, resume: false, unfinished: false };
    await this.q.interrupt();
  }

  async unqueue(only: string | null = null): Promise<{ texts: string[]; images: AgentUiImage[]; typed: boolean }> {
    const q = this.q as (Query & { cancelAsyncMessage(uuid: string): Promise<boolean> }) | null;
    const taken: Queued[] = [];
    for (const item of this.queued.filter(({ message }) => only === null || message.uuid === only)) {
      const fromTodos = this.fromTodos(item.message.uuid);
      if (q && !(await q.cancelAsyncMessage(item.message.uuid))) continue;
      if (!fromTodos) taken.push(item);
      this.takeQueued(item.message.uuid, false);
    }
    return { texts: taken.map((item) => item.text), images: taken.flatMap((item) => item.images), typed: taken.every((item) => item.message.origin?.kind === "human") };
  }

  async setModel(model: string | null): Promise<void> {
    await this.ready();
    await this.q!.setModel(model ?? undefined);
    this.model = model;
    this.config.launch.model = model;
    this.publishState();
  }

  async setEffort(effort: string | null): Promise<void> {
    await this.ready();
    await this.q!.applyFlagSettings({ effortLevel: effort as EffortLevel | null });
    this.effort = effort;
    this.config.launch.effort = effort;
    this.publishState();
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    await this.ready();
    const answer = await this.q!.setPermissionMode(mode);
    this.permissionMode = answer?.mode ?? mode;
    this.config.launch.permissionMode = this.permissionMode as PermissionMode;
    this.publishState();
  }

  async commands(): Promise<{ commands: unknown[]; models: unknown[] }> {
    await this.ready();
    const [commands, models] = await Promise.all([this.q!.supportedCommands(), this.q!.supportedModels()]);
    return { commands, models };
  }

  private async transcriptPoint(uuid: string): Promise<{ parent: string | null; compacted: boolean; content: SDKUserMessage["message"]["content"] } | undefined> {
    if (!this.sessionId) return undefined;
    const isSent = (entry: Record<string, any> | null) => entry?.uuid === uuid || (entry?.attachment?.type === "queued_command" && entry.attachment.source_uuid === uuid);
    try {
      return await TalkFile.read(transcriptPath(this.transcriptCwd, this.sessionId), async (talk) => {
        const line = await talk.lastWith(`uuid":"${uuid}"`, talk.size, (one) => isSent(entryIn(one)));
        if (!line) return undefined;
        const entry = entryIn(line)!;
        const boundary = await talk.lastWith('"subtype":"compact_boundary"', talk.size, (one) => entryIn(one)?.subtype === "compact_boundary", line.end);
        return { parent: (entry.parentUuid as string | null | undefined) ?? null, compacted: boundary !== null && boundary.start > line.start, content: entry.message?.content ?? entry.attachment?.prompt };
      });
    } catch {
      return undefined;
    }
  }

  async rewindInfo(userMessageUuid: string): Promise<{ can_restore_code: boolean; files_changed: string[]; insertions: number; deletions: number; error: string | null }> {
    await this.ready();
    const result = await this.q!.rewindFiles(userMessageUuid, { dryRun: true });
    const files = result.filesChanged ?? [];
    return { can_restore_code: result.canRewind && files.length > 0, files_changed: files, insertions: result.insertions ?? 0, deletions: result.deletions ?? 0, error: result.error ?? null };
  }

  async rewind(userMessageUuid: string, mode: "both" | "conversation" | "code" = "both", edited: { text: string; typed: boolean } | null = null): Promise<void> {
    if (mode === "code") {
      await this.ready();
      const result = await this.q!.rewindFiles(userMessageUuid);
      if (!result.canRewind) throw new Error(result.error ?? "files cannot be restored");
      return;
    }
    if (!this.sessionId) throw new Error("session has no id");
    const point = await this.transcriptPoint(userMessageUuid);
    if (!point) throw new Error(tr("agent.this_message_isnt_in_the_conversation"));
    const { parent, compacted, content } = point;
    const index = this.messages.findIndex((m) => (m.message as { uuid?: string }).uuid === userMessageUuid);
    if (index < 0 && !compacted) throw new Error(`message ${userMessageUuid} not found`);
    const copied = parent && compacted ? (await forkSession(this.sessionId, { dir: this.transcriptCwd, upToMessageId: parent, title: this.title })).sessionId : null;
    if (this.q && mode === "both") {
      try {
        await this.q.rewindFiles(userMessageUuid);
      } catch (err) {
        console.error(`agent ${this.paneId}: rewindFiles: ${(err as Error).message}`);
      }
    }
    if (copied) {
      const before = this.sessionId;
      await this.resumeSession(copied, false);
      this.carryTodos(before);
      this.afterRewind(content, edited);
      return;
    }
    const old = this.q;
    this.q = null;
    this.input?.close();
    old?.close();
    for (const [id, entry] of this.pending) {
      this.settle(entry, cancelResult(entry, "rewound"));
      this.emit("resolved", id, "abort");
    }
    this.pending.clear();
    this.running = false;
    this.ownTurn = false;
    this.dropQueued();
    this.helpers.stopAll();
    this.partial.clear();
    this.limit = null;
    if (index >= 0) this.messages.splice(index);
    this.plan.rebuild(this.messages.map((entry) => entry.message));
    this.rewindAt = parent;
    if (parent) {
      this.config = { ...this.config, launch: { ...this.config.launch, resume: this.sessionId, resumeAt: null, forkSession: false, continueLast: false, sessionId: null, prompt: null } };
      this.startSource = "resume";
      this.openQuery(parent);
    } else {
      this.config = { ...this.config, launch: { ...this.config.launch, resume: null, resumeAt: null, forkSession: false, continueLast: false, sessionId: null, prompt: null } };
      const before = this.sessionId;
      this.sessionId = randomUUID();
      this.carryTodos(before);
      this.messages.length = 0;
      this.loadedFrom = null;
      this.plan.clear();
      this.startSource = "startup";
      this.openQuery();
    }
    this.afterRewind(content, edited);
  }

  private afterRewind(content: SDKUserMessage["message"]["content"], edited: { text: string; typed: boolean } | null): void {
    const blocks = typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
    if (!edited) {
      this.setDraft(blocks.map((b) => (b.type === "text" ? b.text : "")).join(""), "replace");
      return;
    }
    const images = blocks.flatMap((b) => (b.type === "image" && b.source.type === "base64" ? [{ media_type: b.source.media_type, data: b.source.data }] : []));
    this.send(edited.text, images, null, null, edited.typed);
  }

  async files(queryText: string, limit: number): Promise<AgentUiFile[]> {
    const { cwd } = this.config;
    if (this.listed?.cwd !== cwd || Date.now() - this.listed.at > FILES_REUSE_MS) this.listed = { cwd, at: Date.now(), files: filesIn(cwd) };
    return await findFiles(this.listed.files, queryText, limit);
  }

  async control(op: string, args: unknown[]): Promise<unknown> {
    const shell = op === "stopTask" ? this.shells.find((item) => item.id === args[0]) : undefined;
    if (shell) return shell.stop();
    await this.ready();
    const method = (this.q as unknown as Record<string, unknown>)[op];
    if (typeof method !== "function") throw new Error(`unknown control ${op}`);
    return await (method as (...a: unknown[]) => Promise<unknown>).apply(this.q, args);
  }

  private cutStalled(): void {
    const cut: CutSession = { run: this.runState(), cause: "claude", gone: this.processGone(), unread: this.unread };
    this.queued = [];
    this.closeQuery("restarted");
    this.interrupted = cut.run;
    this.cut = cut;
  }

  async sessions(): Promise<unknown[]> {
    return await listSessions({ dir: this.config.cwd });
  }

  async resumeSession(sessionId: string, fork: boolean): Promise<void> {
    const same = sessionId === this.sessionId && !fork;
    if (same) {
      if (this.starting) {
        await this.starting;
        if (this.q && !this.error) return;
      }
      if (this.q && !this.initialized && this.error) this.cutStalled();
      if (this.cut) {
        await this.reopenCut(true);
        return;
      }
    }
    if (!same) {
      this.limit = null;
      await this.leaveRemote();
    }
    this.cut = null;
    this.closeQuery("session replaced");
    this.messages.length = 0;
    this.loadedFrom = null;
    this.partial.clear();
    this.plan.clear();
    this.helpers.clear();
    this.transcriptCwd = this.config.cwd;
    this.usageBase = { cost: 0, models: {} };
    this.lastResult = null;
    this.config = { ...this.config, launch: { ...this.config.launch, resume: sessionId, resumeAt: null, forkSession: fork, continueLast: false, sessionId: null, prompt: null, ...(same ? {} : { remote: this.config.remoteByDefault(this.config.cwd) }) } };
    this.assignIdentity();
    this.emit("todos", this.todoView());
    await this.start();
  }

  stop(): void {
    const q = this.q;
    if (!q) return;
    this.stopped = true;
    this.limit = null;
    const input = this.input;
    void this.leaveRemote().then(() => {
      input?.close();
      q.close();
    });
  }

  read(source: ReadSource, lines: number | null, _format: ReadFormat): { text: string; truncated: boolean } {
    const entry = this.firstPending();
    if (source === "detection") {
      const card = entry ? `${entry.request.kind}:${entry.request.tool_name}` : "none";
      return { text: `source: sdk\nstatus: ${this.status}\ncard: ${card}`, truncated: false };
    }
    const prompt: PromptView | null = entry ? { request: entry.request, choices: this.choices(entry), selected: entry.selected, questionIndex: entry.questionIndex } : null;
    if (this.trustRequired) {
      const trust = [
        "",
        " Accessing workspace:",
        "",
        ` ${this.config.cwd}`,
        "",
        " Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team).",
        "",
        " ❯ 1. Yes, I trust this folder",
        "   2. No, exit",
      ];
      return { text: trust.slice(-(source === "visible" ? VISIBLE_LINES : Math.min(lines ?? RECENT_LINES, MAX_READ_LINES))).join("\n"), truncated: false };
    }
    const screen = renderScreen({ messages: this.messages, prompt, status: this.status, draft: this.draft, queued: this.queued.map((q) => q.text), error: this.error });
    const count = source === "visible" ? VISIBLE_LINES : Math.min(lines ?? RECENT_LINES, MAX_READ_LINES);
    const shown = screen.slice(-count);
    return { text: shown.join("\n"), truncated: shown.length < screen.length };
  }

  close(): void {
    this.keepRules({ ...this.rules, hooked: null });
    this.shut();
  }

  private shut(): void {
    this.closed = true;
    this.visits.close();
    this.lifetime.abort();
    const q = this.q;
    this.q = null;
    this.input?.close();
    q?.close();
    for (const [, entry] of this.pending) this.settle(entry, cancelResult(entry, "pane closed"));
    this.pending.clear();
  }

  private stopShells(): void {
    for (const shell of this.shells) if (shell.endedAt === null) shell.stop();
  }

  discard(): void {
    this.stopShells();
    if (!this.q || !this.remote.active) {
      this.close();
      return;
    }
    this.closed = true;
    this.removeAllListeners();
    void this.leaveRemote().then(() => this.close());
  }

  get processId(): number | null {
    return this.process?.pid ?? this.childPid;
  }

  terminate(): void {
    this.stopShells();
    this.close();
    this.process?.kill("SIGTERM");
  }

  detach(): void {
    this.process?.detach();
    this.shut();
  }

  get isClosed(): boolean {
    return this.closed;
  }
}

interface TalkBlock {
  type?: string;
  id?: string;
  text?: string;
  input?: { prompt?: unknown };
}

interface TalkMessage {
  type?: string;
  parent_tool_use_id?: string | null;
  isSynthetic?: boolean;
  message?: { content?: string | TalkBlock[] };
}

function blocksOf(message: TalkMessage | undefined): TalkBlock[] {
  const content = message?.message?.content;
  return Array.isArray(content) ? content : [];
}

function textIn(message: TalkMessage): string {
  const content = message.message?.content;
  return typeof content === "string" ? content : blocksOf(message).filter((block) => block.type === "text").map((block) => block.text ?? "").join("\n");
}

function hookedBy(process: HeldProcess): string {
  return `${process.pid} UserPromptSubmit:rules PostToolUse:notes PreToolUse:refusals`;
}

function addUsage(
  a: { cost: number; models: Record<string, Record<string, number>> },
  b: { cost: number; models: Record<string, Record<string, number>> },
): { cost: number; models: Record<string, Record<string, number>> } {
  const models: Record<string, Record<string, number>> = {};
  for (const source of [a.models, b.models]) {
    for (const [model, usage] of Object.entries(source)) {
      const target = (models[model] ??= {});
      for (const [key, value] of Object.entries(usage)) if (typeof value === "number") target[key] = (target[key] ?? 0) + value;
    }
  }
  return { cost: a.cost + b.cost, models };
}

function blankRequest(id: string, kind: AgentUiRequest["kind"], toolName: string, payload: unknown): AgentUiRequest {
  return {
    id,
    kind,
    payload,
    tool_name: toolName,
    tool_use_id: null,
    input: {},
    title: null,
    display_name: null,
    description: null,
    decision_reason: null,
    blocked_path: null,
    suggestions: [],
    default_to_no: false,
    no_always: true,
    agent_id: null,
  };
}

function cancelResult(entry: Pending, message: string): unknown {
  if (entry.request.kind === "elicitation") return { action: "cancel" };
  if (entry.request.kind === "dialog") return { behavior: "cancelled" };
  return { behavior: "deny", message, interrupt: true };
}

export async function findFiles(listed: Promise<AgentUiFile[]>, queryText: string, limit: number): Promise<AgentUiFile[]> {
  const [all, downloads] = await Promise.all([listed, recentDownloads(join(homedir(), "Downloads"), queryText)]);
  const needle = queryText.toLowerCase();
  const matched = needle.length === 0 ? [...all] : all.filter((f) => f.path.toLowerCase().includes(needle));
  matched.sort((a, b) => score(a.path, needle) - score(b.path, needle) || a.path.length - b.path.length);
  return [...downloads, ...matched].slice(0, limit);
}

export async function filesIn(cwd: string): Promise<AgentUiFile[]> {
  return withFolders(await listFiles(cwd));
}

function score(path: string, needle: string): number {
  if (needle.length === 0) return 0;
  const base = path.replace(/\/$/, "").split("/").pop()!.toLowerCase();
  if (base.startsWith(needle)) return 0;
  if (base.includes(needle)) return 1;
  return 2;
}

export async function recentDownloads(folder: string, queryText: string): Promise<AgentUiFile[]> {
  const needle = queryText.normalize("NFC").toLowerCase();
  const names = (await readdir(folder).catch(() => [] as string[])).filter((name) => !name.startsWith(".") && !/\.(crdownload|download|part)$/.test(name) && name.normalize("NFC").toLowerCase().includes(needle));
  const files = await Promise.all(
    names.map(async (name) => {
      const info = await stat(join(folder, name)).catch(() => null);
      return info?.isFile() ? [{ path: join(folder, name).normalize("NFC"), kind: "file" as const, downloaded_at: Math.max(info.mtimeMs, info.birthtimeMs) }] : [];
    }),
  );
  return files
    .flat()
    .filter((file) => needle.length > 0 || Date.now() - file.downloaded_at < DOWNLOAD_DAYS_MS)
    .sort((a, b) => b.downloaded_at - a.downloaded_at)
    .slice(0, DOWNLOADS_SHOWN);
}

function withFolders(paths: string[]): AgentUiFile[] {
  const dirs = new Set<string>();
  for (const path of paths) {
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      const dir = path.slice(0, at + 1);
      if (dirs.has(dir)) break;
      dirs.add(dir);
    }
  }
  return [...[...dirs].map((path) => ({ path, kind: "dir" as const })), ...paths.map((path) => ({ path, kind: "file" as const }))];
}

function listFiles(cwd: string): Promise<string[]> {
  return new Promise((resolve) => {
    const topLevel = () =>
      void readdir(cwd, { withFileTypes: true })
        .then((entries) => resolve(entries.filter((e) => !e.name.startsWith(".")).map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).filter((p) => !p.endsWith("/"))))
        .catch(() => resolve([]));
    if (!hasTool("git")) return topLevel();
    execFile("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      const tracked = err ? [] : stdout.split("\n").filter((l) => l.length > 0);
      if (tracked.length > 0) resolve(tracked);
      else topLevel();
    });
  });
}

export function normalizeKey(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/^c-/, "ctrl+").replace(/^s-/, "shift+");
  switch (key) {
    case "return":
    case "enter":
    case "ctrl+m":
    case "kpenter":
      return "enter";
    case "esc":
    case "escape":
    case "ctrl+[":
      return "escape";
    case "bspace":
    case "backspace":
    case "bs":
      return "backspace";
    case "btab":
    case "backtab":
    case "shift+tab":
      return "shift+tab";
    default:
      return key;
  }
}
