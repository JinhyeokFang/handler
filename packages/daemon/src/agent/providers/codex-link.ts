import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { tr } from "@handler/shared/i18n";
import type { AgentUiImage, AgentUiRemote, McpServer, McpSignIn, McpStatus } from "@handler/shared";
import { HANDLER_VERSION, HUMAN_ORIGIN } from "@handler/shared";
import { LoginNeeded, type AgentLink, type AskAnswer, type AskChoice, type LinkChoice, type LinkConfig, type LinkHelper, type LinkHost, type LinkModel, type LinkStart, type LinkWriter, type McpSeat, type SavedTalk, type TurnEnd } from "./link.js";
import { mentioned } from "./mentions.js";
import { hunksOfDiff, wholeFile, type Hunk } from "./patch.js";
import { METHOD_NOT_FOUND, RpcError, RpcProcess, type RpcId } from "./rpc.js";
import type { ResultPart } from "./talk-writer.js";

type Json = Record<string, any>;

interface Mode extends LinkChoice {
  approval: string;
  sandbox: Json;
}

const WORKSPACE = { type: "workspaceWrite", writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };

const PLAN = "plan";

const modes = (): Mode[] => [
  { id: "ask", name: tr("agent.mode_ask"), description: tr("agent.mode_ask_detail"), approval: "untrusted", sandbox: WORKSPACE },
  { id: "edit", name: tr("agent.mode_edit"), description: tr("agent.mode_edit_detail"), approval: "on-request", sandbox: WORKSPACE },
  { id: "read", name: tr("agent.mode_read"), description: tr("agent.mode_read_detail"), approval: "on-request", sandbox: { type: "readOnly", networkAccess: false } },
  { id: PLAN, name: tr("agent.mode_plan"), description: tr("agent.mode_plan_detail"), approval: "on-request", sandbox: { type: "readOnly", networkAccess: false } },
  { id: "full", name: tr("agent.mode_full"), description: tr("agent.mode_full_detail"), approval: "never", sandbox: { type: "dangerFullAccess" } },
];

const SANDBOX_NAMES: Record<string, string> = { workspaceWrite: "workspace-write", readOnly: "read-only", dangerFullAccess: "danger-full-access" };
const LIMIT_WINDOWS: Record<number, string> = { 300: "five_hour", 10080: "seven_day" };
const PLAN_STATUS: Record<string, "pending" | "in_progress" | "completed"> = { pending: "pending", inProgress: "in_progress", completed: "completed" };
const SHELL_CALL = /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/;
const approvals = (): AskChoice[] => [
  { id: "accept", name: tr("agent.allow"), kind: "allow" },
  { id: "acceptForSession", name: tr("agent.dont_ask_again"), kind: "allow_always" },
  { id: "decline", name: tr("agent.deny_and_continue"), kind: "deny" },
  { id: "cancel", name: tr("agent.deny_and_stop"), kind: "stop" },
];
const SAVED_SHOWN = 100;
const TERMINALS_LOOK_MS = 5_000;
const FULL_PERCENT = 100;
const GO = "Implement the plan.";
const MCP_STATUS: Record<string, McpStatus> = { notStarted: "pending", starting: "pending", connected: "connected", authenticationRequired: "needs-auth", failed: "failed", cancelled: "failed", disabled: "disabled" };
const REMOTE_STATUS: Record<string, AgentUiRemote["status"]> = { disabled: "off", connecting: "connecting", connected: "on" };
const HELPER_STATUS: Record<string, LinkHelper["status"]> = { completed: "done", shutdown: "done", interrupted: "stopped", errored: "error", notFound: "error" };
const ACTIVITY_STATUS: Record<string, LinkHelper["status"]> = { completed: "done", interrupted: "stopped" };

function commandLine(command: string): string {
  return SHELL_CALL.exec(command.trim())?.[2] ?? command;
}

function changeHunks(change: Json): Hunk[] {
  const parsed = hunksOfDiff(String(change.diff ?? ""));
  if (parsed.length > 0) return parsed;
  return change.kind?.type === "update" ? [] : wholeFile(String(change.diff ?? ""), change.kind?.type === "delete" ? "-" : "+");
}

function resultParts(content: unknown): ResultPart[] {
  if (!Array.isArray(content)) return [];
  return content.map((part: Json) => (part?.type === "image" && part.data ? { image: { media_type: String(part.mimeType ?? "image/png"), data: String(part.data) } } : { text: typeof part?.text === "string" ? part.text : JSON.stringify(part) }));
}

function picturesOf(images: AgentUiImage[]): Json[] {
  return images.map(({ media_type, data }) => ({ type: "image", url: `data:${media_type};base64,${data}` }));
}

