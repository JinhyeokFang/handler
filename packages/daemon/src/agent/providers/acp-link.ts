import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { tr, type MessageKey } from "@handler/shared/i18n";
import { HANDLER_VERSION, PERCENT_WINDOW, type AgentUiImage } from "@handler/shared";
import { extrasFor, type AcpExtra } from "./acp-extras.js";
import { bare, mergeCall, resultOf, shownTools } from "./acp-tools.js";
import { isAside, rememberAside } from "./asides.js";
import { LoginNeeded, type AgentLink, type AskAnswer, type AskChoice, type AskChoiceKind, type LinkChoice, type LinkConfig, type LinkHelper, type LinkHost, type LinkInfo, type LinkModel, type LinkStart, type LinkWriter, type McpSeat, type PromptSpot, type RewindSeat, type SavedTalk, type TurnEnd } from "./link.js";
import { mentioned } from "./mentions.js";
import { METHOD_NOT_FOUND, RpcError, RpcProcess } from "./rpc.js";

type Json = Record<string, any>;

const PROTOCOL_VERSION = 1;
const AUTH_REQUIRED = -32000;
const SAVED_PAGES = 5;
const CHOICE_KINDS: Record<string, AskChoiceKind> = { allow_once: "allow", allow_always: "allow_always", reject_once: "deny", reject_always: "deny" };
const STOP_REASONS: Record<string, MessageKey> = {
  max_tokens: "agent.stopped_at_length_limit",
  max_turn_requests: "agent.stopped_at_request_limit",
  refusal: "agent.refused",
};

const STEERED = new Set(["injected", "queued", "startedNewTurn"]);
const GROK_INTERJECTION = "interjection";
const PLAN_MODE = /(?:^|[^a-z])plan(?:ner)?$/i;
const PLAN_ASK = /\bplan approval\b/i;
const PLAN_FILE = /(?:\/|[A-Za-z]:\\).*\.md$/;
const COMPACT = new Set(["compact", "compress"]);
const OPENCODE_CHILD = "opencode/child-session";

interface Scope {
  writer: LinkWriter;
  prefix: string;
  calls: Map<string, Json>;
  finished: Set<string>;
}

interface Child {
  scope: Scope;
  helper: LinkHelper;
  card: string;
  own: boolean;
}

interface Aside {
  text: string;
}

export function planModeOf(modes: LinkChoice[]): string | null {
  return modes.find(({ id, name }) => PLAN_MODE.test(id) || PLAN_MODE.test(name))?.id ?? null;
}

interface Setting {
  id: string;
  current: string | null;
  options: LinkChoice[];
}

function settingOf(options: Json[] | null | undefined, category: string): Setting | null {
  const found = (options ?? []).find((option) => option.category === category && option.type === "select");
  if (!found) return null;
  const flat = ((found.options ?? []) as Json[]).flatMap((option) => (Array.isArray(option.options) ? (option.options as Json[]) : [option]));
  return { id: String(found.id), current: found.currentValue ?? null, options: flat.map((option) => ({ id: String(option.value), name: String(option.name ?? option.value), description: option.description ?? null })) };
}

function promptBlocks(text: string, images: AgentUiImage[], cwd: string): Json[] {
  const files = mentioned(text, cwd).map((path) => ({ type: "resource_link", uri: pathToFileURL(path).href, name: basename(path) }));
  return [...images.map(({ media_type, data }) => ({ type: "image", mimeType: media_type, data })), ...(text ? [{ type: "text", text }] : []), ...files];
}

function textsOf(content: unknown): string {
  return resultOf({ content: (content ?? []) as Json[] }).flatMap((part) => part.text ?? []).join("\n");
}

function planOf(call: Json): string {
  const written = textsOf(call.content);
  const path = String(call.locations?.[0]?.path ?? call.rawInput?.plan_path ?? call.rawInput?.planPath ?? PLAN_FILE.exec(String(call.title ?? ""))?.[0] ?? "");
  return written || (path.endsWith(".md") && existsSync(path) ? readFileSync(path, "utf8") : String(call.rawInput?.plan ?? ""));
}

