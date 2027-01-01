import { randomUUID } from "node:crypto";
import { HUMAN_ORIGIN, type AgentUiImage, type AgentUiPlanItem } from "@handler/shared";
import type { Hunk } from "./patch.js";

type Message = Record<string, unknown>;
type SpokenKind = "text" | "thinking";

export interface ResultPart {
  text?: string;
  image?: AgentUiImage;
}

export interface TurnSummary {
  status: "done" | "interrupted" | "failed";
  error: string | null;
  durationMs: number;
  model: string | null;
  window: number | null;
  cost: number;
}

interface Spoken {
  kind: SpokenKind;
  id: string;
  text: string;
}

const SETTLE_MS = 700;
const NOTES = /<handler-note>[\s\S]*?<\/handler-note>\n*/g;

export function withoutNotes(text: string): string {
  return text.replace(NOTES, "");
}

export function noteBlock(text: string): string {
  return `<handler-note>\n${text}\n</handler-note>`;
}

export function pictureBlock({ media_type, data }: AgentUiImage): Message {
  return { type: "image", source: { type: "base64", media_type, data } };
}

export function promptContent(text: string, images: AgentUiImage[]): unknown {
  return images.length === 0 ? text : [...images.map(pictureBlock), ...(text ? [{ type: "text", text }] : [])];
}

export class TalkWriter {
  private open: Spoken | null = null;
  private hearing: { id: string | null; text: string; images: AgentUiImage[]; joined: boolean } | null = null;
  private readonly tools = new Map<string, string>();
  private settling: NodeJS.Timeout | null = null;
  private plans = 0;
  private model: string | null = null;
  live = true;
  past: number | null = null;
  turn: string | null = null;
  keptPictures: ((text: string) => AgentUiImage[]) | null = null;
  readonly joins = new Set<string>();
  private readonly turns = new Map<string, string>();

  constructor(
    private readonly out: (message: Message) => void,
    private readonly parent: string | null = null,
  ) {}

  under(parent: string): TalkWriter {
    const writer = new TalkWriter(this.out, parent);
    writer.live = this.live;
    writer.past = this.past;
    return writer;
  }

  turnOf(uuid: string): string | null {
    return this.turns.get(uuid) ?? null;
  }

  private put(message: Message): void {
    if (this.turn && typeof message.uuid === "string") this.turns.set(message.uuid, this.turn);
    this.out(message);
  }

  usesModel(model: string | null): void {
    this.model = model;
  }

  user(said: string, images: AgentUiImage[] = [], uuid: string = randomUUID(), extra: Message = {}): void {
    this.close();
    const text = this.live ? said : withoutNotes(said);
    this.put({ type: "user", message: { role: "user", content: promptContent(text, images) }, parent_tool_use_id: this.parent, uuid, ...this.stamp(), ...(this.live || this.parent ? {} : { origin: HUMAN_ORIGIN }), ...extra });
  }

  heard({ text = "", image }: ResultPart, id: string | null, joined = false): void {
    const now = this.hearing;
    const goesOn = now !== null && now.id === id && (id !== null || image !== undefined || now.text === "");
    if (!goesOn) {
      this.close();
      this.hearing = { id, text: "", images: [], joined };
    }
    this.hearing!.text += text;
    if (image) this.hearing!.images.push(image);
  }

