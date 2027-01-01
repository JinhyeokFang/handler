import { speakerOf } from "@handler/shared";

const SNIPPET_SIDE = 60;

export interface ConversationHit {
  at: string;
  who: "user" | "claude" | "tool" | "notice";
  text: string;
  uuid?: string;
  tool?: string;
}

interface Block {
  type?: string;
  text?: string;
  content?: unknown;
  tool_use_id?: string;
}

export function conversationText(line: string): ConversationHit | null {
  let entry: { uuid?: string; type?: string; timestamp?: string; isMeta?: boolean; isCompactSummary?: boolean; origin?: { kind?: string }; message?: { content?: unknown } };
  try {
    entry = JSON.parse(line) as typeof entry;
  } catch {
    return null;
  }
  if (!entry.timestamp || entry.isMeta || (entry.type !== "user" && entry.type !== "assistant")) return null;
  const content = entry.message?.content;
  const blocks: Block[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as Block[]) : [];
  const text = blocks
    .map((block) => {
      if (block.type === "text") return block.text ?? "";
      if (block.type !== "tool_result") return "";
      if (typeof block.content === "string") return block.content;
      return Array.isArray(block.content) ? (block.content as Block[]).map((part) => part.text ?? "").join("\n") : "";
    })
    .filter((part) => part.length > 0)
    .join("\n");
  if (!text) return null;
  const result = blocks.find((block) => block.type === "tool_result");
  const who = result ? "tool" : entry.type !== "user" ? "claude" : speakerOf({ text, origin: entry.origin, isSummary: entry.isCompactSummary }) === "user" ? "user" : "notice";
  return { at: entry.timestamp, who, text, ...(entry.uuid ? { uuid: entry.uuid } : {}), ...(result?.tool_use_id ? { tool: result.tool_use_id } : {}) };
}

export function searchableWord(query: string): string {
  return query.split(/["\\\p{Cc}]+/u).reduce((longest, part) => (part.length > longest.length ? part : longest), "");
}

export function matchPattern(query: string): RegExp {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

export function hitSnippet(text: string, pattern: RegExp): string | null {
  const match = pattern.exec(text);
  if (!match) return null;
  const start = Math.max(0, match.index - SNIPPET_SIDE);
  const end = match.index + match[0].length + SNIPPET_SIDE;
  return `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`;
}
