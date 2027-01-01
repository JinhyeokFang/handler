import { automaticMark } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import type { AgentUiLimit } from "@handler/shared";

export const LIMIT_ERROR = "usage_limit_reached";
export interface ProfileMove {
  profile: string | null;
  note: string;
  text(stoppedTasks: string[]): string;
}

export const LIMIT_GRACE_MS = 30_000;
export const limitContinueText = (): string => tr("agent.continue_after_limit", { mark: automaticMark() });

const SHORT_KIND = "five_hour";

export function limitHit(message: object): Omit<AgentUiLimit, "resume"> | null {
  const { api_error: error, api_error_params: params, parent_tool_use_id: parent } = message as { api_error?: unknown; api_error_params?: { rate_limit_info?: Record<string, unknown> } | null; parent_tool_use_id?: string | null };
  if (error !== LIMIT_ERROR || parent) return null;
  const info = params?.rate_limit_info ?? {};
  const time = [info.resetsAt, info.overageResetsAt].find((value) => typeof value === "number") as number | undefined;
  return { kind: typeof info.rateLimitType === "string" ? info.rateLimitType : null, resets_at: time ?? null };
}

export function continuesItself(hit: Omit<AgentUiLimit, "resume">, now: number): boolean {
  return hit.kind === SHORT_KIND && hit.resets_at !== null && hit.resets_at * 1000 > now;
}

export function limitDue(limit: AgentUiLimit | null, now: number): boolean {
  return limit !== null && limit.resume && limit.resets_at !== null && limit.resets_at * 1000 + LIMIT_GRACE_MS <= now;
}