  say(kind: SpokenKind, delta: string): void {
    if (!delta) return;
    if (this.open?.kind !== kind) {
      this.close();
      this.open = { kind, id: randomUUID(), text: "" };
      this.stream({ type: "message_start", message: { id: this.open.id } });
      this.stream({ type: "content_block_start", index: 0, content_block: kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" } });
    }
    this.open.text += delta;
    this.stream({ type: "content_block_delta", index: 0, delta: kind === "text" ? { type: "text_delta", text: delta } : { type: "thinking_delta", thinking: delta } });
  }

  whole(kind: SpokenKind, text: string): void {
    if (this.open?.kind === kind && !this.hearing) this.open.text = text || this.open.text;
    else {
      this.close();
      if (!text.trim()) return;
      this.open = { kind, id: randomUUID(), text };
    }
    this.close();
  }

  close(): void {
    if (this.settling) clearTimeout(this.settling);
    this.settling = null;
    const heard = this.hearing;
    this.hearing = null;
    if (heard) {
      const uuid = randomUUID();
      if (heard.joined) this.joins.add(uuid);
      this.user(heard.text, heard.images.length > 0 ? heard.images : (this.keptPictures?.(withoutNotes(heard.text)) ?? []), uuid);
    }
    const spoken = this.open;
    if (!spoken) return;
    this.open = null;
    this.stream({ type: "content_block_stop", index: 0 });
    const block = spoken.kind === "text" ? { type: "text", text: spoken.text } : { type: "thinking", thinking: spoken.text };
    this.assistant([block], spoken.id);
    this.stream({ type: "message_stop" });
  }

  settleSoon(): void {
    if (this.settling) clearTimeout(this.settling);
    this.settling = setTimeout(() => this.close(), SETTLE_MS);
    this.settling.unref();
  }

  tool(id: string, name: string, input: Record<string, unknown>): void {
    const shown = JSON.stringify([name, input]);
    if (this.tools.get(id) === shown) return;
    this.close();
    this.tools.set(id, shown);
    this.assistant([{ type: "tool_use", id, name, input }]);
  }

  knows(id: string): boolean {
    return this.tools.has(id);
  }

  result(id: string, parts: ResultPart[], failed: boolean, hunks: Hunk[] | null = null): void {
    const content = parts.map((part) => (part.image ? pictureBlock(part.image) : { type: "text", text: part.text ?? "" }));
    this.put({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: failed }] },
      parent_tool_use_id: this.parent,
      uuid: randomUUID(),
      ...this.stamp(),
      ...(hunks ? { tool_use_result: { type: "update", structuredPatch: hunks } } : {}),
    });
  }

  plan(items: Pick<AgentUiPlanItem, "text" | "status">[]): void {
    const id = `plan-${this.plans}`;
    this.tool(id, "TodoWrite", { todos: items.map(({ text, status }) => ({ content: text, activeForm: text, status })) });
    this.result(id, [], false);
  }

  notice(level: "info" | "warning" | "error", content: string): void {
    this.close();
    this.put({ type: "system", subtype: "informational", level, content, uuid: randomUUID(), ...this.stamp() });
  }

  passing(text: string, level: "info" | "warning" = "info"): void {
    if (this.live) this.put({ type: "system", subtype: "notification", text, priority: level === "warning" ? "high" : "low", timeout_ms: 10_000, uuid: randomUUID() });
  }

  compacted(automatic: boolean): void {
    this.close();
    this.put({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: automatic ? "auto" : "manual" }, uuid: randomUUID(), ...this.stamp() });
  }

  limits(windows: Record<string, { utilization: number; resetsAt: number | null; status: string }>): void {
    this.put({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: windows }, uuid: randomUUID() });
  }

  used(tokens: number): void {
    this.assistant([], randomUUID(), { input_tokens: tokens, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });
  }

  begin(): void {
    this.plans += 1;
  }

  end({ status, error, durationMs, model, window, cost }: TurnSummary): void {
    this.close();
    if (status === "interrupted") this.user("[Request interrupted by user]", []);
    this.put({
      type: "result",
      subtype: status === "done" ? "success" : "error_during_execution",
      is_error: status === "failed",
      errors: error ? [error] : [],
      duration_ms: durationMs,
      total_cost_usd: cost,
      modelUsage: window ? { [model ?? "model"]: { contextWindow: window } } : {},
      ...(status === "interrupted" ? { terminal_reason: "aborted_streaming" } : {}),
      uuid: randomUUID(),
    });
  }

  forget(): void {
    if (this.settling) clearTimeout(this.settling);
    this.settling = null;
    this.open = null;
    this.hearing = null;
    this.tools.clear();
    this.turns.clear();
    this.joins.clear();
    this.turn = null;
  }

  private assistant(content: Message[], id: string = randomUUID(), usage: Message | null = null): void {
    this.put({ type: "assistant", message: { id, role: "assistant", model: this.model, content, ...(usage ? { usage } : {}) }, parent_tool_use_id: this.parent, uuid: randomUUID(), ...this.stamp() });
  }

  private stamp(): { timestamp?: string } {
    if (this.live) return { timestamp: new Date().toISOString() };
    return this.past === null ? {} : { timestamp: new Date(this.past).toISOString() };
  }

  private stream(event: Message): void {
    if (this.live) this.put({ type: "stream_event", event, parent_tool_use_id: this.parent });
  }
}
