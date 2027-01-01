import type { AgentUiLaterPicture, AgentUiMessage } from "@handler/shared";
import { pictureSize } from "@handler/shared/talk/picture-size";

type Json = Record<string, any>;

export interface PictureAsk {
  message: string;
  toolUseId: string;
  index: number;
  at: number | null;
}

function resultParts(message: Json): Json[] {
  const content = message.message?.content;
  return Array.isArray(content) ? content.filter((block: Json) => block?.type === "tool_result" && Array.isArray(block.content)) : [];
}

export function laterParts(parts: Json[], message: string, at?: number): Json[] {
  let index = 0;
  return parts.map((part) => {
    if (part?.type !== "image") return part;
    index += 1;
    if (part.source?.type !== "base64") return part;
    const source: AgentUiLaterPicture = { type: "later", media_type: part.source.media_type, message, index, ...pictureSize(part.source.data), ...(at === undefined ? {} : { at }) };
    return { type: "image", source };
  });
}

export function withLaterPictures(entries: AgentUiMessage[]): AgentUiMessage[] {
  return entries.map((entry) => {
    const message = entry.message as Json;
    if (message.type !== "user" || typeof message.uuid !== "string") return entry;
    const holding = new Set(resultParts(message).filter((block) => block.content.some((part: Json) => part?.type === "image")));
    if (holding.size === 0) return entry;
    const content = message.message.content.map((block: Json) => (holding.has(block) ? { ...block, content: laterParts(block.content, message.uuid) } : block));
    return { ...entry, message: { ...message, message: { ...message.message, content } } };
  });
}

export function pictureOf(message: Json, { toolUseId, index }: PictureAsk): { media_type: string; data: string } | null {
  const block = resultParts(message).find((item) => item.tool_use_id === toolUseId);
  const source = block?.content.filter((part: Json) => part?.type === "image")[index - 1]?.source;
  return source?.type === "base64" ? { media_type: source.media_type, data: source.data } : null;
}
