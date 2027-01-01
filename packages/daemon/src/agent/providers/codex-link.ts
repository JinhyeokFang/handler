import { tr } from "@handler/shared/i18n";
import type { AgentUiImage } from "@handler/shared";
import { HANDLER_VERSION } from "@handler/shared";
import { LoginNeeded, type AgentLink, type AskAnswer, type AskChoice, type LinkChoice, type LinkConfig, type LinkHost, type LinkModel, type LinkStart, type SavedTalk, type TurnEnd } from "./link.js";
import { hunksOfDiff, wholeFile, type Hunk } from "./patch.js";
import { METHOD_NOT_FOUND, RpcError, RpcProcess, type RpcId } from "./rpc.js";
import type { ResultPart } from "./talk-writer.js";

type Json = Record<string, any>;

interface Mode extends LinkChoice {
  approval: string;
  sandbox: Json;
}

const WORKSPACE = { type: "workspaceWrite", writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };

const modes = (): Mode[] => [
  { id: "ask", name: tr("agent.mode_ask"), description: tr("agent.mode_ask_detail"), approval: "untrusted", sandbox: WORKSPACE },
  { id: "edit", name: tr("agent.mode_edit"), description: tr("agent.mode_edit_detail"), approval: "on-request", sandbox: WORKSPACE },
  { id: "read", name: tr("agent.mode_read"), description: tr("agent.mode_read_detail"), approval: "on-request", sandbox: { type: "readOnly", networkAccess: false } },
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

function inputOf(text: string, images: AgentUiImage[]): Json[] {
  return [...images.map(({ media_type, data }) => ({ type: "image", url: `data:${media_type};base64,${data}` })), ...(text ? [{ type: "text", text, text_elements: [] }] : [])];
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

  constructor(
    private readonly config: LinkConfig,
    private readonly host: LinkHost,
  ) {}

  get pid(): number | null {
    return this.rpc?.pid ?? null;
  }

  async start({ resume, model, effort, mode }: LinkStart): Promise<void> {
    this.mode = modes().find((item) => item.id === mode) ?? this.mode;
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
    await rpc.request("initialize", { clientInfo: { name: "handler", title: "Handler", version: HANDLER_VERSION }, capabilities: { experimentalApi: false, requestAttestation: false } });
    rpc.notify("initialized");
    const { account, requiresOpenaiAuth } = await rpc.request("account/read", { refreshToken: false });
    if (!account && requiresOpenaiAuth) throw new LoginNeeded(this.config.name, this.config.login);
    this.model = model;
    this.effort = effort;
    await this.openThread(resume);
    this.loadModels().catch((error: Error) => this.host.broken(error));
    rpc
      .request("account/rateLimits/read", undefined)
      .then(({ rateLimits }) => rateLimits, () => undefined)
      .then((limits) => this.limits(limits))
      .catch((error: Error) => this.host.broken(error));
  }

  async send(text: string, images: AgentUiImage[]): Promise<TurnEnd> {
    return await this.turn(() =>
      this.rpc!.request("turn/start", {
        threadId: this.threadId,
        input: inputOf(text, images),
        approvalPolicy: this.mode.approval,
        sandboxPolicy: this.mode.sandbox,
        ...(this.model ? { model: this.model } : {}),
        ...(this.effort ? { effort: this.effort } : {}),
      }),
    );
  }

  async steer(text: string, images: AgentUiImage[]): Promise<boolean> {
    const turnId = this.going?.id;
    if (!turnId || this.stopping || this.going?.mode !== this.mode.id) return false;
    try {
      await this.rpc!.request("turn/steer", { threadId: this.threadId, input: inputOf(text, images), expectedTurnId: turnId });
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

  close(): void {
    this.rpc?.close();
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
    const options = { cwd: this.config.cwd, approvalPolicy: this.mode.approval, sandbox: SANDBOX_NAMES[this.mode.sandbox.type as string], ...(this.model ? { model: this.model } : {}) };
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
      modes: modes().map(({ id, name, description }) => ({ id, name, description })),
      features: { images: true, resume: true, sessions: true, fork: true, compact: true },
    });
    if (resume) this.replay(thread.turns ?? []);
  }

  private replay(turns: Json[]): void {
    const { writer } = this.host;
    this.host.replaying();
    writer.live = false;
    try {
      for (const turn of turns) {
        writer.begin();
        writer.past = typeof turn.startedAt === "number" ? turn.startedAt * 1000 : null;
        for (const item of turn.items ?? []) {
          writer.past = item.startedAtMs ?? writer.past;
          if (item.type === "userMessage") {
            const content = (item.content ?? []) as Json[];
            writer.user(content.filter((part) => part.type === "text").map((part) => part.text).join("\n"), content.flatMap((part) => {
              const data = /^data:([^;]+);base64,(.*)$/s.exec(String(part.url ?? ""));
              return part.type === "image" && data ? [{ media_type: data[1]!, data: data[2]! }] : [];
            }));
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
    for (const window of [snapshot?.primary, snapshot?.secondary] as (Json | null | undefined)[]) {
      const name = LIMIT_WINDOWS[Number(window?.windowDurationMins)];
      if (window && name) windows[name] = { utilization: Number(window.usedPercent) / 100, resetsAt: window.resetsAt ?? null, status: "allowed" };
    }
    if (Object.keys(windows).length > 0) this.host.writer.limits(windows);
  }

  private notified(method: string, params: Json): void {
    if (method === "account/rateLimits/updated") return this.limits(params.rateLimits);
    if (method === "serverRequest/resolved") return void this.asks.get(params.requestId)?.abort();
    if (params.threadId && params.threadId !== this.threadId) return;
    const { writer } = this.host;
    switch (method) {
      case "turn/started":
        if (this.going) this.going.id = String(params.turn.id);
        writer.begin();
        break;
      case "turn/completed":
        this.completed(params.turn);
        break;
      case "item/started":
      case "item/completed":
        this.item(params.item, method === "item/completed");
        break;
      case "item/agentMessage/delta":
      case "item/plan/delta":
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

  private completed(turn: Json): void {
    this.said.clear();
    if (!this.going || (this.going.id && this.going.id !== turn.id)) return;
    if (turn.status === "interrupted") return this.going.finish({ status: "interrupted", error: null });
    if (turn.status !== "failed") return this.going.finish({ status: "done", error: null });
    const error = turn.error?.codexErrorInfo === "unauthorized" ? new LoginNeeded(this.config.name, this.config.login).message : String(turn.error?.message ?? "");
    this.going.finish({ status: "failed", error });
  }

  private item(item: Json, done: boolean): void {
    const { writer } = this.host;
    switch (item.type) {
      case "agentMessage":
      case "plan":
        if (done) writer.whole("text", String(item.text ?? ""));
        break;
      case "reasoning": {
        const text = [...(item.summary ?? []), ...((item.summary ?? []).length === 0 ? (item.content ?? []) : [])].join("\n\n");
        if (done) writer.whole("thinking", this.said.has(item.id) ? "" : text);
        break;
      }
      case "commandExecution":
        writer.tool(item.id, "Bash", { command: commandLine(String(item.command)) });
        if (done) writer.result(item.id, [{ text: item.status === "declined" ? tr("agent.not_run") : String(item.aggregatedOutput ?? "") }], item.status !== "completed" || (item.exitCode ?? 0) !== 0);
        break;
      case "fileChange":
        this.changes.set(item.id, item.changes);
        if (done) this.showChanges(item.id, item.changes, item.status);
        break;
      case "mcpToolCall":
        writer.tool(item.id, `mcp__${item.server}__${item.tool}`, item.arguments && typeof item.arguments === "object" ? item.arguments : {});
        if (done) writer.result(item.id, item.error ? [{ text: String(item.error.message) }] : resultParts(item.result?.content), item.status !== "completed");
        break;
      case "dynamicToolCall":
        writer.tool(item.id, String(item.tool), item.arguments && typeof item.arguments === "object" ? item.arguments : {});
        if (done) writer.result(item.id, ((item.contentItems ?? []) as Json[]).map((part) => ({ text: String(part.text ?? "") })), item.success === false);
        break;
      case "webSearch":
        if (!done) break;
        writer.tool(item.id, "WebSearch", { query: String(item.query ?? "") });
        writer.result(item.id, [], false);
        break;
      case "imageView":
        writer.tool(item.id, "Read", { file_path: String(item.path) });
        if (done) writer.result(item.id, [], false);
        break;
      case "collabAgentToolCall":
        writer.tool(item.id, "Agent", { description: String(item.tool), prompt: String(item.prompt ?? "") });
        if (done) writer.result(item.id, Object.values((item.agentsStates ?? {}) as Record<string, Json>).flatMap((state) => (state?.message ? [{ text: String(state.message) }] : [])), item.status === "failed");
        break;
      case "contextCompaction":
        if (done) writer.compacted(!this.compacting);
        break;
      default:
        break;
    }
  }

  private showChanges(id: string, changes: Json[], status: string): void {
    const { writer } = this.host;
    changes.forEach((change, index) => {
      const key = index === 0 ? id : `${id}#${index}`;
      const added = change.kind?.type === "add";
      const hunks = changeHunks(change);
      writer.tool(key, added ? "Write" : "Edit", { file_path: String(change.path), ...(change.kind?.move_path ? { moved_to: String(change.kind.move_path) } : {}) });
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