function mcpServer(raw: Json, signing: boolean, error: string | null): McpServer {
  const name = String(raw.name);
  const tools = Object.values((raw.tools ?? {}) as Record<string, Json>);
  const status = raw.authStatus === "notLoggedIn" && raw.runtimeStatus !== "disabled" ? "needs-auth" : (MCP_STATUS[raw.runtimeStatus] ?? (raw.toolsError ? "failed" : tools.length > 0 ? "connected" : "unknown"));
  return {
    name,
    status,
    usable: status === "connected",
    error: raw.toolsError ?? null,
    scope: null,
    path: null,
    target: String(raw.httpUrl ?? raw.httpOrigin ?? ""),
    config: null,
    tools: tools.map((tool) => ({ name: String(tool.name), full_name: `mcp__${name}__${tool.name}`, read_only: tool.annotations?.readOnlyHint === true, destructive: tool.annotations?.destructiveHint === true, open_world: tool.annotations?.openWorldHint === true })),
    approval: null,
    sign_in: raw.authStatus === "notLoggedIn" || raw.authStatus === "oAuth" ? "oauth" : null,
    signing,
    watching: false,
    sign_in_error: error,
  };
}

interface Aside {
  text: string;
  finish: (error: string | null) => void;
}

interface Child {
  writer: LinkWriter;
  helper: LinkHelper;
}

interface Going {
  id: string | null;
  mode: string;
  finish: (end: TurnEnd) => void;
}

export class CodexLink implements AgentLink {
  private rpc: RpcProcess | null = null;
  private threadId: string | null = null;
  private going: Going | null = null;
  private stopping = false;
  private compacting = false;
  private readonly changes = new Map<string, Json[]>();
  private readonly asks = new Map<RpcId, AbortController>();
  private readonly said = new Set<string>();
  private model: string | null = null;
  private effort: string | null = null;
  private mode: Mode = modes()[0]!;
  private models: LinkModel[] = [];
  private plans = false;
  private planned = false;
  private proposed: { id: string; text: string } | null = null;
  private working = "ask";
  private pairing: string | null = null;
  private remoteSeen: Json = {};
  private cwd: string;
  private moved = false;
  private folders: string[] = [];
  private rules: string | null = null;
  private skills = new Map<string, string>();
  private windows: Json[] = [];
  private order: string[] = [];
  private readonly sent = new Map<string, string>();
  private readonly children = new Map<string, Child>();
  private readonly early = new Map<string, [string, Json][]>();
  private readonly asides = new Map<string, Aside>();
  private readonly signing = new Map<string, { waiting: boolean; error: string | null }>();
  private looking: NodeJS.Timeout | null = null;
  readonly reportsLimits = true;
  readonly takesRules = true;

  constructor(
    private readonly config: LinkConfig,
    private readonly host: LinkHost,
  ) {
    this.cwd = config.cwd;
  }

  get pid(): number | null {
    return this.rpc?.pid ?? null;
  }

  async start({ resume, model, effort, mode, rules = null, folders = [] }: LinkStart): Promise<void> {
    this.rules = rules;
    this.folders = folders;
    this.mode = modes().find((item) => item.id === mode) ?? this.mode;
    this.keepWorking();
    const rpc = new RpcProcess(
      { command: this.config.command, args: this.config.args, cwd: this.config.cwd, env: this.config.env, marked: false },
      {
        notified: (method, params) => this.notified(method, params),
        asked: (method, params, id) => this.asked(method, params, id),
        broken: (error) => this.host.broken(error),
        exited: (reason) => {
          this.going?.finish({ status: "failed", error: reason });
          this.host.exited(reason);
        },
      },
    );
    this.rpc = rpc;
    await rpc.request("initialize", { clientInfo: { name: "handler", title: "Handler", version: HANDLER_VERSION }, capabilities: { experimentalApi: true, requestAttestation: false } });
    rpc.notify("initialized");
    const { account, requiresOpenaiAuth } = await rpc.request("account/read", { refreshToken: false });
    if (!account && requiresOpenaiAuth) throw new LoginNeeded(this.config.name, this.config.login);
    this.model = model;
    this.effort = effort;
    this.plans = await rpc.request("collaborationMode/list", {}).then(({ data }) => (data as Json[]).some((item) => item.mode === PLAN), () => false);
    if (!this.plans && this.mode.id === PLAN) this.mode = modes()[0]!;
    await this.openThread(resume);
    this.loadSkills().catch((error: Error) => this.host.broken(error));
    this.loadModels().catch((error: Error) => this.host.broken(error));
    rpc
      .request("account/rateLimits/read", undefined)
      .then(({ rateLimits }) => rateLimits, () => undefined)
      .then((limits) => this.limits(limits))
      .catch((error: Error) => this.host.broken(error));
  }

