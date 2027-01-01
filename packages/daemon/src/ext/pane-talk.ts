import { plainPrompt, speakerOf, type AgentUiMessage, type AgentUiRequest } from "@handler/shared";
import { toolSummary } from "../agent/runtime/render.js";
import { ApiFailure } from "../state.js";
import { optNum, str, type ExtHost, type Params } from "./host.js";

const LINES = 20;
const MOST_LINES = 100;
const LETTERS = 8000;
const INTERRUPTED = /^\[Request interrupted by user(?: for tool use)?\]$/;

export interface PaneTalk {
  messages: readonly AgentUiMessage[];
  requests: readonly AgentUiRequest[];
}

export interface TalkLine {
  who: "user" | "claude" | "tool" | "notice";
  text: string;
}

interface Block {
  type?: string;
  text?: string;
  name?: string;
  input?: unknown;
}

interface Spoken {
  type?: string;
  parent_tool_use_id?: string | null;
  isSynthetic?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string };
  message?: { content?: unknown };
}

const toolLine = (name: string, input: unknown) => `${name} ${toolSummary(input)}`.trim();

function linesOf(message: Spoken): TalkLine[] {
  if (message.parent_tool_use_id || message.isSynthetic) return [];
  const content = message.message?.content;
  const blocks: Block[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as Block[]) : [];
  if (message.type === "assistant") {
    return blocks.flatMap((block): TalkLine[] => {
      if (block.type === "text" && block.text?.trim()) return [{ who: "claude", text: block.text.trim() }];
      return block.type?.endsWith("tool_use") ? [{ who: "tool", text: toolLine(block.name ?? "", block.input) }] : [];
    });
  }
  const text = blocks.map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("\n");
  if (message.type !== "user" || !text.trim() || INTERRUPTED.test(text.trim())) return [];
  const speaker = speakerOf({ text, origin: message.origin, isMeta: message.isMeta, isSummary: message.isCompactSummary });
  if (speaker === "user") return [{ who: "user", text: plainPrompt(text) }];
  return speaker === "sent" || speaker === "team" ? [{ who: "notice", text: plainPrompt(text) }] : [];
}

export function lastLines(messages: readonly AgentUiMessage[], count: number): TalkLine[] {
  const lines: TalkLine[] = [];
  for (let at = messages.length - 1; at >= 0 && lines.length < count; at -= 1) lines.unshift(...linesOf((messages[at]!.message ?? {}) as Spoken));
  return lines.slice(-count).map(({ who, text }) => ({ who, text: text.slice(0, LETTERS) }));
}

export async function paneTalk(host: ExtHost, params: Params) {
  const paneId = str(params, "pane_id");
  const talk = host.talk(paneId);
  if (!talk) throw new ApiFailure("no_session", `pane ${paneId} has no conversation`);
  const request = talk.requests[0];
  return {
    type: "ext_pane_talk",
    lines: lastLines(talk.messages, Math.min(MOST_LINES, Math.max(1, optNum(params, "count") ?? LINES))),
    waiting: request ? toolLine(request.tool_name, request.input) : null,
  };
}
