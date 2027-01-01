import { basename } from "node:path";
import { tr, type MessageKey } from "@handler/shared/i18n";
import { HANDLER_VERSION, type AgentUiImage } from "@handler/shared";
import { bare, mergeCall, resultOf, shownTools } from "./acp-tools.js";
import { LoginNeeded, NO_FEATURES, type AgentLink, type AskChoice, type AskChoiceKind, type LinkChoice, type LinkConfig, type LinkHost, type LinkInfo, type LinkModel, type LinkStart, type SavedTalk, type TurnEnd } from "./link.js";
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

function promptBlocks(text: string, images: AgentUiImage[]): Json[] {
  return [...images.map(({ media_type, data }) => ({ type: "image", mimeType: media_type, data })), ...(text ? [{ type: "text", text }] : [])];
}

export class AcpLink implements AgentLink {
  private rpc: RpcProcess | null = null;
  private sessionId: string | null = null;
  private capabilities: Json = {};
  private authMethods: Json[] = [];
  private replaying = false;
  private turning = false;
  private stopping = false;
  private readonly calls = new Map<string, Json>();
  private readonly finished = new Set<string>();
  private modelSetting: string | null = null;
  private effortSetting: string | null = null;
  private modeSetting: string | null = null;
  private efforts: string[] = [];
  private modelChoices: LinkChoice[] = [];

  constructor(
    private readonly config: LinkConfig,
    private readonly host: LinkHost,
  ) {}

  get pid(): number | null {
    return this.rpc?.pid ?? null;
  }