  async send(text: string, images: AgentUiImage[], uuid: string): Promise<TurnEnd> {
    this.proposed = null;
    const end = await this.turn(async () => {
      const started = await this.rpc!.request("turn/start", { threadId: this.threadId, clientUserMessageId: uuid, input: this.inputOf(text, images), ...this.settings() });
      this.sent.set(uuid, String(started.turn.id));
      return started;
    });
    return end.status === "done" && this.proposed ? await this.offer(this.proposed) : end;
  }

  private keepWorking(): void {
    if (this.mode.sandbox.type !== "readOnly") this.working = this.mode.id;
  }

  private settings(): Json {
    const sandboxPolicy = this.mode.sandbox.type === "workspaceWrite" ? { ...this.mode.sandbox, writableRoots: this.folders } : this.mode.sandbox;
    this.planned ||= this.mode.id === PLAN;
    this.keepWorking();
    const collaborationMode = { mode: this.mode.id === PLAN ? PLAN : "default", settings: { model: this.model, reasoning_effort: this.effort, developer_instructions: null } };
    return {
      approvalPolicy: this.mode.approval,
      sandboxPolicy,
      ...(this.moved ? { cwd: this.cwd } : {}),
      ...(this.model ? { model: this.model } : {}),
      ...(this.effort ? { effort: this.effort } : {}),
      ...(this.planned && this.model ? { collaborationMode } : {}),
    };
  }

  private inputOf(text: string, images: AgentUiImage[]): Json[] {
    const called = /^\/(\S+)/.exec(text)?.[1] ?? "";
    const path = this.skills.get(called);
    const files = mentioned(text, this.cwd).map((file) => ({ type: "mention", name: basename(file), path: file }));
    return [...picturesOf(images), ...(text ? [{ type: "text", text, text_elements: [] }] : []), ...(path ? [{ type: "skill", name: called, path }] : []), ...files];
  }

  private async offer({ id, text }: { id: string; text: string }): Promise<TurnEnd> {
    const { writer } = this.host;
    const choices: AskChoice[] = [
      { id: "go", name: tr("agent.plan_go"), kind: "allow" },
      { id: "keep", name: tr("agent.plan_keep"), kind: "deny" },
    ];
    const answer = await this.host.ask({ kind: "permission", toolName: "ExitPlanMode", toolUseId: id, input: { plan: text }, title: null, description: null, choices, payload: null });
    const go = answer?.choice === "go";
    writer.result(id, [], !go);
    if (!go) return { status: "done", error: null };
    await this.setMode(this.working);
    const uuid = randomUUID();
    writer.user(GO, [], uuid, { origin: HUMAN_ORIGIN });
    return await this.send(GO, [], uuid);
  }

  async steer(text: string, images: AgentUiImage[], uuid: string): Promise<boolean> {
    const turnId = this.going?.id;
    if (!turnId || this.stopping || this.going?.mode !== this.mode.id) return false;
    try {
      await this.rpc!.request("turn/steer", { threadId: this.threadId, clientUserMessageId: uuid, input: this.inputOf(text, images), expectedTurnId: turnId });
      this.sent.set(uuid, turnId);
      return true;
    } catch {
      return false;
    }
  }

  async interrupt(): Promise<void> {
    const turnId = this.going?.id;
    this.stopping = true;
    if (turnId) await this.rpc!.request("turn/interrupt", { threadId: this.threadId, turnId });
  }

  async compact(): Promise<TurnEnd> {
    this.compacting = true;
    try {
      return await this.turn(() => this.rpc!.request("thread/compact/start", { threadId: this.threadId }));
    } finally {
      this.compacting = false;
    }
  }

  async reset(): Promise<void> {
    await this.openThread(null);
  }

  async setModel(model: string): Promise<void> {
    this.model = model;
    const levels = this.models.find((item) => item.value === model)?.supportedEffortLevels ?? [];
    if (this.effort && levels.length > 0 && !levels.includes(this.effort)) this.effort = null;
    this.host.update({ model, effort: this.effort, efforts: levels });
  }

  async setEffort(effort: string): Promise<void> {
    this.effort = effort;
    this.host.update({ effort });
  }

  async setMode(mode: string): Promise<void> {
    const next = modes().find((item) => item.id === mode);
    if (!next) throw new Error(`unknown mode ${mode}`);
    this.mode = next;
    this.host.update({ mode: next.id, turnMode: this.going?.mode ?? null });
  }

  async sessions(): Promise<SavedTalk[]> {
    const { data } = await this.rpc!.request<{ data: Json[] }>("thread/list", { cwd: this.config.cwd, limit: SAVED_SHOWN, sortKey: "updated_at" });
    return data.map((thread) => ({ sessionId: String(thread.id), summary: String(thread.name || thread.preview || thread.id), lastModified: Number(thread.updatedAt ?? 0) * 1000, cwd: String(thread.cwd ?? this.config.cwd) }));
  }

