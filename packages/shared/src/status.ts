import type { AgentUiLimit } from "./agent-pane.js";
import type { AgentStatus } from "./protocol.js";

export type ShownStatus = AgentStatus | "limit";

const GROUP_RANK: Record<ShownStatus, number> = { blocked: 5, working: 4, limit: 3, done: 2, idle: 1, unknown: 0 };

export function shownStatus(pane: { agent_status: AgentStatus; agent_limit?: AgentUiLimit | null }): ShownStatus {
  return pane.agent_limit ? "limit" : pane.agent_status;
}

export function groupStatus(statuses: ShownStatus[]): ShownStatus {
  return statuses.reduce((best, status) => (GROUP_RANK[status] > GROUP_RANK[best] ? status : best), "unknown");
}

export function holdKeyOf(keys: Iterable<string>, paneId: string): string | null {
  const key = `hold:${paneId}`;
  for (const item of keys) if (item === key || item.startsWith(`${key} `)) return item;
  return null;
}
