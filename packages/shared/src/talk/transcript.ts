import { tr } from "../i18n.js";
import type { AgentUiLaterPicture } from "../agent-pane.js";
import { plainPrompt, speakerOf } from "../speaker.js";
import { onlyWaitsForInbox } from "../agent-pane.js";
import { describeIncoming, taskNotice, type Incoming } from "./incoming.js";
import { limitText, stoppedText, type LimitWindow } from "./limits.js";
import { laterUrl } from "./later.js";
import { Pictures } from "./pictures.js";
import { limitOf, NOTHING_SAID, stopOf, type StopAction, type StopError } from "./stops.js";

type Json = Record<string, any>;

export interface ToolResult {
  text: string;
  images: number;
  imageUrls: string[];
  isError: boolean;
  structured: Json | null;
}

export interface TaskInfo {
  taskId: string;
  description: string;
  status: string;
  taskType: string | null;
  subagentType: string | null;
  backgrounded: boolean;
  toolUses: number | null;
  totalTokens: number | null;
  durationMs: number | null;
  lastToolName: string | null;
  summary: string | null;
}

interface Base {
  id: string;
  rev: number;
  uuid: string | null;
}

export interface UserItem extends Base {
  kind: "user";
  text: string;
  images: number;
  imageUrls: string[];
  timestamp: string | null;
}

export interface IncomingItem extends Base, Incoming {
  kind: "incoming";
}

const PICTURE_REACH = 6;
const SCREENSHOT_TOOL = /take_screenshot$|screen_screenshot$|^mcp__macos-use__/;

export interface ImageItem extends Base {
  kind: "image";
  path: string | null;
  caption: string | null;
  url: string | null;
}

export interface TextItem extends Base {
  kind: "text";
  text: string;
  streaming: boolean;
  messageId: string | null;
  model?: string | null;
  timestamp?: string | null;
}

export interface ThinkingItem extends Base {
  kind: "thinking";
  text: string;
  streaming: boolean;
  messageId: string | null;
}

export interface ToolItem extends Base {
  kind: "tool";
  name: string;
  input: Json;
  inputPartial: string;
  result: ToolResult | null;
  progressSeconds: number | null;
  startedAt: number | null;
  endedAt: number | null;
  children: Item[];
  task: TaskInfo | null;
  denied: string | null;
}

export interface ShellItem extends Base {
  kind: "shell";
  command: string;
  stdout: string;
  stderr: string;
  done: boolean;
}

export interface SystemItem extends Base {
  kind: "system";
  level: "info" | "notice" | "suggestion" | "warning" | "error";
  text: string;
  stop?: StopAction[];
}

export interface LocalItem extends Base {
  kind: "local";
  command: string | null;
  text: string;
}

export interface CompactItem extends Base {
  kind: "compact";
  text: string;
}

export interface LimitItem extends Base {
  kind: "limit";
  limit: { kind: string | null; resets_at: number | null };
  text: string;
}

export type Item = LimitItem | UserItem | TextItem | ThinkingItem | ToolItem | ShellItem | SystemItem | LocalItem | CompactItem | ImageItem | IncomingItem;

export interface SessionInfo {
  model: string | null;
  cwd: string | null;
  permissionMode: string | null;
  version: string | null;
  slashCommands: string[];
  tools: string[];
  mcpServers: { name: string; status: string }[];
  outputStyle: string | null;
}

export interface Totals {
  costUsd: number;
  apiDurationMs: number;
  linesAdded: number;
  linesRemoved: number;
  lastUsage: { input_tokens: number; output_tokens: number; cache_creation_input_tokens: number; cache_read_input_tokens: number } | null;
  contextTokens: number;
  contextWindow: number | null;
  outputTokens: number;
  turnStartedAt: number | null;
  turnOutputTokens: number;
  lastDurationMs: number | null;
}

export interface Notice {
  text: string;
  level: "info" | "warning" | "error";
  until: number;
}

function textOfContent(content: unknown, urlOf: (index: number, source: Json) => string | null): { text: string; images: number; imageUrls: string[] } {
  if (typeof content === "string") return { text: content.replace(/<\/?tool_use_error>/g, ""), images: 0, imageUrls: [] };
  if (!Array.isArray(content)) return { text: "", images: 0, imageUrls: [] };
  let text = "";
  let images = 0;
  const imageUrls: string[] = [];
  for (const block of content) {
    if (block?.type === "text") text += (text ? "\n" : "") + String(block.text ?? "");
    else if (block?.type === "image") {
      images += 1;
      const url = urlOf(images, block.source ?? {});
      if (url) imageUrls.push(url);
    }
  }
  return { text, images, imageUrls };
}