  async fork(): Promise<string> {
    const { thread } = await this.rpc!.request("thread/fork", { threadId: this.threadId, excludeTurns: true });
    return String(thread.id);
  }

  async forkAt(uuid: string): Promise<string | null> {
    const turn = this.sent.get(uuid);
    const own = turn ?? this.host.writer.turnOf(uuid);
    const at = own ? this.order.indexOf(own) : -1;
    if (at < 0) throw new Error(tr("agent.only_whole_conversation", { agent: this.config.name }));
    const lastTurnId = turn ? this.order[at - 1] : own;
    if (!lastTurnId) return null;
    const { thread } = await this.rpc!.request("thread/fork", { threadId: this.threadId, lastTurnId, excludeTurns: true });
    return String(thread.id);
  }

  async aside(question: string, withTalk: boolean): Promise<string> {
    const place = { ephemeral: true, approvalPolicy: "never", sandbox: "read-only", cwd: this.cwd, ...(this.model ? { model: this.model } : {}) };
    const { thread } = await this.rpc!.request(withTalk ? "thread/fork" : "thread/start", withTalk ? { threadId: this.threadId, excludeTurns: true, ...place } : place);
    const threadId = String(thread.id);
    try {
      return await new Promise<string>((resolve, reject) => {
        const aside: Aside = { text: "", finish: (error) => (error === null ? resolve(aside.text.trim()) : reject(new Error(error))) };
        this.asides.set(threadId, aside);
        this.rpc!.request("turn/start", { threadId, input: [{ type: "text", text: question, text_elements: [] }] }).catch(reject);
      });
    } finally {
      this.asides.delete(threadId);
      this.rpc?.request("thread/unsubscribe", { threadId }).catch(() => undefined);
    }
  }

  async addFolder(folders: string[]): Promise<void> {
    this.folders = folders;
  }

  async move(cwd: string): Promise<void> {
    this.cwd = cwd;
    this.moved = true;
  }

  async stopTask(processId: string): Promise<void> {
    await this.rpc!.request("thread/backgroundTerminals/terminate", { threadId: this.threadId, processId });
    await this.lookTerminals();
  }

  async remote(on: boolean): Promise<void> {
    this.pairing = null;
    if (!on) return this.tellRemote(await this.rpc!.request("remoteControl/disable", { ephemeral: true }));
    this.tellRemote(await this.rpc!.request("remoteControl/enable", { ephemeral: true }));
    const { manualPairingCode, pairingCode } = await this.rpc!.request("remoteControl/pairing/start", { manualCode: true });
    this.pairing = manualPairingCode ?? pairingCode ?? null;
    this.tellRemote(this.remoteSeen);
  }

  private tellRemote(seen: Json): void {
    this.remoteSeen = seen;
    const status = REMOTE_STATUS[seen.status] ?? "failed";
    if (status === "off") this.pairing = null;
    this.host.remote({ status, url: null, name: seen.serverName ?? null, reason: null, code: this.pairing });
  }

  readonly mcp: McpSeat = {
    list: async () => {
      const data: Json[] = [];
      let cursor: string | null = null;
      do {
        const page: Json = await this.rpc!.request("mcpServerStatus/list", { threadId: this.threadId, cursor });
        data.push(...(page.data ?? []));
        cursor = page.nextCursor ?? null;
      } while (cursor);
      const servers = data.map((raw) => mcpServer(raw, this.signing.get(raw.name)?.waiting === true, this.signing.get(raw.name)?.error ?? null));
      return { type: "mcp_list", source: "pane", profile: null, servers, problems: [], claude_json: "" };
    },
    toggle: async (name, enabled) => {
      const key = /^[\w-]+$/.test(name) ? name : JSON.stringify(name);
      await this.rpc!.request("config/value/write", { keyPath: `mcp_servers.${key}.enabled`, value: enabled, mergeStrategy: "upsert" });
      await this.reloadMcp();
    },
    reconnect: async () => await this.reloadMcp(),
    signIn: async (name): Promise<McpSignIn> => {
      const { authorizationUrl } = await this.rpc!.request("mcpServer/oauth/login", { name, threadId: this.threadId });
      if (this.signing.get(name)?.waiting !== false) this.signing.set(name, { waiting: true, error: null });
      return { type: "mcp_sign_in", url: String(authorizationUrl) };
    },
  };

  private async reloadMcp(): Promise<void> {
    await this.rpc!.request("config/mcpServer/reload", undefined);
  }

  close(): void {
    if (this.looking) clearTimeout(this.looking);
    for (const aside of this.asides.values()) aside.finish("closed");
    this.rpc?.close();
  }