export class AcpLink implements AgentLink {
  private rpc: RpcProcess | null = null;
  private sessionId: string | null = null;
  private capabilities: Json = {};
  private authMethods: Json[] = [];
  private replaying = false;
  private compactions = 0;
  private turning = false;
  private stopping = false;
  private readonly main: Scope;
  private readonly children = new Map<string, Child>();
  private readonly asides = new Map<string, Aside>();
  private folders: string[] = [];
  private rules: string | null = null;
  takesRules = false;
  sessions?: () => Promise<SavedTalk[]>;
  fork?: () => Promise<string>;
  steer?: (text: string, images: AgentUiImage[]) => Promise<boolean>;
  compact?: () => Promise<TurnEnd>;
  aside?: (question: string, withTalk: boolean) => Promise<string>;
  addFolder?: (folders: string[]) => Promise<void>;
  forkAt?: (uuid: string, spot: PromptSpot | null) => Promise<string | null>;
  rewind?: RewindSeat;
  mcp?: McpSeat;
  stopTask?: (id: string) => Promise<void>;
  private extra: AcpExtra = {};
  private modelSetting: string | null = null;
  private effortSetting: string | null = null;
  private modeSetting: string | null = null;
  private efforts: string[] = [];
  private modelChoices: LinkChoice[] = [];

  constructor(
    private readonly config: LinkConfig,
    private readonly host: LinkHost,
  ) {
    this.main = { writer: host.writer, prefix: "", calls: new Map(), finished: new Set() };
  }

  get pid(): number | null {
    return this.rpc?.pid ?? null;
  }

