import { formatDate, tr } from "@handler/shared/i18n";
import { AGENT_UI_EVENTS, AGENT_UI_METHODS, agentDisplayName, type AgentUiEarlierResult, type AgentUiHistoryResult, type AgentUiImage, type AgentUiRequest, type AgentUiState, type AgentUiUnqueuedResult, type EventEnvelope } from "@handler/shared";
import { EarlierTalk } from "@handler/shared/talk/earlier";
import { limitName, waitingText } from "@handler/shared/talk/limits";
import { Pictures } from "@handler/shared/talk/pictures";
import { Transcript, type Item } from "@handler/shared/talk/transcript";
import { Album, type Look } from "../pictures/album.js";
import { Ask, askFor, sdkAsk, trustAsk, type Links } from "./ask.js";

type Json = Record<string, any>;
type Call = (method: string, params?: Json) => Promise<Json>;

export interface SlashCommand {
  name: string;
  description: string;
  argumentHint: string;
}

export interface PickRow {
  label: string;
  detail?: string;
  value: string;
}

function dayAndTime(at: number): string {
  return formatDate(at, { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export interface TalkLook {
  keeps(): boolean;
  look(): Look | null;
}

const NO_LOOK: TalkLook = { keeps: () => false, look: () => null };

const MODES = ["default", "acceptEdits", "plan", "auto"];
const MODE_KEYS = {
  default: "chat.ask_before_edits",
  acceptEdits: "chat.accept_edits",
  plan: "chat.plan_mode",
  auto: "chat.auto_mode",
  bypassPermissions: "chat.bypass_permissions",
  dontAsk: "chat.deny_if_approval_is_needed",
} as const;

function shortModel(model: string | null): string {
  const match = /claude-([a-z]+)-(\d+)-(\d+)/.exec(model ?? "");
  return match ? `${match[1]![0]!.toUpperCase()}${match[1]!.slice(1)} ${match[2]}.${match[3]}` : (model ?? "");
}

const isSent = (item: Item) => item.kind === "user";

export class Talk {
  readonly album: Album;
  readonly transcript: Transcript;
  state: AgentUiState | null = null;
  requests: AgentUiRequest[] = [];
  commands: SlashCommand[] = [];
  models: Json[] = [];
  history: string[] = [];
  limits: Record<string, { used_percentage: number; resets_at: number | null }> = {};
  loaded = false;
  ask: Ask | null = null;
  toast: { text: string; until: number } | null = null;
  openingDraft: string | null = null;
  private askId: string | null = null;
  private earlier: EarlierTalk;
  private pending: EventEnvelope[] = [];
  private loads = 0;
  private closed = false;

  constructor(
    readonly paneId: string,
    private readonly request: Call,
    private readonly changed: () => void,
    private readonly link: Links = { opens: false, open: () => undefined },
    look: TalkLook = NO_LOOK,
  ) {
    this.album = new Album(() => look.look(), (params) => this.call(AGENT_UI_METHODS.image, params) as unknown as Promise<AgentUiImage>, changed);
    this.transcript = new Transcript("", new Pictures((type, data) => (look.keeps() ? this.album.hold(type, data) : ""), this.album.drop));
    this.earlier = new EarlierTalk(this.source, false);
    void this.load();
  }

  private readonly source = {
    ask: (params: Json) => this.call(AGENT_UI_METHODS.earlier, { ...params, pictures: "later" }) as unknown as Promise<AgentUiEarlierResult>,
    prepend: (messages: Json[]) => {
      const items = this.transcript.prepend(messages);
      return { items: items.length, sent: items.filter(isSent).length };
    },
    shown: () => this.changed(),
  };

  call(method: string, params: Json = {}): Promise<Json> {
    return this.request(method, { pane_id: this.paneId, ...params });
  }

  private readonly fail = (error: unknown) => {
    this.transcript.notice = { text: error instanceof Error ? error.message : String(error), level: "error", until: Date.now() + 15_000 };
    this.changed();
  };

  tell(text: string): void {
    this.toast = { text, until: Date.now() + 3_000 };
    setTimeout(this.changed, 3_050).unref();
    this.changed();
  }

  get cwd(): string | null {
    return this.state?.cwd ?? this.transcript.info.cwd ?? null;
  }

  get busy(): boolean {
    return this.state?.status === "working" || this.state?.status === "blocked";
  }

  get other(): boolean {
    return !!this.state?.agent && this.state.agent !== "claude";
  }

  get agentName(): string {
    return agentDisplayName(this.state?.agent);
  }

  get more(): boolean {
    return this.earlier.more;
  }

  async load(): Promise<void> {
    const turn = ++this.loads;
    this.loaded = false;
    this.album.retry();
    try {
      const history = (await this.call(AGENT_UI_METHODS.history, { pictures: "later" })) as unknown as AgentUiHistoryResult;
      if (turn !== this.loads || this.closed) return;
      this.earlier.close();
      this.earlier = new EarlierTalk(this.source, (history.messages as { message: Json }[]).some(({ message }) => (message.type === "system" && !message.subtype) || message.isCompactSummary));
      this.state = history.state;
      this.transcript.refill(() => {
        for (const entry of history.messages) this.transcript.apply(entry.message as Json, entry.seq, true);
        for (const message of history.partial ?? []) this.transcript.apply(message);
        this.transcript.lastSeq = Math.max(this.transcript.lastSeq, history.seq ?? 0);
        if (!this.busy) this.transcript.totals.turnStartedAt = null;
      });
      this.requests = [...(history.requests ?? [])];
      this.openingDraft = history.opening_draft;
      this.history = this.transcript.userMessages.map(({ text }) => text);
    } catch (error) {
      if (turn !== this.loads) return;
      this.fail(error);
    }
    this.loaded = true;
    const waiting = this.pending;
    this.pending = [];
    for (const event of waiting) this.take(event);
    this.syncAsk();
    this.changed();
    void this.details();
  }

  private async details(): Promise<void> {
    const earlier = this.earlier;
    void this.loadCommands();
    void this.loadLimits();
    void this.call(AGENT_UI_METHODS.inputHistory, { limit: 200 }).then(
      ({ entries }) => {
        if (Array.isArray(entries) && entries.length > 0) this.history = (entries as { display: string }[]).map(({ display }) => display);
      },
      () => undefined,
    );
    await earlier.head();
    while (!this.closed && earlier === this.earlier && !this.transcript.items.some(isSent) && (await earlier.page()));
  }

  private async loadCommands(): Promise<void> {
    if (this.state?.trust_required) return;
    try {
      const { commands, models } = await this.call(AGENT_UI_METHODS.commands);
      this.commands = commands ?? [];
      this.models = models ?? [];
    } catch {
      this.commands = this.transcript.info.slashCommands.map((name) => ({ name, description: "", argumentHint: "" }));
    }
    this.changed();
  }

  async loadLimits(): Promise<void> {
    try {
      this.limits = ((await this.call(AGENT_UI_METHODS.rateLimits)).windows ?? {}) as Talk["limits"];
      this.changed();
    } catch {
      this.limits = {};
    }
  }

  readUp(): void {
    if (this.earlier.more) void this.earlier.page().then(this.changed);
  }

  event(event: EventEnvelope): void {
    if (!this.loaded) this.pending.push(event);
    else this.take(event);
  }

  private take({ event, data }: EventEnvelope): void {
    switch (event) {
      case AGENT_UI_EVENTS.message: {
        const reset = (data.message as Json)?.type === "conversation_reset";
        this.transcript.apply(data.message as Json, data.seq as number);
        if ((data.message as Json)?.type === "result") void this.loadLimits();
        if (this.transcript.commandsChanged) {
          this.commands = this.transcript.commandsChanged as SlashCommand[];
          this.transcript.commandsChanged = null;
        }
        if (reset) this.earlier.close();
        break;
      }
      case AGENT_UI_EVENTS.request:
        this.requests = [...this.requests.filter(({ id }) => id !== (data.request as AgentUiRequest).id), data.request as AgentUiRequest];
        break;
      case AGENT_UI_EVENTS.requestResolved:
        this.requests = this.requests.filter(({ id }) => id !== data.request_id);
        break;
      case AGENT_UI_EVENTS.state: {
        const before = this.state;
        this.state = data.state as AgentUiState;
        if (before && (before.session_id !== this.state.session_id || (before.status === "starting" && this.state.status !== "starting"))) void this.load();
        else if (before?.trust_required && !this.state.trust_required) void this.loadCommands();
        break;
      }
    }
    this.syncAsk();
    this.changed();
  }

  private syncAsk(): void {
    const { state } = this;
    const request = this.requests[0];
    const id = state?.needs_sdk ? "sdk" : state?.trust_required ? "trust" : (request?.id ?? null);
    if (id === this.askId) return;
    this.askId = id;
    if (id === null) this.ask = null;
    else if (state?.needs_sdk) {
      this.ask = sdkAsk(state.error ?? "", {
        install: () => this.call("claude_sdk.install"),
        terms: () => void this.call("claude_sdk.status").then(({ terms }) => this.link.open(String(terms)), this.fail),
        changed: this.changed,
      });
    } else if (state?.trust_required) {
      this.ask = trustAsk(state.cwd, (accept) => {
        this.ask = null;
        void this.call(AGENT_UI_METHODS.trust, { accept }).catch(this.fail);
      });
    } else {
      this.ask = askFor(request!, {
        cwd: this.cwd,
        respond: (result) => {
          this.requests = this.requests.filter((each) => each.id !== request!.id);
          this.syncAsk();
          this.changed();
          void this.call(AGENT_UI_METHODS.respond, { request_id: request!.id, result }).catch(this.fail);
        },
        link: this.link,
        startPlan: (plan) => {
          void (async () => {
            await this.call(AGENT_UI_METHODS.setPermissionMode, { mode: "acceptEdits" });
            await this.call(AGENT_UI_METHODS.send, { text: "/clear", images: [], typed: true });
            await this.call(AGENT_UI_METHODS.send, { text: `Implement the following plan:\n\n${plan}`, images: [] });
          })().catch(this.fail);
        },
      });
    }
  }

  send(text: string, now = false, back: (text: string) => void = () => undefined, images: AgentUiImage[] = []): void {
    if (text) this.history = [...this.history.filter((each) => each !== text), text];
    void this.call(AGENT_UI_METHODS.send, { text, images, typed: true, ...(now && this.busy ? { priority: "now" } : {}) }).catch((error: unknown) => {
      back(text);
      this.fail(error);
    });
  }

  interrupt(): string | null {
    const text = this.busy ? this.transcript.unansweredText() : null;
    void this.call(AGENT_UI_METHODS.interrupt).catch(this.fail);
    return text;
  }

  async unqueue(): Promise<{ text: string; images: AgentUiImage[] }> {
    const result = (await this.call(AGENT_UI_METHODS.unqueue).catch((error: unknown) => {
      this.fail(error);
      return { texts: [], images: [] };
    })) as unknown as AgentUiUnqueuedResult;
    return { text: result.texts.join("\n"), images: result.images ?? [] };
  }

  reopen(): void {
    void this.call(AGENT_UI_METHODS.resume, { session_id: this.state?.session_id ?? null }).then(() => this.load(), this.fail);
  }

  close(): void {
    void this.call(AGENT_UI_METHODS.close).catch(this.fail);
  }

  get mode(): string {
    return this.state?.permission_mode ?? this.transcript.info.permissionMode ?? "default";
  }

  modeRows(): PickRow[] {
    if (this.other) return (this.state?.modes ?? []).map(({ id, name, description }) => ({ label: name, detail: description ?? "", value: id }));
    const known = MODES.includes(this.mode) ? MODES : [...MODES, this.mode];
    return known.map((mode) => ({ label: this.modeText(mode), value: mode }));
  }

  modeText(mode = this.mode): string {
    if (this.other) return this.state?.modes?.find(({ id }) => id === mode)?.name ?? "";
    const key = MODE_KEYS[mode as keyof typeof MODE_KEYS];
    return key ? tr(key) : mode;
  }

  setMode(mode: string): void {
    if (this.state) this.state = { ...this.state, permission_mode: mode };
    this.changed();
    void this.call(AGENT_UI_METHODS.setPermissionMode, { mode }).catch(this.fail);
  }

  cycleMode(): void {
    const rows = this.modeRows();
    if (rows.length > 0) this.setMode(rows[(rows.findIndex(({ value }) => value === this.mode) + 1) % rows.length]!.value);
  }

  get model(): string {
    return [shortModel(this.state?.model ?? this.transcript.info.model), this.state?.effort].filter(Boolean).join(" ");
  }

  modelRows(): PickRow[] {
    return this.models.map((model) => ({ label: String(model.displayName ?? model.value), detail: String(model.description ?? ""), value: String(model.value) }));
  }

  setModel(model: string): void {
    void this.call(AGENT_UI_METHODS.setModel, { model }).then(() => this.tell(tr("chat.model_changed_to", { value: model })), this.fail);
  }

  effortRows(): PickRow[] {
    return (this.other ? (this.state?.efforts ?? []) : ["low", "medium", "high", "xhigh", "max"]).map((value) => ({ label: value, value }));
  }

  setEffort(effort: string): void {
    void this.call(AGENT_UI_METHODS.setEffort, { effort }).then(() => this.tell(tr("chat.effort_changed_to", { value: effort })), this.fail);
  }

  async sessions(): Promise<PickRow[]> {
    const { sessions } = await this.call(AGENT_UI_METHODS.sessions);
    const latest = ((sessions ?? []) as Json[]).slice().sort((a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0));
    return latest.map((session) => ({
      label: String(session.customTitle ?? session.summary ?? session.firstPrompt ?? session.sessionId ?? session.session_id ?? "").replace(/\s+/g, " ").slice(0, 160),
      detail: [session.lastModified ? dayAndTime(session.lastModified) : "", session.gitBranch].filter(Boolean).join(" · "),
      value: String(session.sessionId ?? session.session_id ?? session.id),
    }));
  }

  resume(sessionId: string): void {
    void this.call(AGENT_UI_METHODS.resume, { session_id: sessionId, fork_session: false }).then(() => this.load(), this.fail);
  }

  get contextLeft(): number | null {
    const { contextWindow, contextTokens } = this.transcript.totals;
    return contextWindow && contextTokens ? Math.max(0, Math.round(100 - (contextTokens / contextWindow) * 100)) : null;
  }

  usageParts(): string[] {
    const short: Record<string, string> = { five_hour: "5h", seven_day: "7d" };
    return Object.entries(short).flatMap(([kind, name]) => (this.limits[kind] ? [`${name} ${Math.round(this.limits[kind].used_percentage)}%`] : []));
  }

  usageRows(): PickRow[] {
    const left = this.contextLeft;
    return [
      ...(left === null ? [] : [{ label: tr("chat.of_context_left", { left }), value: "context" }]),
      ...Object.entries(this.limits).map(([kind, { used_percentage: used, resets_at: at }]) => ({ label: `${limitName(kind)} ${Math.round(used)}%`, detail: at ? dayAndTime(at * 1000) : "", value: kind })),
    ];
  }

  get problem(): string | null {
    const { state } = this;
    return state?.error && !state.needs_sdk && !state.trust_required ? state.error : null;
  }

  get items(): Item[] {
    const { items } = this.transcript;
    const { problem } = this;
    return problem ? [...items, { kind: "system", id: `problem:${problem}`, rev: 0, uuid: null, level: "error", text: problem } as Item] : items;
  }

  statusText(): string {
    const { state } = this;
    if (!state || state.needs_sdk) return "";
    if (state.limit) return waitingText(state.limit);
    if (state.status === "exited") return tr("tui.session_ended");
    if (state.status === "starting") return tr("tui.session_starting");
    if (this.transcript.compacting) return tr("tui.compacting");
    return "";
  }

  dispose(): void {
    this.closed = true;
    this.earlier.close();
    this.transcript.dispose();
    this.album.close();
  }
}