  private async lookTerminals(): Promise<void> {
    if (this.looking) clearTimeout(this.looking);
    this.looking = null;
    const { data = [] } = await this.rpc!.request("thread/backgroundTerminals/list", { threadId: this.threadId }).catch(() => ({ data: [] }));
    this.host.tasks((data as Json[]).map((item) => ({ id: String(item.processId), command: commandLine(String(item.command)) })));
    if (data.length === 0) return;
    this.looking = setTimeout(() => void this.lookTerminals(), TERMINALS_LOOK_MS);
    this.looking.unref();
  }

  private async loadSkills(): Promise<void> {
    const { data = [] } = await this.rpc!.request("skills/list", { cwds: [this.cwd] }).catch(() => ({ data: [] }));
    const found = (data as Json[]).flatMap((entry) => (entry.skills ?? []) as Json[]).filter((skill) => skill.enabled);
    this.skills = new Map(found.map((skill) => [String(skill.name), String(skill.path)]));
    this.host.update({ commands: found.map((skill) => ({ name: String(skill.name), description: String(skill.shortDescription ?? skill.description ?? ""), argumentHint: "" })) });
  }

  private async turn(start: () => Promise<Json>): Promise<TurnEnd> {
    this.stopping = false;
    return await new Promise<TurnEnd>((resolve, reject) => {
      const going: Going = {
        id: null,
        mode: this.mode.id,
        finish: (end) => {
          if (this.going !== going) return;
          this.going = null;
          this.host.update({ turnMode: null });
          resolve(end);
        },
      };
      this.going = going;
      start().then(
        ({ turn }) => {
          if (!turn?.id) return;
          going.id ??= String(turn.id);
          if (this.stopping && this.going === going) void this.interrupt().catch(() => undefined);
        },
        (err: Error) => {
          if (this.going === going) this.going = null;
          this.host.update({ turnMode: null });
          reject(err);
        },
      );
    });
  }

  private async openThread(resume: string | null): Promise<void> {
    const options = { cwd: this.cwd, ...(this.rules ? { developerInstructions: this.rules } : {}), approvalPolicy: this.mode.approval, sandbox: SANDBOX_NAMES[this.mode.sandbox.type as string], ...(this.model ? { model: this.model } : {}) };
    const { thread, model, reasoningEffort } = await this.rpc!.request(resume ? "thread/resume" : "thread/start", resume ? { threadId: resume, ...options } : options);
    this.threadId = String(thread.id);
    this.model = model ?? this.model;
    this.effort ??= reasoningEffort ?? null;
    this.host.writer.usesModel(this.model);
    this.host.update({
      sessionId: this.threadId,
      title: thread.name ?? null,
      model: this.model,
      effort: this.effort,
      mode: this.mode.id,
      modes: modes().flatMap(({ id, name, description }) => (id === PLAN && !this.plans ? [] : [{ id, name, description }])),
      planMode: this.plans ? PLAN : null,
      images: true,
      resumes: true,
    });
    this.order = [];
    this.sent.clear();
    this.children.clear();
    if (resume) this.replay(thread.turns ?? []);
  }

  private replay(turns: Json[]): void {
    const { writer } = this.host;
    this.host.replaying();
    writer.live = false;
    try {
      for (const turn of turns) {
        writer.begin();
        this.order.push(String(turn.id));
        writer.turn = String(turn.id);
        writer.past = typeof turn.startedAt === "number" ? turn.startedAt * 1000 : null;
        for (const item of turn.items ?? []) {
          writer.past = item.startedAtMs ?? writer.past;
          if (item.type === "userMessage") {
            const content = (item.content ?? []) as Json[];
            const uuid = String(item.clientId ?? item.id);
            this.sent.set(uuid, String(turn.id));
            writer.user(content.filter((part) => part.type === "text").map((part) => part.text).join("\n"), content.flatMap((part) => {
              const data = /^data:([^;]+);base64,(.*)$/s.exec(String(part.url ?? ""));
              return part.type === "image" && data ? [{ media_type: data[1]!, data: data[2]! }] : [];
            }), uuid);
          } else this.item(item, true);
        }
        writer.close();
        if (turn.status === "failed" && turn.error?.message) writer.notice("error", String(turn.error.message));
      }
    } finally {
      writer.live = true;
      writer.past = null;
    }
  }

