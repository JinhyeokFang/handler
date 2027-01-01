type Json = Record<string, any>;

interface Writing {
  start: Json;
  blocks: Map<number, { start: Json; delta: Json | null }>;
}

const PIECES = ["text", "thinking", "partial_json"];

export class PartialAnswer {
  private readonly writing = new Map<string, Writing>();

  apply(message: Json): void {
    if (message.type === "result" || message.type === "conversation_reset") this.writing.clear();
    const scope = String(message.parent_tool_use_id ?? "");
    const open = this.writing.get(scope);
    if (message.type === "assistant") {
      if (open && message.message?.id === open.start.event.message?.id) this.settle(open, message.message.content ?? []);
      return;
    }
    if (message.type !== "stream_event") return;
    const event = message.event ?? {};
    if (event.type === "message_start") this.writing.set(scope, { start: message, blocks: new Map() });
    else if (event.type === "message_stop") this.writing.delete(scope);
    else if (event.type === "content_block_start") open?.blocks.set(event.index, { start: message, delta: null });
    else if (event.type === "content_block_stop") open?.blocks.delete(event.index);
    else if (event.type === "content_block_delta") {
      const block = open?.blocks.get(event.index);
      const piece = PIECES.find((name) => typeof event.delta?.[name] === "string");
      if (!block || !piece) return;
      const before: string = block.delta?.event.delta[piece] ?? "";
      block.delta = { ...message, event: { ...event, delta: { ...event.delta, [piece]: before + event.delta[piece] } } };
    }
  }

  messages(): Json[] {
    return [...this.writing.values()].flatMap(({ start, blocks }) => [start, ...[...blocks.values()].flatMap((block) => (block.delta ? [block.start, block.delta] : [block.start]))]);
  }

  clear(): void {
    this.writing.clear();
  }

  private settle(open: Writing, content: Json[]): void {
    for (const { type } of content) {
      const done = [...open.blocks].find(([, block]) => block.start.event.content_block?.type === type);
      if (done) open.blocks.delete(done[0]);
    }
  }
}