function structuredResult(result: unknown): Json | null {
  if (!result || typeof result !== "object") return null;
  const { type, file } = result as Json;
  return type === "image" && file?.base64 ? { type, file: { ...file, base64: undefined } } : (result as Json);
}

function timeOf(timestamp: unknown): number | null {
  const at = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
  return Number.isNaN(at) ? null : at;
}

function tagContent(text: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text);
  return match ? match[1]! : null;
}

function asksLogin(text: unknown): boolean {
  return typeof text === "string" && /run \/login\b/i.test(text);
}

export class Transcript {
  items: Item[] = [];
  tasks = new Map<string, TaskInfo>();
  liveTasks: TaskInfo[] = [];
  info: SessionInfo = { model: null, cwd: null, permissionMode: null, version: null, slashCommands: [], tools: [], mcpServers: [], outputStyle: null };
  totals: Totals = { costUsd: 0, apiDurationMs: 0, linesAdded: 0, linesRemoved: 0, lastUsage: null, contextTokens: 0, contextWindow: null, outputTokens: 0, turnStartedAt: null, turnOutputTokens: 0, lastDurationMs: null };
  rateLimits: Record<string, LimitWindow> = {};
  sessionState: "idle" | "running" | "requires_action" = "idle";
  compacting = false;
  private taskNotices = new Map<string, IncomingItem>();
  suggestion: string | null = null;
  notice: Notice | null = null;
  userMessages: { uuid: string; text: string }[] = [];
  commandsChanged: unknown[] | null = null;
  lastSeq = 0;
  loginCommand = () => "claude auth login";
  private revCounter = 0;
  private tools = new Map<string, ToolItem>();
  private streams = new Map<string, TextItem | ThinkingItem | ToolItem>();
  private currentMessage = new Map<string, string>();
  private seenUuids = new Set<string>();
  private unmatched: Json[] = [];
  private prepended = 0;
  private counter = 0;
  private changed = new Set<Item>();
  structureChanged = false;

  constructor(
    private readonly mark = "",
    private readonly pictures = new Pictures(),
  ) {}

  refill(fill: () => void): void {
    this.pictures.begin();
    this.clear();
    fill();
    this.pictures.settle();
  }

  reset(): void {
    this.pictures.clear();
    this.clear();
  }

  dispose(): void {
    this.pictures.clear();
  }

  private clear(): void {
    this.items = [];
    this.tasks.clear();
    this.liveTasks = [];
    this.tools.clear();
    this.streams.clear();
    this.currentMessage.clear();
    this.seenUuids.clear();
    this.unmatched = [];
    this.taskNotices.clear();
    this.userMessages = [];
    this.suggestion = null;
    this.totals = { costUsd: 0, apiDurationMs: 0, linesAdded: 0, linesRemoved: 0, lastUsage: null, contextTokens: 0, contextWindow: null, outputTokens: 0, turnStartedAt: null, turnOutputTokens: 0, lastDurationMs: null };
    this.lastSeq = 0;
    this.structureChanged = true;
  }

  takeChanged(): { items: Set<Item>; structure: boolean } {
    const result = { items: this.changed, structure: this.structureChanged };
    this.changed = new Set();
    this.structureChanged = false;
    return result;
  }

  refreshTool(id: string): void {
    const inside = (items: Item[]): boolean =>
      items.some((item) => {
        if (item.kind !== "tool" || (item.id !== id && !inside(item.children))) return false;
        this.touch(item);
        return true;
      });
    inside(this.items);
  }

  unansweredText(): string | null {
    const at = this.items.findLastIndex((item) => item.kind === "user");
    const asked = this.items[at];
    return asked?.kind === "user" && !this.items.slice(at + 1).some((item) => (item.kind === "text" && item.text.trim()) || item.kind === "tool" || item.kind === "shell" || item.kind === "limit" || (item.kind === "system" && item.stop)) ? asked.text : null;
  }

  runningTool(): ToolItem | null {
    for (let at = this.items.length - 1; at >= 0; at -= 1) {
      const item = this.items[at]!;
      if (item.kind === "user") return null;
      if (item.kind === "tool" && !item.result && !item.denied) return item;
    }
    return null;
  }

  answers(): string[] {
    return this.items.flatMap((item) => (item.kind === "text" && !item.streaming ? [item.text] : []));
  }

  commandsOfTurn(): string[] {
    const start = this.items.findLastIndex((item) => item.kind === "user");
    const commandsIn = (items: Item[]): string[] => items.flatMap((item) => (item.kind === "shell" ? [item.command] : item.kind === "tool" ? [String(item.input.command ?? ""), ...commandsIn(item.children)] : []));
    return commandsIn(this.items.slice(start + 1)).filter(Boolean);
  }

  lastLimit(): LimitItem | undefined {
    return this.items.findLast((item) => item.kind === "limit");
  }