  private async loadModels(): Promise<void> {
    const found: Json[] = [];
    let cursor: string | null = null;
    try {
      do {
        const page: Json = await this.rpc!.request("model/list", { cursor });
        found.push(...(page.data ?? []));
        cursor = page.nextCursor ?? null;
      } while (cursor);
    } catch {
      return;
    }
    this.models = found
      .filter((item) => !item.hidden)
      .map((item) => {
        const levels = ((item.supportedReasoningEfforts ?? []) as Json[]).map((option) => String(option.reasoningEffort));
        return { value: String(item.model), displayName: String(item.displayName ?? item.model), description: String(item.description ?? ""), supportsEffort: levels.length > 0, supportedEffortLevels: levels };
      });
    this.host.update({ models: this.models, efforts: this.models.find((item) => item.value === this.model)?.supportedEffortLevels ?? [] });
  }

  private limits(snapshot: Json | undefined): void {
    const windows: Record<string, { utilization: number; resetsAt: number | null; status: string }> = {};
    this.windows = ([snapshot?.primary, snapshot?.secondary] as (Json | null | undefined)[]).filter((window): window is Json => !!window);
    for (const window of this.windows) {
      const name = LIMIT_WINDOWS[Number(window.windowDurationMins)];
      if (name) windows[name] = { utilization: Number(window.usedPercent) / 100, resetsAt: window.resetsAt ?? null, status: "allowed" };
    }
    if (Object.keys(windows).length > 0) this.host.writer.limits(windows);
  }

  private notified(method: string, params: Json): void {
    if (method === "account/rateLimits/updated") return this.limits(params.rateLimits);
    if (method === "serverRequest/resolved") return void this.asks.get(params.requestId)?.abort();
    if (method === "mcpServer/oauthLogin/completed") return this.signedIn(params);
    if (method === "remoteControl/status/changed") return this.tellRemote(params);
    if (params.threadId && params.threadId !== this.threadId) return this.elsewhere(method, params);
    const { writer } = this.host;
    switch (method) {
      case "turn/started":
        if (this.going) this.going.id = String(params.turn.id);
        this.order.push(String(params.turn.id));
        writer.begin();
        writer.turn = String(params.turn.id);
        break;
      case "turn/completed":
        this.completed(params.turn);
        break;
      case "item/started":
      case "item/completed":
        this.item(params.item, method === "item/completed");
        break;
      case "item/agentMessage/delta":
        this.said.add(params.itemId);
        writer.say("text", params.delta);
        break;
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
        this.said.add(params.itemId);
        writer.say("thinking", params.delta);
        break;
      case "item/reasoning/summaryPartAdded":
        if (params.summaryIndex > 0) writer.say("thinking", "\n\n");
        break;
      case "item/fileChange/patchUpdated":
        this.changes.set(params.itemId, params.changes);
        break;
      case "turn/plan/updated":
        writer.plan((params.plan as Json[]).map(({ step, status }) => ({ text: String(step), status: PLAN_STATUS[status] ?? "pending" })));
        break;
      case "thread/tokenUsage/updated":
        this.host.usage({ used: params.tokenUsage.last?.totalTokens ?? null, window: params.tokenUsage.modelContextWindow ?? null });
        break;
      case "thread/name/updated":
        this.host.update({ title: params.threadName ?? null });
        break;
      case "model/rerouted":
        writer.notice("info", tr("agent.answering_with_model", { model: params.toModel }));
        break;
      case "warning":
        writer.notice("warning", String(params.message));
        break;
      case "error":
        if (params.willRetry) writer.passing(String(params.error?.message ?? ""), "warning");
        break;
      default:
        break;
    }
  }

  private signedIn({ name, success, error }: Json): void {
    this.signing.set(String(name), { waiting: false, error: success ? null : String(error ?? "") });
    if (success) this.reloadMcp().catch((err: Error) => this.host.broken(err));
  }

  private elsewhere(method: string, params: Json): void {
    const aside = this.asides.get(params.threadId);
    if (aside) {
      if (method === "item/completed" && params.item.type === "agentMessage") aside.text += `${params.item.text}\n`;
      else if (method === "turn/completed") aside.finish(params.turn.status === "completed" ? null : String(params.turn.error?.message ?? params.turn.status));
      return;
    }
    if (method !== "item/started" && method !== "item/completed") return;
    const child = this.children.get(params.threadId);
    if (child) this.item(params.item, method === "item/completed", child.writer, `${params.threadId}:`);
    else this.early.set(params.threadId, [...(this.early.get(params.threadId) ?? []), [method, params]]);
  }

  private adopt(threadId: string, callId: string, name: string, status: LinkHelper["status"]): void {
    const known = this.children.get(threadId);
    if (known) known.helper = { ...known.helper, status };
    else this.children.set(threadId, { writer: this.host.writer.under(callId), helper: { id: threadId, name, status } });
    this.host.helpers([...this.children.values()].map(({ helper }) => helper));
    const waiting = this.early.get(threadId) ?? [];
    this.early.delete(threadId);
    for (const [method, params] of waiting) this.elsewhere(method, params);
  }

