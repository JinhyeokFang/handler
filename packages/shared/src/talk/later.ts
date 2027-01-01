import type { AgentUiLaterPicture } from "../agent-pane.js";

export interface LaterAsk {
  uuid: string;
  tool_use_id: string;
  index: number;
  at?: number;
  width?: number;
  height?: number;
}

const SCHEME = "later:";

export function laterUrl({ message, index, at, width, height }: AgentUiLaterPicture, toolUseId: string): string {
  return SCHEME + JSON.stringify({ uuid: message, tool_use_id: toolUseId, index, at, width, height });
}

export function laterAsk(url: string): LaterAsk | null {
  return url.startsWith(SCHEME) ? (JSON.parse(url.slice(SCHEME.length)) as LaterAsk) : null;
}