  lastStop(): Item | undefined {
    return this.items.findLast((item) => item.kind === "system" && item.stop);
  }

  refresh(item: Item): void {
    this.touch(item);
  }

  private touch(item: Item): void {
    item.rev = ++this.revCounter;
    this.changed.add(item);
  }

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${this.mark}${prefix}${this.counter}`;
  }

  private container(parent: string | null | undefined): Item[] {
    if (parent) {
      const tool = this.tools.get(parent);
      if (tool) {
        this.touch(tool);
        return tool.children;
      }
    }
    this.structureChanged = true;
    return this.items;
  }

  shownBeside(tool: ToolItem): boolean {
    const at = this.items.indexOf(tool);
    if (at < 0) return false;
    const said = `${JSON.stringify(tool.input)}\n${tool.result?.text ?? ""}`;
    return this.items.slice(Math.max(0, at - PICTURE_REACH), at + PICTURE_REACH + 1).some((item) => {
      if (item.kind !== "image") return false;
      const name = item.path?.split(/[\\/]/).pop();
      return SCREENSHOT_TOOL.test(tool.name) || (!!name && said.includes(name));
    });
  }

  private add(parent: string | null | undefined, item: Item): void {
    this.container(parent).push(item);
    this.touch(item);
  }

  private drop(parent: string | null, item: Item): void {
    const list = this.container(parent);
    const at = list.indexOf(item);
    if (at >= 0) list.splice(at, 1);
  }

  private newTool(id: string, name: string, input: Json, uuid: string | null): ToolItem {
    const tool: ToolItem = { kind: "tool", id, rev: 0, uuid, name, input, inputPartial: "", result: null, progressSeconds: null, startedAt: null, endedAt: null, children: [], task: this.taskForTool(id), denied: null };
    this.tools.set(id, tool);
    return tool;
  }

  private taskForTool(toolUseId: string): TaskInfo | null {
    for (const task of this.tasks.values()) if ((task as TaskInfo & { toolUseId?: string }).toolUseId === toolUseId) return task;
    return null;
  }

  tool(id: string): ToolItem | undefined {
    return this.tools.get(id);
  }

  prepend(messages: Json[]): Item[] {
    this.prepended += 1;
    const before = new Transcript(`e${this.prepended}x`, this.pictures);
    for (const message of messages) if (!message.uuid || !this.seenUuids.has(message.uuid)) before.apply(message);
    for (const result of this.unmatched) before.apply(result);
    this.unmatched = before.unmatched;
    const waits = new Set([...before.tools.values()].flatMap(({ id, input }) => (onlyWaitsForInbox(input.command) ? [id] : [])));
    this.items = [...before.items, ...this.items.filter((item) => item.kind !== "incoming" || !item.toolUseId || !waits.has(item.toolUseId))];
    for (const [id, tool] of before.tools) if (!this.tools.has(id)) this.tools.set(id, tool);
    for (const uuid of before.seenUuids) this.seenUuids.add(uuid);
    this.structureChanged = true;
    return before.items;
  }

  apply(message: Json, seq?: number, past = false): void {
    if (seq !== undefined) {
      if (seq <= this.lastSeq) return;
      this.lastSeq = seq;
    }
    switch (message.type) {
      case "stream_event":
        this.applyStream(message);
        break;
      case "assistant":
        this.applyAssistant(message);
        break;
      case "user":
        this.applyUser(message, past);
        break;
      case "result":
        this.applyResult(message);
        break;
      case "system":
        this.applySystem(message);
        break;
      case "tool_progress": {
        const tool = this.tools.get(message.tool_use_id);
        if (tool) {
          tool.progressSeconds = message.elapsed_time_seconds ?? null;
          this.touch(tool);
        }
        break;
      }
      case "conversation_reset":
        this.reset();
        break;
      case "handler_image": {
        const uuid: string | null = message.uuid ?? null;
        if (uuid && this.seenUuids.has(uuid)) break;
        if (uuid) this.seenUuids.add(uuid);
        const url = message.data ? this.pictures.url(uuid, message.media_type ?? "image/png", message.data) : null;
        this.add(null, { kind: "image", id: this.nextId("i"), rev: 0, uuid, path: message.source_path ?? message.path ?? null, caption: message.caption ?? message.name ?? null, url });
        for (const item of this.items.slice(-PICTURE_REACH - 1)) if (item.kind === "tool" && item.result?.imageUrls.length) this.touch(item);
        break;
      }
      case "prompt_suggestion":
        this.suggestion = String(message.suggestion ?? "") || null;
        break;
      case "rate_limit_event": {
        const info = message.rate_limit_info ?? {};
        const windows = info.unifiedWindows && typeof info.unifiedWindows === "object" ? (info.unifiedWindows as Record<string, Json>) : null;
        if (windows) {
          for (const [kind, window] of Object.entries(windows)) {
            if (!window || typeof window !== "object") continue;
            this.rateLimits[kind] = { utilization: typeof window.utilization === "number" ? window.utilization : null, resetsAt: typeof window.resetsAt === "number" ? window.resetsAt : null, status: String(window.status ?? info.status ?? "") };
          }
        } else if (info.rateLimitType) {
          this.rateLimits[info.rateLimitType] = { utilization: typeof info.utilization === "number" ? info.utilization : null, resetsAt: typeof info.resetsAt === "number" ? info.resetsAt : null, status: String(info.status ?? "") };
        }
        if (info.status && info.status !== "allowed") {
          const current: LimitWindow = {
            utilization: typeof info.utilization === "number" ? info.utilization : (this.rateLimits[info.rateLimitType]?.utilization ?? null),
            resetsAt: typeof info.resetsAt === "number" ? info.resetsAt : (this.rateLimits[info.rateLimitType]?.resetsAt ?? null),
            status: String(info.status),
          };
          this.setNotice(limitText(info.rateLimitType, current, this.rateLimits), "warning", 30_000);
        }
        break;
      }
      case "auth_status":
        if (message.error) this.setNotice(String(message.error), "error", 30_000);
        else if (Array.isArray(message.output) && message.output.length) this.setNotice(message.output.join(" "), "info", 10_000);
        break;
      default:
        break;
    }
  }

  private setNotice(text: string, level: Notice["level"], ms: number): void {
    this.notice = { text, level, until: Date.now() + ms };
  }

  private applyStream(message: Json): void {
    const parent: string | null = message.parent_tool_use_id ?? null;
    const scope = parent ?? "";
    const event = message.event ?? {};
    if (!parent && this.totals.turnStartedAt === null) this.totals.turnStartedAt = Date.now();
    switch (event.type) {
      case "message_start": {
        this.currentMessage.set(scope, event.message?.id ?? this.nextId("m"));
        if (!parent && event.message?.usage) this.applyUsage(event.message.usage);
        break;
      }
      case "content_block_start": {
        const messageId = this.currentMessage.get(scope) ?? null;
        const key = `${scope}|${messageId}|${event.index}`;
        const block = event.content_block ?? {};
        let item: TextItem | ThinkingItem | ToolItem | null = null;
        if (block.type === "text") item = { kind: "text", id: this.nextId("t"), rev: 0, uuid: null, text: block.text ?? "", streaming: true, messageId };
        else if (block.type === "thinking") item = { kind: "thinking", id: this.nextId("k"), rev: 0, uuid: null, text: block.thinking ?? "", streaming: true, messageId };
        else if ((block.type === "tool_use" || block.type === "server_tool_use") && block.id) {
          const tool = this.tools.get(block.id) ?? this.newTool(block.id, block.name ?? "", {}, null);
          tool.startedAt ??= Date.now();
          item = tool;
        }
        if (item) {
          this.streams.set(key, item);
          if (!this.contains(parent, item)) this.add(parent, item);
        }
        break;
      }
      case "content_block_delta": {
        const messageId = this.currentMessage.get(scope) ?? null;
        const item = this.streams.get(`${scope}|${messageId}|${event.index}`);
        const delta = event.delta ?? {};
        if (!item) break;
        if (item.kind === "text" && delta.type === "text_delta") item.text += delta.text ?? "";
        else if (item.kind === "thinking" && delta.type === "thinking_delta") item.text += delta.thinking ?? "";
        else if (item.kind === "tool" && delta.type === "input_json_delta") item.inputPartial += delta.partial_json ?? "";
        else break;
        if (!parent && delta.type === "text_delta") this.totals.turnOutputTokens += Math.ceil(String(delta.text ?? "").length / 4);
        this.touch(item);
        break;
      }
      case "content_block_stop": {
        const messageId = this.currentMessage.get(scope) ?? null;
        const key = `${scope}|${messageId}|${event.index}`;
        const item = this.streams.get(key);
        if (item && item.kind !== "tool") {
          item.streaming = false;
          this.touch(item);
        }
        break;
      }
      case "message_delta":
        if (!parent && event.usage?.output_tokens) this.totals.turnOutputTokens = event.usage.output_tokens;
        break;
      default:
        break;
    }
  }

  private contains(parent: string | null, item: Item): boolean {
    const list = parent ? this.tools.get(parent)?.children : this.items;
    return !!list && list.includes(item);
  }

  private applyUsage(usage: Json): void {
    this.totals.lastUsage = { input_tokens: usage.input_tokens ?? 0, output_tokens: usage.output_tokens ?? 0, cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0, cache_read_input_tokens: usage.cache_read_input_tokens ?? 0 };
    const input = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
    if (input > 0) this.totals.contextTokens = input + (usage.output_tokens ?? 0);
  }

  private findStreaming(parent: string | null, kind: "text" | "thinking", messageId: string): TextItem | ThinkingItem | null {
    const scope = parent ?? "";
    for (const [key, item] of this.streams) {
      if (!key.startsWith(`${scope}|${messageId}|`)) continue;
      if (item.kind === kind && !item.uuid) return item;
    }
    return null;
  }

  private applyAssistant(message: Json): void {
    const parent: string | null = message.parent_tool_use_id ?? null;
    const inner = message.message ?? {};
    const messageId: string = inner.id ?? this.nextId("m");
    const uuid: string | null = message.uuid ?? null;
    if (Array.isArray(message.supersedes)) this.remove(new Set(message.supersedes));
    if (!parent && inner.usage) this.applyUsage(inner.usage);
    const stopped = message.api_error === "usage_limit_reached" ? (message.api_error_params?.rate_limit_info ?? {}) : null;
    if (stopped) {
      const limit = { kind: stopped.rateLimitType ?? null, resets_at: stopped.resetsAt ?? stopped.overageResetsAt ?? null };
      this.add(parent, { kind: "limit", id: this.nextId("l"), rev: 0, uuid, limit, text: stoppedText(limit) });
      this.notice = null;
      return;
    }
    const content = Array.isArray(inner.content) ? inner.content : [];
    if (!parent && inner.model === "<synthetic>" && (message.error === "authentication_failed" || content.some((block: Json) => asksLogin(block.text)))) {
      this.add(null, { kind: "system", id: this.nextId("s"), rev: 0, uuid, level: "error", text: tr("chat.youre_not_signed_in_to_claude", { loginCommand: this.loginCommand() }) });
      return;
    }
    if (!parent && inner.model === "<synthetic>") {
      const text = content.map((block: Json) => String(block.text ?? "")).join("\n").trim();
      if (text === NOTHING_SAID || this.addStop(text, message, message.timestamp)) return;
    }
    for (const block of content) {
      if (block.type === "text") {
        const existing = this.findStreaming(parent, "text", messageId) as TextItem | null;
        if (existing) {
          existing.text = block.text ?? existing.text;
          existing.streaming = false;
          existing.uuid = uuid;
          existing.model = inner.model ?? null;
          existing.timestamp = message.timestamp ?? null;
          this.touch(existing);
        } else {
          this.add(parent, { kind: "text", id: this.nextId("t"), rev: 0, uuid, text: block.text ?? "", streaming: false, messageId, model: inner.model ?? null, timestamp: message.timestamp ?? null });
        }
      } else if (block.type === "thinking") {
        const existing = this.findStreaming(parent, "thinking", messageId) as ThinkingItem | null;
        if (existing) {
          existing.text = block.thinking || existing.text;
          existing.streaming = false;
          existing.uuid = uuid;
          this.touch(existing);
        } else if (block.thinking) {
          this.add(parent, { kind: "thinking", id: this.nextId("k"), rev: 0, uuid, text: block.thinking, streaming: false, messageId });
        }
      } else if ((block.type === "tool_use" || block.type === "server_tool_use") && block.id) {
        let tool = this.tools.get(block.id);
        if (!tool) {
          tool = this.newTool(block.id, block.name ?? "", block.input ?? {}, uuid);
          if (!onlyWaitsForInbox(block.input?.command)) this.add(parent, tool);
        } else if (onlyWaitsForInbox(block.input?.command)) this.drop(parent, tool);
        tool.name = block.name ?? tool.name;
        tool.input = block.input ?? tool.input;
        tool.inputPartial = "";
        tool.uuid = uuid;
        tool.startedAt = timeOf(message.timestamp) ?? tool.startedAt;
        this.touch(tool);
      } else if (typeof block.type === "string" && block.type.endsWith("_tool_result") && block.tool_use_id) {
        const tool = this.tools.get(block.tool_use_id);
        if (tool) {
          tool.result = { text: typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? "", null, 2), images: 0, imageUrls: [], isError: false, structured: null };
          this.touch(tool);
        }
      }
    }
    if (message.error && content.length === 0) this.add(parent, { kind: "system", id: this.nextId("s"), rev: 0, uuid, level: "error", text: tr("chat.api_error", { error: message.error }) });
  }

  private addStop(text: string, message: StopError & { uuid?: string }, timestamp: unknown, ended = false): boolean {
    const uuid = message.uuid ?? null;
    const limited = limitOf(text, new Date(timeOf(timestamp) ?? Date.now()));
    const stop = limited ? null : stopOf(text, message);
    if (!limited && !stop) return false;
    const last = this.items.at(-1);
    const line = limited?.text ?? stop!.text;
    if ((last?.kind === "limit" || last?.kind === "system") && (last.text === line || (ended && last.kind === "limit" && limited))) return true;
    if (limited) this.add(null, { kind: "limit", id: this.nextId("l"), rev: 0, uuid, ...limited });
    else this.add(null, { kind: "system", id: this.nextId("s"), rev: 0, uuid, level: "warning", text: line, stop: stop!.actions });
    this.notice = null;
    return true;
  }

  private remove(uuids: Set<string>): void {
    const prune = (list: Item[]) => {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const item = list[i]!;
        if (item.uuid && uuids.has(item.uuid)) {
          list.splice(i, 1);
          this.structureChanged = true;
        } else if (item.kind === "tool") prune(item.children);
      }
    };
    prune(this.items);
  }

  private pictureUrl(key: string | null, source: Json, toolUseId: string | null): string | null {
    if (source.type === "base64" && source.data) return this.pictures.url(key, source.media_type ?? "image/png", source.data);
    if (source.type === "later" && toolUseId) return this.pictures.known(key) ?? laterUrl(source as AgentUiLaterPicture, toolUseId);
    return null;
  }

  private applyUser(message: Json, past: boolean): void {
    const parent: string | null = message.parent_tool_use_id ?? null;
    const uuid: string | null = message.uuid ?? null;
    const content = message.message?.content;
    if (Array.isArray(content)) {
      let handledResult = false;
      for (const block of content) {
        if (block?.type !== "tool_result") continue;
        handledResult = true;
        const tool = this.tools.get(block.tool_use_id);
        if (!tool) {
          if (!this.unmatched.includes(message)) this.unmatched.push(message);
          continue;
        }
        const { text, images, imageUrls } = textOfContent(block.content, (index, source) => this.pictureUrl(`${block.tool_use_id}:${index}`, source, block.tool_use_id));
        tool.result = { text, images, imageUrls, isError: !!block.is_error, structured: structuredResult(message.tool_use_result) };
        tool.endedAt = timeOf(message.timestamp);
        this.touch(tool);
        const patch = tool.result.structured?.structuredPatch;
        if (!block.is_error && Array.isArray(patch)) {
          for (const hunk of patch as Json[]) for (const line of (hunk.lines ?? []) as string[]) {
            if (line.startsWith("+")) this.totals.linesAdded += 1;
            else if (line.startsWith("-")) this.totals.linesRemoved += 1;
          }
        }
      }
      if (handledResult) return;
    }
    if (uuid) {
      if (this.seenUuids.has(uuid)) return;
      this.seenUuids.add(uuid);
    }
    const { text, images, imageUrls } = textOfContent(content, (index, source) => this.pictureUrl(uuid && `${uuid}:${index}`, source, null));
    const bashInput = tagContent(text, "bash-input");
    const bashOut = tagContent(text, "bash-stdout");
    const bashErr = tagContent(text, "bash-stderr");
    if (bashInput !== null) {
      this.add(parent, { kind: "shell", id: this.nextId("b"), rev: 0, uuid, command: bashInput, stdout: bashOut ?? "", stderr: bashErr ?? "", done: bashOut !== null || bashErr !== null });
      return;
    }
    if (bashOut !== null || bashErr !== null) {
      const last = [...this.container(parent)].reverse().find((item): item is ShellItem => item.kind === "shell" && !item.done);
      if (last) {
        last.stdout = bashOut ?? "";
        last.stderr = bashErr ?? "";
        last.done = true;
        this.touch(last);
        return;
      }
    }
    const localOut = tagContent(text, "local-command-stdout") ?? tagContent(text, "local-command-stderr");
    if (localOut !== null) {
      this.add(parent, { kind: "local", id: this.nextId("l"), rev: 0, uuid, command: null, text: localOut });
      return;
    }
    const commandName = tagContent(text, "command-name");
    if (commandName !== null) {
      const args = tagContent(text, "command-args") ?? "";
      const display = `${commandName.startsWith("/") ? "" : "/"}${commandName}${args ? ` ${args}` : ""}`;
      this.add(parent, { kind: "user", id: this.nextId("u"), rev: 0, uuid, text: display, images: 0, imageUrls: [], timestamp: message.timestamp ?? null });
      if (uuid && !parent) this.userMessages.push({ uuid, text: display });
      return;
    }
    if (message.isSynthetic || parent) return;
    if (!text && images === 0) return;
    const speaker = speakerOf({ text, origin: message.origin, isMeta: message.is_meta, isSummary: message.isCompactSummary });
    if (speaker === "hidden") return;
    if (!parent) {
      this.totals.turnStartedAt = (past ? timeOf(message.timestamp) : null) ?? Date.now();
      this.totals.turnOutputTokens = 0;
      this.suggestion = null;
    }
    if (speaker !== "user") {
      for (const notice of describeIncoming(speaker, text)) this.addIncoming(notice, uuid);
      return;
    }
    const shown = plainPrompt(text);
    this.add(parent, { kind: "user", id: this.nextId("u"), rev: 0, uuid, text: shown, images, imageUrls, timestamp: message.timestamp ?? null });
    if (uuid) this.userMessages.push({ uuid, text: shown });
  }

  private addIncoming(notice: Incoming, uuid: string | null): void {
    if (notice.toolUseId && onlyWaitsForInbox(this.tools.get(notice.toolUseId)?.input.command)) return;
    const key = notice.taskId ? `${notice.taskId} ${notice.label}` : null;
    const known = key ? this.taskNotices.get(key) : undefined;
    if (known && known.body.startsWith(notice.body)) return;
    if (known && notice.body.startsWith(known.body)) {
      known.body = notice.body;
      this.touch(known);
      return;
    }
    const item: IncomingItem = { kind: "incoming", id: this.nextId("i"), rev: 0, uuid, ...notice };
    this.add(null, item);
    if (key) this.taskNotices.set(key, item);
  }

  private applyResult(message: Json): void {
    if (typeof message.total_cost_usd === "number") this.totals.costUsd = message.total_cost_usd;
    if (message.modelUsage && typeof message.modelUsage === "object") {
      for (const usage of Object.values(message.modelUsage as Record<string, Json>)) {
        if (typeof usage.contextWindow === "number" && usage.contextWindow > 0) this.totals.contextWindow = Math.max(this.totals.contextWindow ?? 0, usage.contextWindow);
      }
    }
    if (typeof message.duration_ms === "number") this.totals.lastDurationMs = message.duration_ms;
    if (typeof message.duration_api_ms === "number") this.totals.apiDurationMs = message.duration_api_ms;
    this.totals.turnStartedAt = null;
    for (const item of this.streams.values()) {
      if (item.kind !== "tool" && item.streaming) {
        item.streaming = false;
        this.touch(item);
      }
    }
    this.streams.clear();
    if (message.subtype && message.subtype !== "success") {
      const errors: string[] = (Array.isArray(message.errors) ? message.errors : []).filter((line: string) => !String(line).startsWith("[ede_diagnostic]"));
      const interrupted = message.subtype === "error_during_execution" && errors.length === 0;
      if (!interrupted) {
        const text = errors.length ? errors.join("\n") : String(message.subtype).replaceAll("_", " ");
        this.add(null, { kind: "system", id: this.nextId("s"), rev: 0, uuid: message.uuid ?? null, level: "error", text });
      }
    } else if (message.is_error && message.result && message.api_error !== "usage_limit_reached" && !asksLogin(message.result) && !this.addStop(String(message.result), message, null, true)) {
      this.add(null, { kind: "system", id: this.nextId("s"), rev: 0, uuid: message.uuid ?? null, level: "error", text: String(message.result) });
    }
  }

  private updateTask(message: Json): TaskInfo {
    const id: string = message.task_id;
    const task: TaskInfo & { toolUseId?: string } = this.tasks.get(id) ?? {
      taskId: id,
      description: "",
      status: "running",
      taskType: null,
      subagentType: null,
      backgrounded: false,
      toolUses: null,
      totalTokens: null,
      durationMs: null,
      lastToolName: null,
      summary: null,
    };
    if (message.description) task.description = message.description;
    if (message.task_type) task.taskType = message.task_type;
    if (message.subagent_type) task.subagentType = message.subagent_type;
    if (message.is_backgrounded) task.backgrounded = true;
    if (message.usage) {
      task.toolUses = message.usage.tool_uses ?? task.toolUses;
      task.totalTokens = message.usage.total_tokens ?? task.totalTokens;
      task.durationMs = message.usage.duration_ms ?? task.durationMs;
    }
    if (message.last_tool_name) task.lastToolName = message.last_tool_name;
    if (message.summary) task.summary = message.summary;
    if (message.tool_use_id) task.toolUseId = message.tool_use_id;
    this.tasks.set(id, task);
    const tool = task.toolUseId ? this.tools.get(task.toolUseId) : undefined;
    if (tool) {
      tool.task = task;
      this.touch(tool);
    }
    return task;
  }

  private applySystem(message: Json): void {
    const uuid: string | null = message.uuid ?? null;
    switch (message.subtype) {
      case "init":
        this.info = {
          model: message.model ?? null,
          cwd: message.cwd ?? null,
          permissionMode: message.permissionMode ?? null,
          version: message.claude_code_version ?? null,
          slashCommands: Array.isArray(message.slash_commands) ? message.slash_commands : [],
          tools: Array.isArray(message.tools) ? message.tools : [],
          mcpServers: Array.isArray(message.mcp_servers) ? message.mcp_servers : [],
          outputStyle: message.output_style ?? null,
        };
        break;
      case "status":
        this.compacting = message.status === "compacting";
        if (message.permissionMode) this.info.permissionMode = message.permissionMode;
        if (message.compact_result === "failed") this.add(null, { kind: "system", id: this.nextId("s"), rev: 0, uuid, level: "error", text: tr("chat.couldnt_compact_the_conversation", { detail: message.compact_error ? `: ${message.compact_error}` : "" }) });
        break;
      case "compact_boundary": {
        const meta = message.compact_metadata ?? {};
        this.add(null, { kind: "compact", id: this.nextId("c"), rev: 0, uuid, text: meta.trigger === "auto" ? tr("chat.compacted_automatically") : tr("chat.compacted") });
        if (typeof meta.post_tokens === "number") this.totals.contextTokens = meta.post_tokens;
        break;
      }
      case "local_command_output":
        this.add(null, { kind: "local", id: this.nextId("l"), rev: 0, uuid, command: null, text: String(message.content ?? "") });
        break;
      case "informational":
        if (message.content) this.add(message.tool_use_id ? null : null, { kind: "system", id: this.nextId("s"), rev: 0, uuid, level: message.level ?? "info", text: String(message.content) });
        break;
      case "task_started":
      case "task_progress":
      case "task_updated": {
        const task = this.updateTask(message);
        if (message.subtype === "task_updated" && message.patch?.status) task.status = message.patch.status;
        if (message.status) task.status = message.status;
        break;
      }
      case "task_notification": {
        const task = this.updateTask(message);
        task.status = message.status ?? "completed";
        if (!message.skip_transcript && !message.ambient && (task.backgrounded || !(task as TaskInfo & { toolUseId?: string }).toolUseId)) {
          this.addIncoming(taskNotice(task.status, String(message.summary ?? ""), task.description || task.taskType || "", "", message.task_id ?? null, (task as TaskInfo & { toolUseId?: string }).toolUseId ?? null), uuid);
        }
        break;
      }
      case "background_tasks_changed":
        this.liveTasks = (Array.isArray(message.tasks) ? message.tasks : [])
          .filter((t: Json) => !t.ambient)
          .map((t: Json) => {
            const known = this.tasks.get(t.task_id);
            return { ...(known ?? {}), taskId: t.task_id, description: t.description ?? known?.description ?? "", status: "running", taskType: t.task_type ?? null, subagentType: t.subagent_type ?? null, backgrounded: true, toolUses: known?.toolUses ?? null, totalTokens: known?.totalTokens ?? null, durationMs: known?.durationMs ?? null, lastToolName: known?.lastToolName ?? null, summary: known?.summary ?? null };
          });
        break;
      case "notification":
        this.setNotice(String(message.text ?? ""), message.priority === "high" || message.priority === "immediate" ? "warning" : "info", message.timeout_ms ?? 8000);
        break;
      case "permission_denied": {
        const tool = this.tools.get(message.tool_use_id);
        if (tool) {
          tool.denied = String(message.message ?? message.decision_reason ?? tr("chat.permission_denied"));
          this.touch(tool);
        } else {
          this.add(null, { kind: "system", id: this.nextId("s"), rev: 0, uuid, level: "warning", text: `${message.tool_name}: ${message.message}` });
        }
        break;
      }
      case "api_retry":
        if (message.usage_limit) {
          this.setNotice(limitText(message.usage_limit.rate_limit_type, { utilization: null, resetsAt: message.usage_limit.resets_at, status: "rejected" }), "warning", (message.retry_delay_ms ?? 0) + 3000);
          break;
        }
        this.setNotice(`${message.error_status ? tr("chat.api_error_status", { status: message.error_status }) : tr("chat.couldnt_reach_claude")} · ${tr("chat.tries_again_in", { seconds: Math.round((message.retry_delay_ms ?? 0) / 1000), attempt: message.attempt, most: message.max_retries })}`, "warning", (message.retry_delay_ms ?? 0) + 3000);
        break;
      case "session_state_changed":
        this.sessionState = message.state;
        if (message.state === "idle") this.totals.turnStartedAt = null;
        break;
      case "commands_changed":
        this.commandsChanged = Array.isArray(message.commands) ? message.commands : null;
        break;
      case "model_refusal_fallback":
      case "model_refusal_no_fallback":
      case "mirror_error":
      case "session_writes_lost":
        this.add(null, { kind: "system", id: this.nextId("s"), rev: 0, uuid, level: "warning", text: String(message.message ?? message.content ?? message.subtype) });
        break;
      default:
        break;
    }
  }
}
