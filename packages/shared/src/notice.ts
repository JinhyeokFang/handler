import type { AgentUiAsk } from "./agent-pane.js";
import type { MessageKey } from "./i18n.js";
import type { AgentStatus, PaneInfo, SessionSnapshot } from "./protocol.js";

export function starterHears(snapshot: SessionSnapshot, pane: PaneInfo): boolean {
  const starter = pane.parent_pane_id ? snapshot.panes.find((item) => item.pane_id === pane.parent_pane_id) : undefined;
  return !!starter?.agent && !!pane.agent && !pane.agent_end?.typed;
}

export function helpersWork(snapshot: SessionSnapshot, pane: PaneInfo): boolean {
  return pane.agent_end?.typed === false && snapshot.panes.some((item) => item.parent_pane_id === pane.pane_id && (item.agent_status === "working" || !!item.agent_background?.length));
}

export interface Notice {
  kind: "finished" | "request";
  title: MessageKey;
  ask: AgentUiAsk | null;
  quiet: boolean;
}

export function noticeOf(snapshot: SessionSnapshot, pane: PaneInfo, before: AgentStatus, childFinished: boolean): Notice | null {
  const now = pane.agent_status;
  const ended = before === "working" && (now === "done" || now === "idle");
  if (now !== "blocked" && !ended) return null;
  const role = snapshot.tabs.find((tab) => tab.tab_id === pane.tab_id)?.role?.rank;
  const ask = role === "member" || now === "blocked" ? null : (pane.agent_asks?.at(-1) ?? null);
  const failed = ended && pane.agent_end?.failed === true;
  const kind = now === "blocked" || pane.agent_limit || failed || ask ? "request" : "finished";
  const title = pane.agent_limit ? "window.stopped_by_a_limit" : failed ? "window.stopped_by_an_error" : kind === "request" ? "window.waiting_for_an_answer" : "window.finished";
  return { kind, title, ask, quiet: kind === "finished" && !childFinished && (starterHears(snapshot, pane) || helpersWork(snapshot, pane)) };
}