  async start({ resume, model, effort, mode }: LinkStart): Promise<void> {
    this.rpc = new RpcProcess(
      { command: this.config.command, args: this.config.args, cwd: this.config.cwd, env: this.config.env, marked: true },
      { notified: (method, params) => this.notified(method, params), asked: (method, params) => this.asked(method, params), broken: (error) => this.host.broken(error), exited: (reason) => this.host.exited(reason) },
    );
    const hello = await this.rpc.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: "handler", title: "Handler", version: HANDLER_VERSION },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, session: { notices: {}, compaction: {} }, auth: { terminal: true }, elicitation: { form: {}, url: {} } },
    });
    if (Number(hello.protocolVersion) !== PROTOCOL_VERSION) throw new Error(tr("agent.unknown_protocol", { agent: this.config.name, version: Number(hello.protocolVersion) }));
    this.capabilities = hello.agentCapabilities ?? {};
    this.authMethods = hello.authMethods ?? [];
    await this.signedIn(() => this.openSession(resume));
    if (model) await this.setModel(model).catch((err: Error) => this.host.writer.notice("warning", err.message));
    if (effort) await this.setEffort(effort).catch(() => undefined);
    if (mode) await this.setMode(mode).catch(() => undefined);
  }

  async send(text: string, images: AgentUiImage[]): Promise<TurnEnd> {
    this.turning = true;
    this.stopping = false;
    this.host.writer.begin();
    try {
      const { stopReason } = await this.signedIn(() => this.rpc!.request("session/prompt", { sessionId: this.sessionId, prompt: promptBlocks(text, images) }));
      if (stopReason === "cancelled") return { status: "interrupted", error: null };
      return STOP_REASONS[stopReason] ? { status: "failed", error: tr(STOP_REASONS[stopReason]!) } : { status: "done", error: null };
    } catch (err) {
      if (this.stopping) return { status: "interrupted", error: null };
      return { status: "failed", error: (err as Error).message };
    } finally {
      this.turning = false;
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

  async sessions(): Promise<SavedTalk[]> {
    const found: SavedTalk[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < SAVED_PAGES; page += 1) {
      const answer: Json = await this.rpc!.request("session/list", { cwd: this.config.cwd, ...(cursor ? { cursor } : {}) });
      for (const item of (answer.sessions ?? []) as Json[]) found.push({ sessionId: String(item.sessionId), summary: String(item.title || item.sessionId), lastModified: Date.parse(item.updatedAt ?? "") || 0, cwd: String(item.cwd) });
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
    this.calls.clear();
    this.finished.clear();
    const place = { cwd: this.config.cwd, mcpServers: [] };
    let opened: Json;
    if (resume && this.capabilities.loadSession) {
      this.sessionId = resume;
      const { writer } = this.host;
      this.host.replaying();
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
      features: { ...NO_FEATURES, images: this.capabilities.promptCapabilities?.image === true, resume: this.capabilities.loadSession === true, sessions: this.capabilities.loadSession === true && !!this.capabilities.sessionCapabilities?.list },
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
    if (method !== "session/update" || (this.sessionId && params.sessionId !== this.sessionId)) return;
    const update = params.update as Json;
    const { writer } = this.host;
    switch (update.sessionUpdate) {
      case "user_message_chunk":
        if (this.replaying && update.content?.type === "text") writer.heard(String(update.content.text), update.messageId ?? null);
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
        this.called(update);
        break;
      case "plan":
        writer.plan(((update.entries ?? []) as Json[]).map((entry) => ({ text: String(entry.content), status: entry.status })));
        break;
      case "available_commands_update":
        this.host.update({ commands: ((update.availableCommands ?? []) as Json[]).map((command) => ({ name: String(command.name), description: String(command.description ?? ""), argumentHint: String(command.input?.hint ?? "") })) });
        break;
      case "current_mode_update":
        this.host.update({ mode: update.currentModeId ?? null });
        break;
      case "config_option_update":
        this.settings(update);
        break;
      case "session_info_update":
        if (update.title !== undefined) this.host.update({ title: update.title });
        break;
      case "usage_update":
        this.host.usage({ used: update.used ?? null, window: update.size ?? null, ...(update.cost?.currency === "USD" ? { cost: update.cost.amount } : {}) });
        break;
      case "notice":
        writer.notice(update.severity === "error" || update.severity === "warning" ? update.severity : "info", [update.title, update.description].filter(Boolean).join("\n"));
        break;
      case "compaction_update":
        if (update.status === "completed") writer.compacted(true);
        break;
      default:
        break;
    }
    if (!this.turning && !this.replaying) writer.settleSoon();
  }

  private called(update: Json): void {
    const { writer } = this.host;
    const id = String(update.toolCallId);
    const call = mergeCall(this.calls.get(id), update);
    this.calls.set(id, call);
    const tools = shownTools(call);
    for (const tool of tools) writer.tool(tool.id, tool.name, tool.input);
    if ((call.status !== "completed" && call.status !== "failed") || this.finished.has(id)) return;
    this.finished.add(id);
    const failed = call.status === "failed";
    const parts = resultOf(call);
    for (const [index, tool] of tools.entries()) writer.result(tool.id, index === 0 ? parts : [], failed, failed ? null : tool.hunks);
  }

  private async asked(method: string, params: Json): Promise<unknown> {
    if (method === "session/request_permission") return await this.permit(params);
    if (method === "elicitation/create") return await this.elicit(params);
    throw new RpcError(`${method} is not supported`, METHOD_NOT_FOUND);
  }

  private async permit(params: Json): Promise<unknown> {
    this.called(params.toolCall);
    const call = this.calls.get(String(params.toolCall.toolCallId))!;
    const tools = shownTools(call);
    const [tool] = tools;
    const title = bare(String(call.title ?? ""));
    const told = tool!.name === "Bash" && !String(tool!.input.command).includes(title) ? title : null;
    const changes = tools.flatMap(({ input, hunks }) => (hunks ? [{ path: String(input.file_path), hunks }] : []));
    const answer = await this.host.ask({
      kind: "permission",
      toolName: tool!.name,
      toolUseId: tool!.id,
      input: { ...tool!.input, ...(changes.length > 0 ? { changes } : {}), ...(Object.keys(tool!.rest).length > 0 ? { received: tool!.rest } : {}) },
      title: null,
      description: [told, ...resultOf({ content: call.content }).map((part) => part.text)].filter(Boolean).join("\n") || null,
      choices: (params.options as Json[]).map((option) => ({ id: String(option.optionId), name: String(option.name), kind: CHOICE_KINDS[option.kind] ?? "choice" })),
      payload: null,
    });
    return { outcome: answer?.choice ? { outcome: "selected", optionId: answer.choice } : { outcome: "cancelled" } };
  }

  private async elicit(params: Json): Promise<unknown> {
    const { message, requestedSchema, url } = params;
    const payload = { serverName: this.config.name, message, mode: params.mode === "url" ? "url" : "form", requestedSchema, url };
    const answer = await this.host.ask({ kind: "elicitation", toolName: "elicitation", toolUseId: null, input: {}, title: this.config.name, description: message ?? null, choices: [], payload });
    const action = answer?.result.action ?? "cancel";
    return action === "accept" ? { action, content: answer?.result.content ?? {} } : { action };
  }
}