  private limitOf(): TurnEnd["limit"] {
    const full = this.windows.filter((window) => Number(window.usedPercent) >= FULL_PERCENT && typeof window.resetsAt === "number").sort((a, b) => b.resetsAt - a.resetsAt)[0];
    return { kind: full ? (LIMIT_WINDOWS[Number(full.windowDurationMins)] ?? null) : null, resets_at: full?.resetsAt ?? null };
  }

  private completed(turn: Json): void {
    this.said.clear();
    void this.lookTerminals();
    if (!this.going || (this.going.id && this.going.id !== turn.id)) return;
    if (turn.status === "interrupted") return this.going.finish({ status: "interrupted", error: null });
    if (turn.status !== "failed") return this.going.finish({ status: "done", error: null });
    const error = turn.error?.codexErrorInfo === "unauthorized" ? new LoginNeeded(this.config.name, this.config.login).message : String(turn.error?.message ?? "");
    this.going.finish({ status: "failed", error, ...(turn.error?.codexErrorInfo === "usageLimitExceeded" ? { limit: this.limitOf() } : {}) });
  }

  private item(item: Json, done: boolean, writer: LinkWriter = this.host.writer, prefix = ""): void {
    const key = `${prefix}${item.id}`;
    switch (item.type) {
      case "plan":
        if (!done) break;
        writer.tool(key, "Plan", { plan: String(item.text ?? "") });
        if (writer.live && this.mode.id === PLAN) this.proposed = { id: key, text: String(item.text ?? "") };
        else writer.result(key, [], false);
        break;
      case "agentMessage":
        if (done) writer.whole("text", String(item.text ?? ""));
        break;
      case "reasoning": {
        const text = [...(item.summary ?? []), ...((item.summary ?? []).length === 0 ? (item.content ?? []) : [])].join("\n\n");
        if (done) writer.whole("thinking", this.said.has(item.id) ? "" : text);
        break;
      }
      case "commandExecution":
        writer.tool(key, "Bash", { command: commandLine(String(item.command)) });
        if (done) writer.result(key, [{ text: item.status === "declined" ? tr("agent.not_run") : String(item.aggregatedOutput ?? "") }], item.status !== "completed" || (item.exitCode ?? 0) !== 0);
        break;
      case "fileChange":
        this.changes.set(item.id, item.changes);
        this.showChanges(writer, key, item.changes, done ? item.status : null);
        break;
      case "mcpToolCall":
        writer.tool(key, `mcp__${item.server}__${item.tool}`, item.arguments && typeof item.arguments === "object" ? item.arguments : {});
        if (done) writer.result(key, item.error ? [{ text: String(item.error.message) }] : resultParts(item.result?.content), item.status !== "completed");
        break;
      case "dynamicToolCall":
        writer.tool(key, String(item.tool), item.arguments && typeof item.arguments === "object" ? item.arguments : {});
        if (done) writer.result(key, ((item.contentItems ?? []) as Json[]).map((part) => ({ text: String(part.text ?? "") })), item.success === false);
        break;
      case "webSearch":
        if (!done) break;
        writer.tool(key, "WebSearch", { query: String(item.query ?? "") });
        writer.result(key, [], false);
        break;
      case "imageView":
        writer.tool(key, "Read", { file_path: String(item.path) });
        if (done) writer.result(key, [], false);
        break;
      case "collabAgentToolCall": {
        const states = (item.agentsStates ?? {}) as Record<string, Json>;
        const spawns = item.tool === "spawnAgent";
        const name = String(item.prompt ?? item.tool).split("\n")[0]!.slice(0, 80);
        writer.tool(key, spawns ? "Agent" : String(item.tool), { description: name, prompt: String(item.prompt ?? "") });
        for (const child of item.receiverThreadIds as string[]) if (spawns || this.children.has(child)) this.adopt(child, key, name, HELPER_STATUS[states[child]?.status] ?? "working");
        if (done) writer.result(key, Object.values(states).flatMap((state) => (state?.message ? [{ text: String(state.message) }] : [])), item.status === "failed");
        break;
      }
      case "subAgentActivity":
        if (item.kind === "started") {
          writer.tool(key, "Agent", { description: String(item.agentPath) });
          writer.result(key, [], false);
        }
        this.adopt(String(item.agentThreadId), key, String(item.agentPath), ACTIVITY_STATUS[item.kind] ?? "working");
        break;
      case "contextCompaction":
        if (done) writer.compacted(!this.compacting);
        break;
      default:
        break;
    }
  }