  async start({ resume, model, effort, mode, rules = null, folders = [] }: LinkStart): Promise<void> {
    this.rules = rules;
    this.folders = folders;
    this.rpc = new RpcProcess(
      { command: this.config.command, args: this.config.args, cwd: this.config.cwd, env: this.config.env, marked: true },
      { notified: (method, params) => this.notified(method, params), asked: (method, params) => this.asked(method, params), broken: (error) => this.host.broken(error), exited: (reason) => this.host.exited(reason) },
    );
    const hello = await this.rpc.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: "handler", title: "Handler", version: HANDLER_VERSION },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, session: { notices: {}, compaction: {} }, subagents: {}, auth: { terminal: true }, elicitation: { form: {}, url: {} } },
    });
    if (Number(hello.protocolVersion) !== PROTOCOL_VERSION) throw new Error(tr("agent.unknown_protocol", { agent: this.config.name, version: Number(hello.protocolVersion) }));
    this.capabilities = hello.agentCapabilities ?? {};
    this.authMethods = hello.authMethods ?? [];
    this.takeSeats(hello);
    await this.signedIn(() => this.openSession(resume));
    if (model) await this.setModel(model).catch((err: Error) => this.host.writer.notice("warning", err.message));
    if (effort) await this.setEffort(effort).catch(() => undefined);
    if (mode) await this.setMode(mode).catch(() => undefined);
  }

  private can(name: string): boolean {
    return !!this.capabilities.sessionCapabilities?.[name];
  }

  private takeSeats(hello: Json): void {
    this.takesRules = this.can("systemPrompt");
    if (this.can("list") && this.capabilities.loadSession) this.sessions = () => this.listSessions();
    if (this.can("fork") && this.capabilities.loadSession) this.fork = () => this.forkSession();
    if (this.can("fork")) this.aside = (question, withTalk) => this.askAside(question, withTalk);
    if (this.can("additionalDirectories") && this.can("resume")) this.addFolder = (folders) => this.useFolders(folders);
    if (hello._meta?.steering?.supported === true) this.steer = (text, images) => this.inject(text, images);
    this.extra = extrasFor(this.config.agent, {
      cwd: this.config.cwd,
      name: this.config.name,
      request: (method, params) => this.rpc!.request(method, params),
      sessionId: () => this.sessionId!,
      working: () => this.turning && !this.stopping,
      blocks: (text, images) => promptBlocks(text, images, this.config.cwd),
      tasks: (tasks) => this.host.tasks(tasks),
      compacted: () => this.host.writer.compacted(false),
      refused: (error) => this.host.writer.notice("warning", tr("agent.message_refused", { agent: this.config.name, error: error.message })),
    }, hello);
    const { steer, compact, fork, forkAt, rewind, aside, mcp, stopTask } = this.extra;
    for (const [name, seat] of Object.entries({ steer, compact, fork, forkAt, rewind, aside, mcp, stopTask })) if (seat) Object.assign(this, { [name]: seat });
  }

  private async inject(text: string, images: AgentUiImage[]): Promise<boolean> {
    if (!this.turning || this.stopping) return false;
    const answer = await this.rpc!.request("_session/steering", { sessionId: this.sessionId, prompt: promptBlocks(text, images, this.config.cwd) }).catch((): Json => ({}));
    return STEERED.has(String(answer.outcome));
  }

  private place(): Json {
    return {
      cwd: this.config.cwd,
      mcpServers: [],
      ...(this.folders.length > 0 && this.can("additionalDirectories") ? { additionalDirectories: this.folders } : {}),
      ...(this.rules && this.takesRules ? { systemPrompt: { mode: "append", content: [{ type: "text", text: this.rules }] } } : {}),
    };
  }

  private async forkSession(): Promise<string> {
    const { sessionId } = await this.rpc!.request("session/fork", { sessionId: this.sessionId, ...this.place() });
    if (this.can("close")) await this.rpc!.request("session/close", { sessionId }).catch(() => undefined);
    return String(sessionId);
  }

  private async useFolders(folders: string[]): Promise<void> {
    this.folders = folders;
    this.settings(await this.rpc!.request("session/resume", { sessionId: this.sessionId, ...this.place() }));
  }

  private async askAside(question: string, withTalk: boolean): Promise<string> {
    const opened = await this.rpc!.request(withTalk ? "session/fork" : "session/new", { ...(withTalk ? { sessionId: this.sessionId } : {}), ...this.place() });
    const sessionId = String(opened.sessionId);
    const aside: Aside = { text: "" };
    this.asides.set(sessionId, aside);
    if (!this.can("delete")) rememberAside(sessionId);
    try {
      await this.rpc!.request("session/prompt", { sessionId, prompt: [{ type: "text", text: question }] });
      return aside.text.trim();
    } finally {
      const end = this.can("delete") ? "session/delete" : this.can("close") ? "session/close" : null;
      if (end) await this.rpc?.request(end, { sessionId }).catch(() => undefined);
      this.asides.delete(sessionId);
    }
  }

  async send(text: string, images: AgentUiImage[]): Promise<TurnEnd> {
    this.turning = true;
    this.stopping = false;
    this.host.writer.begin();
    try {
      const { stopReason } = await this.signedIn(() => this.rpc!.request("session/prompt", { sessionId: this.sessionId, prompt: promptBlocks(text, images, this.config.cwd) }));
      if (stopReason === "cancelled") return { status: "interrupted", error: null };
      return STOP_REASONS[stopReason] ? { status: "failed", error: tr(STOP_REASONS[stopReason]!) } : { status: "done", error: null };
    } catch (err) {
      if (this.stopping) return { status: "interrupted", error: null };
      return { status: "failed", error: (err as Error).message };
    } finally {
      this.turning = false;
      this.host.compacting(false);
      this.extra.turnEnded?.();
    }
  }

  async interrupt(): Promise<void> {
    this.stopping = true;
    this.rpc?.notify("session/cancel", { sessionId: this.sessionId });
  }

  async reset(): Promise<void> {
    const before = this.sessionId;
    await this.signedIn(() => this.openSession(null));
    if (before && this.capabilities.sessionCapabilities?.close) this.rpc!.request("session/close", { sessionId: before }).catch(() => undefined);
  }

  async setModel(model: string): Promise<void> {
    if (this.modelSetting) return await this.configure(this.modelSetting, model);
    if (this.modelChoices.length === 0) throw new Error(tr("agent.model_cant_change", { agent: this.config.name }));
    await this.rpc!.request("session/set_model", { sessionId: this.sessionId, modelId: model });
    this.usesModel(model);
  }

  async setEffort(effort: string): Promise<void> {
    if (this.effortSetting) await this.configure(this.effortSetting, effort);
  }

  async setMode(mode: string): Promise<void> {
    if (this.modeSetting) return await this.configure(this.modeSetting, mode);
    await this.rpc!.request("session/set_mode", { sessionId: this.sessionId, modeId: mode });
    this.host.update({ mode });
  }

  private async listSessions(): Promise<SavedTalk[]> {
    const found: SavedTalk[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < SAVED_PAGES; page += 1) {
      const answer: Json = await this.rpc!.request("session/list", { cwd: this.config.cwd, ...(cursor ? { cursor } : {}) });
      for (const item of ((answer.sessions ?? []) as Json[]).filter(({ sessionId, _meta }) => !isAside(String(sessionId)) && !_meta?.[OPENCODE_CHILD])) found.push({ sessionId: String(item.sessionId), summary: String(item.title || item.sessionId), lastModified: Date.parse(item.updatedAt ?? "") || 0, cwd: String(item.cwd) });
      cursor = answer.nextCursor ?? null;
      if (!cursor) break;
    }
    return found;
  }

  close(): void {
    this.rpc?.close();
  }

  private async signedIn<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (!(err instanceof RpcError) || err.code !== AUTH_REQUIRED) throw err;
      await this.signIn();
      return await work();
    }
  }

  private async signIn(): Promise<void> {
    const terminal = this.authMethods.find((method) => method.type === "terminal");
    const command = terminal ? [basename(this.config.command), ...this.config.args, ...(terminal.args ?? [])].join(" ") : this.config.login;
    const own = this.authMethods.filter((method) => method.type !== "terminal");
    if (own.length === 0) throw new LoginNeeded(this.config.name, command);
    const answer = await this.host.ask({
      kind: "permission",
      toolName: "Login",
      toolUseId: null,
      input: {},
      title: tr("agent.choose_sign_in", { agent: this.config.name }),
      description: own.map((method) => method.description).filter(Boolean).join("\n") || null,
      choices: [...own.map((method): AskChoice => ({ id: String(method.id), name: String(method.name), kind: "choice" })), { id: "", name: tr("agent.cancel"), kind: "deny" }],
      payload: null,
    });
    if (!answer?.choice) throw new LoginNeeded(this.config.name, command);
    await this.rpc!.request("authenticate", { methodId: answer.choice });
  }

  private async openSession(resume: string | null): Promise<void> {
    this.main.calls.clear();
    this.main.finished.clear();
    this.children.clear();
    const place = this.place();
    let opened: Json;
    if (resume && this.capabilities.loadSession) {
      this.sessionId = resume;
      const { writer } = this.host;
      this.host.replaying(resume);
      this.replaying = true;
      writer.live = false;
      try {
        opened = await this.rpc!.request("session/load", { sessionId: resume, ...place });
        writer.close();
      } finally {
        this.replaying = false;
        writer.live = true;
      }
    } else {
      opened = await this.rpc!.request("session/new", place);
      this.sessionId = String(opened.sessionId);
      if (resume) this.host.writer.notice("info", tr("agent.started_new_conversation", { agent: this.config.name }));
    }
    this.host.update({
      sessionId: this.sessionId,
      images: this.capabilities.promptCapabilities?.image === true,
      resumes: this.capabilities.loadSession === true,
    });
    this.settings(opened);
  }

  private settings({ configOptions, modes, models }: Json): void {
    const patch: Partial<LinkInfo> = {};
    const model = settingOf(configOptions, "model");
    const effort = settingOf(configOptions, "thought_level");
    const mode = settingOf(configOptions, "mode");
    if (configOptions || !this.effortSetting) {
      this.effortSetting = effort?.id ?? null;
      this.efforts = effort?.options.map(({ id }) => id) ?? [];
      Object.assign(patch, { effort: effort?.current ?? null, efforts: this.efforts });
    }
    if (model) {
      this.modelSetting = model.id;
      this.modelChoices = model.options;
      this.usesModel(model.current);
    } else if (models?.availableModels) {
      this.modelChoices = (models.availableModels as Json[]).map((item) => ({ id: String(item.modelId), name: String(item.name ?? item.modelId), description: item.description ?? null }));
      this.usesModel(models.currentModelId ?? null);
    }
    if (mode) {
      this.modeSetting = mode.id;
      Object.assign(patch, { mode: mode.current, modes: mode.options });
    } else if (modes?.availableModes) {
      Object.assign(patch, { mode: modes.currentModeId ?? null, modes: (modes.availableModes as Json[]).map((item) => ({ id: String(item.id), name: String(item.name), description: item.description ?? null })) });
    }
    if (patch.modes) patch.planMode = planModeOf(patch.modes);
    patch.models = this.modelChoices.map((choice): LinkModel => ({ value: choice.id, displayName: choice.name, description: choice.description ?? "", supportsEffort: this.efforts.length > 0, supportedEffortLevels: this.efforts }));
    this.host.update(patch);
  }

  private usesModel(model: string | null): void {
    this.host.writer.usesModel(model);
    this.host.update({ model });
  }

  private async configure(configId: string, value: string): Promise<void> {
    this.settings(await this.rpc!.request("session/set_config_option", { sessionId: this.sessionId, configId, value }));
  }

  private notified(method: string, params: Json): void {
    if (method !== "session/update") return;
    const update = params.update as Json;
    const aside = this.asides.get(params.sessionId);
    if (aside) {
      if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") aside.text += String(update.content.text);
      return;
    }
    const child = this.children.get(params.sessionId);
    if (child) return this.heardFrom(child.scope, update, params.sessionId);
    if (this.sessionId && params.sessionId !== this.sessionId) return;
    const { writer } = this.host;
    switch (update.sessionUpdate) {
      case "user_message_chunk":
        if (this.replaying) this.reheard(update);
        break;
      case "agent_message_chunk":
        if (update.content?.type === "text") writer.say("text", String(update.content.text));
        else if (update.content?.type === "image") writer.notice("info", tr("agent.image_cant_be_shown"));
        break;
      case "agent_thought_chunk":
        if (update.content?.type === "text") writer.say("thinking", String(update.content.text));
        break;
      case "tool_call":
      case "tool_call_update":
        this.called(update, this.scopeOf(update));
        break;
      case "subagent_update":
        this.adopt(this.main, String(update.sessionId), update);
        break;
      case "plan":
        writer.plan(((update.entries ?? []) as Json[]).map((entry) => ({ text: String(entry.content), status: entry.status })));
        break;
      case "available_commands_update":
        this.takeCommands((update.availableCommands ?? []) as Json[]);
        break;
      case "current_mode_update":
        this.host.update({ mode: update.currentModeId ?? null });
        break;
      case "config_option_update":
        this.settings(update);
        break;
      case "session_info_update":
        if (update.title !== undefined) this.host.update({ title: update.title });
        if (update._meta?.kiro?.kind === "context_usage") this.host.usage({ used: Number(update._meta.kiro.usagePercentage), window: PERCENT_WINDOW });
        break;
      case "usage_update":
        this.host.usage({ used: update.used ?? null, window: update.size ?? null, ...(update.cost?.currency === "USD" ? { cost: update.cost.amount } : {}) });
        break;
      case "notice":
        writer.notice(update.severity === "error" || update.severity === "warning" ? update.severity : "info", [update.title, update.description].filter(Boolean).join("\n"));
        break;
      case "compaction_update":
        this.host.compacting(update.status === "in_progress");
        if (update.status === "completed") {
          this.compactions += 1;
          writer.compacted(true);
        }
        break;
      default:
        break;
    }
    if (!this.turning && !this.replaying) writer.settleSoon();
  }

  private reheard({ content, messageId = null, _meta }: Json): void {
    const { writer } = this.host;
    const joined = _meta?.[GROK_INTERJECTION] === true;
    if (content?.type === "text") writer.heard({ text: String(content._meta?.displayText ?? content.text) }, messageId, joined);
    else if (content?.type === "image" && content.data) writer.heard({ image: { media_type: String(content.mimeType), data: String(content.data) } }, messageId, joined);
  }

  private async compactBy(name: string): Promise<TurnEnd> {
    const before = this.compactions;
    const end = await this.send(`/${name}`, []);
    if (end.status === "done" && this.compactions === before) this.host.writer.compacted(false);
    return end;
  }

  private takeCommands(given: Json[]): void {
    const commands = given.map((command) => ({ name: String(command.name), description: String(command.description ?? ""), argumentHint: String(command.input?.hint ?? "") }));
    const compact = commands.find(({ name }) => COMPACT.has(name));
    if (!this.extra.compact) this.compact = compact ? () => this.compactBy(compact.name) : undefined;
    this.host.update({ commands });
  }

  private heardFrom(scope: Scope, update: Json, sessionId: string): void {
    const { writer } = scope;
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk":
        if (update.content?.type === "text") writer.say(update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking", String(update.content.text));
        writer.settleSoon();
        break;
      case "tool_call":
      case "tool_call_update":
        this.called(update, scope);
        break;
      case "subagent_update":
        this.adopt(scope, String(update.sessionId), update);
        break;
      case "plan":
      case "session_message":
      case "session_message_chunk":
        break;
      default:
        if (sessionId === this.sessionId) writer.settleSoon();
    }
  }

  private scopeOf(update: Json): Scope {
    const meta = (update._meta ?? {}) as Json;
    const opencode = meta[OPENCODE_CHILD];
    if (opencode) {
      const child = this.adopt(this.main, String(opencode.id), { title: opencode.title });
      const lead = `${opencode.title}: `;
      if (String(update.title ?? "").startsWith(lead)) update.title = String(update.title).slice(lead.length);
      return child.scope;
    }
    const parent = meta.parentToolCallId;
    if (typeof parent !== "string" || !this.main.calls.has(parent)) return this.main;
    return this.adopt(this.main, parent, { title: this.main.calls.get(parent)!.title }, parent).scope;
  }

  private cardFor(scope: Scope, childId: string, title: string): string | null {
    for (const [id, call] of [...scope.calls].reverse()) {
      if (((call.content ?? []) as Json[]).some((part) => part?.type === "session" && part.sessionId === childId)) return `${scope.prefix}${id}`;
      if (!scope.finished.has(id) && (call.title === title || call.rawInput?.description === title)) return `${scope.prefix}${id}`;
    }
    return null;
  }

  private adopt(parent: Scope, childId: string, { title, description, state }: Json, card: string | null = null): Child {
    let child = this.children.get(childId);
    if (!child) {
      const name = String(title ?? description ?? tr("agent.subagent"));
      const known = card ?? this.cardFor(parent, childId, name);
      const shown = known ?? `child:${childId}`;
      if (!known) parent.writer.tool(shown, "Agent", { description: name, prompt: String(description ?? "") });
      child = { scope: { writer: parent.writer.under(shown), prefix: `${childId}:`, calls: new Map(), finished: new Set() }, helper: { id: childId, name, status: "working" }, card: shown, own: !known };
      this.children.set(childId, child);
    }
    if (state?.state === "idle" && child.helper.status === "working") {
      child.scope.writer.close();
      child.helper = { ...child.helper, status: "done" };
      if (child.own) parent.writer.result(child.card, [], false);
    } else if (state?.state === "running") child.helper = { ...child.helper, status: "working" };
    this.host.helpers([...this.children.values()].map(({ helper }) => helper));
    return child;
  }

  private called(update: Json, scope: Scope): void {
    const { writer, prefix, calls, finished } = scope;
    const id = String(update.toolCallId);
    const call = mergeCall(calls.get(id), update);
    calls.set(id, call);
    const tools = shownTools(call);
    for (const tool of tools) writer.tool(`${prefix}${tool.id}`, tool.name, tool.input);
    if ((call.status !== "completed" && call.status !== "failed") || finished.has(id)) return;
    finished.add(id);
    const failed = call.status === "failed";
    const parts = resultOf(call);
    for (const [index, tool] of tools.entries()) writer.result(`${prefix}${tool.id}`, index === 0 ? parts : [], failed, failed ? null : tool.hunks);
    const child = [...this.children.values()].find(({ card, helper }) => card === `${prefix}${id}` && helper.status === "working");
    if (!child) return;
    child.helper = { ...child.helper, status: failed ? "error" : "done" };
    this.host.helpers([...this.children.values()].map(({ helper }) => helper));
  }

  private async asked(method: string, params: Json): Promise<unknown> {
    if (method === "session/request_permission") return await this.permit(params);
    if (method === "elicitation/create") return await this.elicit(params);
    throw new RpcError(`${method} is not supported`, METHOD_NOT_FOUND);
  }

  private async permit(params: Json): Promise<unknown> {
    const options = params.options as Json[];
    if (this.asides.has(params.sessionId)) {
      const refuse = options.find((option) => String(option.kind).startsWith("reject"));
      return { outcome: refuse ? { outcome: "selected", optionId: refuse.optionId } : { outcome: "cancelled" } };
    }
    const scope = this.children.get(params.sessionId)?.scope ?? this.scopeOf(params.toolCall);
    this.called(params.toolCall, scope);
    const call = scope.calls.get(String(params.toolCall.toolCallId))!;
    const choices = options.map((option): AskChoice => ({ id: String(option.optionId), name: String(option.name), kind: CHOICE_KINDS[option.kind] ?? "choice" }));
    const plan = call.kind === "switch_mode" || PLAN_ASK.test(String(call.title ?? "")) ? planOf(call) : "";
    if (plan) return this.chosen(await this.host.ask({ kind: "permission", toolName: "ExitPlanMode", toolUseId: `${scope.prefix}${call.toolCallId}`, input: { plan }, title: null, description: null, choices, payload: null }));
    const tools = shownTools(call);
    const [tool] = tools;
    const title = bare(String(call.title ?? ""));
    const told = tool!.name === "Bash" && !String(tool!.input.command).includes(title) ? title : null;
    const changes = tools.flatMap(({ input, hunks }) => (hunks ? [{ path: String(input.file_path), hunks }] : []));
    const answer = await this.host.ask({
      kind: "permission",
      toolName: tool!.name,
      toolUseId: `${scope.prefix}${tool!.id}`,
      input: { ...tool!.input, ...(changes.length > 0 ? { changes } : {}), ...(Object.keys(tool!.rest).length > 0 ? { received: tool!.rest } : {}) },
      title: null,
      description: [told, ...resultOf({ content: call.content }).map((part) => part.text)].filter(Boolean).join("\n") || null,
      choices,
      payload: null,
    });
    return this.chosen(answer);
  }

  private chosen(answer: AskAnswer | null): unknown {
    return { outcome: answer?.choice ? { outcome: "selected", optionId: answer.choice } : { outcome: "cancelled" } };
  }

  private async elicit(params: Json): Promise<unknown> {
    if (this.asides.has(params.sessionId)) return { action: "cancel" };
    const { message, requestedSchema, url } = params;
    const payload = { serverName: this.config.name, message, mode: params.mode === "url" ? "url" : "form", requestedSchema, url };
    const answer = await this.host.ask({ kind: "elicitation", toolName: "elicitation", toolUseId: null, input: {}, title: this.config.name, description: message ?? null, choices: [], payload });
    const action = answer?.result.action ?? "cancel";
    return action === "accept" ? { action, content: answer?.result.content ?? {} } : { action };
  }
}
