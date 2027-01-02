import { tr } from "@handler/shared/i18n";
import type { AgentUiImage } from "@handler/shared";
import { rememberAside } from "./asides.js";
import { type AgentLink, type AskChoice, type LinkConfig, type LinkHost, type LinkStart, type PromptSpot, type RewindSeat, type TurnEnd } from "./link.js";
import { LineProcess } from "./line-process.js";
import { hunksBetween, hunksOfDiff, wholeFile, type Hunk } from "./patch.js";
import { withoutNotes, type ResultPart } from "./talk-writer.js";

type Json = Record<string, any>;

const TOOL_NAMES: Record<string, string> = { bash: "Bash", read: "Read", edit: "Edit", write: "Write", grep: "Grep", find: "Glob", ls: "Glob" };

function parts(content: unknown): ResultPart[] {
  if (typeof content === "string") return [{ text: content }];
  if (!Array.isArray(content)) return [];
  return (content as Json[]).map((part) => (part.type === "image" ? { image: { media_type: String(part.mimeType), data: String(part.data) } } : { text: String(part.text ?? "") }));
}

function spoken(content: unknown): { text: string; images: AgentUiImage[] } {
  const said = parts(content);
  return { text: said.flatMap((part) => part.text ?? []).join("\n"), images: said.flatMap((part) => part.image ?? []) };
}

function inputOf(tool: string, args: Json): Record<string, unknown> {
  const { path, ...rest } = args;
  if (tool === "read" || tool === "edit" || tool === "write") return { file_path: String(path ?? ""), ...(tool === "read" ? rest : {}) };
  if (tool === "find" || tool === "ls") return { pattern: String(args.pattern ?? path ?? "."), ...(path ? { path } : {}) };
  return args;
}

function hunksOf(tool: string, args: Json, details: Json | undefined): Hunk[] | null {
  if (tool === "write") return wholeFile(String(args.content ?? ""), "+");
  if (tool !== "edit") return null;
  const found = typeof details?.patch === "string" ? hunksOfDiff(details.patch) : [];
  if (found.length > 0) return found;
  const edits: Json[] = Array.isArray(args.edits) ? args.edits : [args];
  return edits.flatMap((edit) => hunksBetween(String(edit.oldText ?? ""), String(edit.newText ?? "")));
}

export class PiLink implements AgentLink {
  private process: LineProcess | null = null;
  private readonly waiting = new Map<string, { resolve: (data: Json) => void; reject: (err: Error) => void }>();
  private readonly args = new Map<string, Json>();
  private nextId = 0;
  private finish: ((end: TurnEnd) => void) | null = null;
  private failure: string | null = null;
  private sessionId: string | null = null;
  private sessionFile: string | null = null;
  readonly takesRules = true;

  constructor(
    private readonly config: LinkConfig,
    private readonly host: LinkHost,
  ) {}

  get pid(): number | null {
    return this.process?.pid ?? null;
  }

  async start({ resume, model, effort, rules = null }: LinkStart): Promise<void> {
    this.process = new LineProcess(this.config.command, [...this.config.args, ...(resume ? ["--session", resume] : []), ...(rules ? ["--append-system-prompt", rules] : [])], this.config, {
      line: (record) => this.receive(record),
      broken: (error) => this.host.broken(error),
      exit: (reason) => {
        for (const { reject } of this.waiting.values()) reject(new Error(reason ?? "closed"));
        this.waiting.clear();
        this.finish?.({ status: "failed", error: reason });
        this.host.exited(reason);
      },
    });
    await this.refresh();
    if (model) await this.setModel(model);
    if (effort) await this.setEffort(effort);
    if (resume) this.replay((await this.command("get_messages")).messages ?? []);
    const [{ models = [] }, { commands = [] }] = await Promise.all([this.command("get_available_models"), this.command("get_commands")]);
    const { levels = [] } = await this.command("get_available_thinking_levels");
    this.host.update({
      models: (models as Json[]).map((item) => ({ value: `${item.provider}/${item.id}`, displayName: String(item.name ?? item.id), description: String(item.provider), supportsEffort: item.reasoning === true, supportedEffortLevels: item.reasoning === true ? levels : [] })),
      commands: (commands as Json[]).map((item) => ({ name: String(item.name), description: String(item.description ?? ""), argumentHint: "" })),
      efforts: levels,
      images: true,
      resumes: true,
    });
  }

