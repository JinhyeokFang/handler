import { formatDate, tr } from "../i18n.js";
import type { AgentUiLimit } from "../agent-pane.js";

const LIMIT_NAMES: Record<string, string> = {
  five_hour: tr("chat.n5_hour_limit"),
  seven_day: tr("chat.weekly_limit"),
  seven_day_opus: tr("chat.weekly_opus_limit"),
  seven_day_sonnet: tr("chat.weekly_sonnet_limit"),
  seven_day_overage_included: tr("chat.weekly_model_limit"),
  overage: tr("chat.extra_usage_limit"),
};

export interface LimitWindow {
  utilization: number | null;
  resetsAt: number | null;
  status: string;
}

export function limitName(kind: string | null | undefined): string {
  return (kind && LIMIT_NAMES[kind]) || tr("chat.usage_limit");
}

export function limitPercent(utilization: number | null): number | null {
  return utilization === null ? null : Math.round(utilization * 100);
}

export function resetText(resetsAt: number, now = new Date(), dated = false): string {
  const date = new Date(resetsAt * 1000);
  const time = formatDate(date, date.getMinutes() ? { hour: "numeric", minute: "2-digit", hour12: true } : { hour: "numeric", hour12: true });
  if (!dated && date.toDateString() === now.toDateString()) return tr("chat.resets_at", { time });
  return tr("chat.resets_on", { date: formatDate(date, { month: "long", day: "numeric" }), weekday: formatDate(date, { weekday: "short" }), time });
}

export function limitText(kind: string | null | undefined, limit: LimitWindow, others: Record<string, LimitWindow> = {}, now = new Date()): string {
  const percent = limitPercent(limit.utilization);
  const parts = [tr(limit.status === "rejected" ? "chat.limit_reached" : percent === null ? "chat.limit_almost_reached" : "chat.limit_used", { limit: limitName(kind), percent })];
  if (limit.resetsAt !== null) parts.push(resetText(limit.resetsAt, now));
  for (const [other, window] of Object.entries(others)) {
    if (other === kind || !LIMIT_NAMES[other] || window.utilization === null) continue;
    if (window.resetsAt !== null && window.resetsAt * 1000 <= now.getTime()) continue;
    parts.push(`${LIMIT_NAMES[other]} ${limitPercent(window.utilization)}%`);
  }
  return parts.join(" · ");
}

export function stoppedText({ kind, resets_at: at }: Pick<AgentUiLimit, "kind" | "resets_at">, now = new Date()): string {
  return [tr("chat.limit_reached", { limit: limitName(kind) }), ...(at === null ? [] : [resetText(at, now, kind !== "five_hour")])].join(" · ");
}

export function waitingText(limit: AgentUiLimit, now = new Date()): string {
  return `${stoppedText(limit, now)}${limit.resume ? ` · ${tr("chat.continues_after_reset")}` : ""}`;
}