  private showChanges(writer: LinkWriter, id: string, changes: Json[], status: string | null): void {
    changes.forEach((change, index) => {
      const key = index === 0 ? id : `${id}#${index}`;
      const added = change.kind?.type === "add";
      const hunks = changeHunks(change);
      writer.tool(key, added ? "Write" : "Edit", { file_path: String(change.path), ...(change.kind?.move_path ? { moved_to: String(change.kind.move_path) } : {}) });
      if (!status) return;
      const failed = status !== "completed";
      writer.result(key, [{ text: status === "declined" ? tr("agent.not_edited") : failed ? tr("agent.couldnt_edit") : "" }], failed, failed ? null : hunks);
    });
  }

  private async asked(method: string, params: Json, id: RpcId): Promise<unknown> {
    const stop = new AbortController();
    this.asks.set(id, stop);
    try {
      switch (method) {
        case "item/commandExecution/requestApproval":
          return { decision: await this.approveCommand(params, stop.signal) };
        case "item/fileChange/requestApproval":
          return { decision: await this.approveChange(params, stop.signal) };
        case "item/permissions/requestApproval":
          return await this.approvePermissions(params, stop.signal);
        case "item/tool/requestUserInput":
          return { answers: await this.askUser(params, stop.signal) };
        case "mcpServer/elicitation/request":
          return await this.elicit(params, stop.signal);
        default:
          throw new RpcError(`${method} is not supported`, METHOD_NOT_FOUND);
      }
    } finally {
      this.asks.delete(id);
    }
  }

  private decision(answer: AskAnswer | null): string {
    return answer?.choice ?? "cancel";
  }

  private async approveCommand(params: Json, signal: AbortSignal): Promise<string> {
    const place = params.networkApprovalContext?.host ? tr("agent.wants_to_connect", { host: params.networkApprovalContext.host }) : null;
    const input = { command: commandLine(String(params.command ?? "")), ...(params.cwd ? { cwd: params.cwd } : {}) };
    return this.decision(await this.host.ask({ kind: "permission", toolName: "Bash", toolUseId: params.itemId, input, title: null, description: [params.reason, place].filter(Boolean).join("\n") || null, choices: approvals(), payload: null }, signal));
  }

  private async approveChange(params: Json, signal: AbortSignal): Promise<string> {
    const changes = (this.changes.get(params.itemId) ?? []).map((change) => ({ path: String(change.path), hunks: changeHunks(change) }));
    const input = { file_path: changes[0]?.path ?? params.grantRoot ?? "", changes, ...(params.grantRoot ? { received: { grantRoot: params.grantRoot } } : {}) };
    return this.decision(await this.host.ask({ kind: "permission", toolName: "Edit", toolUseId: params.itemId, input, title: null, description: params.reason ?? null, choices: approvals(), payload: null }, signal));
  }

  private async approvePermissions(params: Json, signal: AbortSignal): Promise<unknown> {
    const choices: AskChoice[] = [
      { id: "turn", name: tr("agent.allow_this_answer"), kind: "allow" },
      { id: "session", name: tr("agent.allow_in_conversation"), kind: "allow_always" },
      { id: "deny", name: tr("agent.deny"), kind: "deny" },
    ];
    const answer = await this.host.ask({ kind: "permission", toolName: tr("agent.more_permissions"), toolUseId: params.itemId, input: { cwd: params.cwd, ...params.permissions }, title: null, description: params.reason, choices, payload: null }, signal);
    if (answer?.choice !== "turn" && answer?.choice !== "session") return { permissions: {}, scope: "turn" };
    const { network, fileSystem } = params.permissions as Json;
    return { permissions: { ...(network ? { network } : {}), ...(fileSystem ? { fileSystem } : {}) }, scope: answer.choice };
  }

  private async askUser(params: Json, signal: AbortSignal): Promise<Record<string, { answers: string[] }>> {
    const questions = params.questions as Json[];
    const input = { questions: questions.map(({ header, question, options }) => ({ header, question, options: options ?? [], multiSelect: false })) };
    const answer = await this.host.ask({ kind: "permission", toolName: "AskUserQuestion", toolUseId: params.itemId, input, title: null, description: null, choices: [], payload: null }, signal);
    const said = ((answer?.result.updatedInput as Json | undefined)?.answers ?? {}) as Record<string, string>;
    return Object.fromEntries(questions.flatMap(({ id, question }) => (said[question] === undefined ? [] : [[id, { answers: [said[question]!] }]])));
  }

  private async elicit(params: Json, signal: AbortSignal): Promise<unknown> {
    const { serverName, message, requestedSchema, url } = params;
    const payload = { serverName, message, mode: params.mode === "url" ? "url" : "form", requestedSchema, url };
    const answer = await this.host.ask({ kind: "elicitation", toolName: "mcp_elicitation", toolUseId: null, input: {}, title: serverName, description: message, choices: [], payload }, signal);
    return { action: answer?.result.action ?? "cancel", content: answer?.result.content ?? null, _meta: null };
  }
}