  async send(text: string, images: AgentUiImage[]): Promise<TurnEnd> {
    this.host.writer.begin();
    return await this.turn(async () => (await this.command("prompt", { message: text, ...this.pictures(images) })).disposition === "handled");
  }

  async steer(text: string, images: AgentUiImage[]): Promise<boolean> {
    if (!this.finish) return false;
    return await this.command("steer", { message: text, ...this.pictures(images) }).then(() => true, () => false);
  }

  async interrupt(): Promise<void> {
    await this.command("abort");
  }

  async compact(): Promise<TurnEnd> {
    return await this.turn(async () => {
      await this.command("compact");
      return true;
    });
  }

  async reset(): Promise<void> {
    await this.command("new_session");
    await this.refresh();
  }

  async setModel(model: string): Promise<void> {
    const at = model.indexOf("/");
    await this.command("set_model", { provider: model.slice(0, at), modelId: model.slice(at + 1) });
    const { levels = [] } = await this.command("get_available_thinking_levels");
    this.host.writer.usesModel(model);
    this.host.update({ model, efforts: levels });
  }

  async setEffort(effort: string): Promise<void> {
    await this.command("set_thinking_level", { level: effort });
    this.host.update({ effort });
  }

  readonly steersApart = true;

  readonly rewind: RewindSeat = {
    files: false,
    to: async (spot) => {
      await this.branch(spot);
      await this.refresh();
    },
  };

  async fork(): Promise<string> {
    return await this.away(() => this.command("clone"));
  }

  async forkAt(_uuid: string, spot: PromptSpot | null): Promise<string | null> {
    return await this.away(() => this.branch(spot));
  }

  async aside(question: string, withTalk: boolean): Promise<string> {
    const args = [...this.config.args, "--no-tools", ...(withTalk && this.sessionId ? ["--fork", this.sessionId] : ["--no-session"])];
    let answer = "";
    let asking: LineProcess | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        asking = new LineProcess(this.config.command, args, this.config, {
          line: (record: Json) => {
            if (record.type === "response" && record.command === "get_state" && withTalk) rememberAside(String(record.data?.sessionId));
            else if (record.type === "response" && !record.success) reject(new Error(String(record.error)));
            else if (record.type === "message_end" && record.message?.role === "assistant") answer = spoken(record.message.content).text || answer;
            else if (record.type === "extension_ui_request") asking!.write({ type: "extension_ui_response", id: record.id, cancelled: true });
            else if (record.type === "agent_settled") resolve();
          },
          broken: reject,
          exit: (reason) => reject(new Error(reason ?? "closed")),
        });
        asking.write({ id: "a1", type: "get_state" });
        asking.write({ id: "a2", type: "prompt", message: question });
      });
      return answer.trim();
    } finally {
      (asking as LineProcess | null)?.close();
    }
  }

  private async entryAt({ after, text }: PromptSpot): Promise<Json> {
    const { messages = [] } = await this.command("get_fork_messages");
    const said = (entry: Json) => withoutNotes(String(entry.text)).trim();
    const near = (messages as Json[]).at(-1 - after);
    if (near && (said(near) === text.trim() || text.startsWith("/"))) return near;
    const [same, ...others] = (messages as Json[]).filter((entry) => said(entry) === text.trim());
    if (!same || others.length > 0) throw new Error(tr("agent.no_such_message"));
    return same;
  }

  private async branch(spot: PromptSpot | null): Promise<void> {
    const entry = spot && (await this.entryAt(spot));
    const { cancelled } = entry ? await this.command("fork", { entryId: entry.entryId }) : await this.command("clone");
    if (cancelled) throw new Error(tr("agent.cant_be_duplicated", { agent: this.config.name }));
  }

  private async away(change: () => Promise<unknown>): Promise<string> {
    if (this.finish) throw new Error(tr("agent.still_answering", { agent: this.config.name }));
    const back = this.sessionFile;
    await change();
    const { sessionId } = await this.command("get_state");
    await this.command("switch_session", { sessionPath: back });
    return String(sessionId);
  }

  close(): void {
    this.process?.close();
  }

  private pictures(images: AgentUiImage[]): Json {
    return images.length > 0 ? { images: images.map(({ media_type, data }) => ({ type: "image", data, mimeType: media_type })) } : {};
  }

  private async turn(start: () => Promise<boolean>): Promise<TurnEnd> {
    this.failure = null;
    return await new Promise<TurnEnd>((resolve, reject) => {
      const finish = (end: TurnEnd) => {
        if (this.finish !== finish) return;
        this.finish = null;
        resolve(end);
      };
      this.finish = finish;
      start().then(
        (over) => over && finish({ status: "done", error: null }),
        (err: Error) => {
          if (this.finish === finish) this.finish = null;
          reject(err);
        },
      );
    });
  }

  private command(type: string, values: Json = {}): Promise<Json> {
    const id = `h${(this.nextId += 1)}`;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.process!.write({ id, type, ...values });
    });
  }

  private async refresh(): Promise<void> {
    const state = await this.command("get_state");
    const model = state.model ? `${state.model.provider}/${state.model.id}` : null;
    this.sessionId = state.sessionId ?? null;
    this.sessionFile = state.sessionFile ?? null;
    this.host.writer.usesModel(model);
    this.host.update({ sessionId: state.sessionId ?? null, title: state.sessionName ?? null, model, effort: state.thinkingLevel ?? null });
  }

  private replay(messages: Json[]): void {
    const { writer } = this.host;
    this.host.replaying();
    writer.live = false;
    try {
      for (const message of messages) {
        writer.past = typeof message.timestamp === "number" ? message.timestamp : null;
        if (message.role === "user") {
          const { text, images } = spoken(message.content);
          writer.user(text, images);
        } else if (message.role === "assistant") {
          for (const block of (message.content ?? []) as Json[]) {
            if (block.type === "text") writer.whole("text", String(block.text));
            else if (block.type === "thinking") writer.whole("thinking", String(block.thinking));
            else if (block.type === "toolCall") this.began(String(block.id), String(block.name), block.arguments ?? {});
          }
        } else if (message.role === "toolResult") this.ended(String(message.toolCallId), String(message.toolName), message, message.isError === true);
        else if (message.role === "compactionSummary") writer.compacted(true);
      }
      writer.close();
    } finally {
      writer.live = true;
      writer.past = null;
    }
  }

  private began(id: string, tool: string, args: Json): void {
    this.args.set(id, args);
    this.host.writer.tool(id, TOOL_NAMES[tool] ?? tool, inputOf(tool, args));
  }

  private ended(id: string, tool: string, result: Json, failed: boolean): void {
    const args = this.args.get(id) ?? {};
    this.args.delete(id);
    this.host.writer.result(id, parts(result.content), failed, failed ? null : hunksOf(tool, args, result.details));
  }

  private receive(record: Json): void {
    const { writer } = this.host;
    switch (record.type) {
      case "response": {
        const waiter = this.waiting.get(record.id);
        if (!waiter) break;
        this.waiting.delete(record.id);
        if (record.success) waiter.resolve(record.data ?? {});
        else waiter.reject(new Error(String(record.error ?? record.command)));
        break;
      }
      case "message_update": {
        const event = record.assistantMessageEvent as Json;
        if (event.type === "text_delta") writer.say("text", String(event.delta));
        else if (event.type === "thinking_delta") writer.say("thinking", String(event.delta));
        else if (event.type === "text_end" || event.type === "thinking_end") writer.close();
        break;
      }
      case "message_end":
        if (record.message?.role !== "assistant") break;
        writer.close();
        this.failure = record.message.stopReason === "error" ? String(record.message.errorMessage ?? "error") : null;
        break;
      case "tool_execution_start":
        this.began(String(record.toolCallId), String(record.toolName), record.args ?? {});
        break;
      case "tool_execution_end":
        this.ended(String(record.toolCallId), String(record.toolName), record.result ?? {}, record.isError === true);
        break;
      case "agent_settled":
        void this.settled(record.aborted === true);
        break;
      case "compaction_end":
        if (record.result) writer.compacted(record.reason !== "manual");
        else if (record.errorMessage) writer.notice("error", String(record.errorMessage));
        break;
      case "auto_retry_start":
        writer.passing(String(record.errorMessage), "warning");
        break;
      case "session_info_changed":
        this.host.update({ title: record.name ?? null });
        break;
      case "thinking_level_changed":
        this.host.update({ effort: record.level });
        break;
      case "extension_error":
        writer.notice("warning", String(record.error));
        break;
      case "extension_ui_request":
        this.uiAsked(record).catch((error: Error) => {
          this.process!.write({ type: "extension_ui_response", id: record.id, cancelled: true });
          this.host.broken(error);
        });
        break;
      default:
        break;
    }
  }

  private async settled(aborted: boolean): Promise<void> {
    const finish = this.finish;
    const failure = this.failure;
    try {
      const { contextUsage, cost } = await this.command("get_session_stats");
      this.host.usage({ used: contextUsage?.tokens ?? null, window: contextUsage?.contextWindow ?? null, cost: cost ?? null });
    } catch {
      this.host.usage({ used: null });
    }
    finish?.(aborted ? { status: "interrupted", error: null } : { status: failure ? "failed" : "done", error: failure });
  }

  private async uiAsked(ask: Json): Promise<void> {
    const reply = (values: Json) => this.process!.write({ type: "extension_ui_response", id: ask.id, ...values });
    const timer = typeof ask.timeout === "number" ? AbortSignal.timeout(ask.timeout) : undefined;
    const choose = async (choices: AskChoice[]) =>
      await this.host.ask({ kind: "permission", toolName: "Pi", toolUseId: null, input: {}, title: String(ask.title ?? ""), description: ask.message ?? null, choices, payload: null }, timer);
    if (ask.method === "notify") {
      this.host.writer.notice(ask.notifyType === "error" || ask.notifyType === "warning" ? ask.notifyType : "info", String(ask.message));
    } else if (ask.method === "select") {
      const options = (ask.options as string[]).map((name, index): AskChoice => ({ id: String(index), name, kind: "choice" }));
      const answer = await choose([...options, { id: "", name: tr("agent.cancel"), kind: "deny" }]);
      reply(answer?.choice ? { value: ask.options[Number(answer.choice)] } : { cancelled: true });
    } else if (ask.method === "confirm") {
      const answer = await choose([{ id: "yes", name: tr("agent.yes"), kind: "allow" }, { id: "no", name: tr("agent.no"), kind: "deny" }]);
      reply(answer?.choice ? { confirmed: answer.choice === "yes" } : { cancelled: true });
    } else if (ask.method === "input" || ask.method === "editor") {
      const requestedSchema = { type: "object", properties: { value: { type: "string", title: ask.title, description: ask.placeholder, default: ask.prefill } } };
      const answer = await this.host.ask({ kind: "elicitation", toolName: "elicitation", toolUseId: null, input: {}, title: this.config.name, description: null, choices: [], payload: { serverName: this.config.name, mode: "form", requestedSchema } }, timer);
      const content = answer?.result.content as Json | undefined;
      reply(answer?.result.action === "accept" ? { value: String(content?.value ?? "") } : { cancelled: true });
    }
  }
}
