import { teamName } from "./team-name.js";
import { isTeam } from "./workspace-kinds.js";
import { agentDisplayName } from "@handler/shared/agent-names";
import { tr } from "@handler/shared/i18n";
import { shortenHome } from "./kit/call.js";
import type { AgentUiAsk, PaneInfo, PaneRequest, SessionSnapshot, TabInfo, WorkspaceInfo } from "@handler/shared";
import { backgroundText } from "@handler/shared/agent-pane";
import { helpersWork, starterHears } from "@handler/shared/notice";
import { groupStatus, shownStatus, type ShownStatus } from "@handler/shared/status";
import type { PluginMenuItem, PluginTeamMember, PluginWaiting } from "@handler/shared/plugin-api";
import type { PluginTeams, PluginWaitings } from "./plugin-host.js";
import { reasonFirst } from "./panes/agent/consent.js";
import { waitingText } from "./panes/agent/limits.js";

const QUIET_MS = 20 * 60 * 1000;
const IDLE_MS = 6 * 3600 * 1000;

export interface PaneActivity {
  moved_at: number | null;
  status_at: number | null;
  request: Omit<PaneRequest, "id"> | null;
}

export type Activity = Record<string, PaneActivity>;

export interface NeedRow {
  key: string;
  skip: string;
  paneId: string | null;
  workspaceId: string | null;
  where: string;
  text: string;
  at: number | null;
  ask: AgentUiAsk | null;
  plugin: PluginWaiting | null;
}

export { groupStatus, shownStatus, type ShownStatus };

export interface MemberRow {
  key: string;
  paneId: string | null;
  workspaceId: string;
  tab: string;
  lead: boolean;
  status: ShownStatus;
  text: string;
  background: boolean;
  at: number | null;
  since: number | null;
  warning: string | null;
  file: string | null;
  menu: PluginMenuItem[];
}

export interface TeamBlock {
  workspaceId: string;
  label: string;
  working: number;
  blocked: number;
  warnings: number;
  rows: MemberRow[];
}

const STATUS_ORDER: Record<ShownStatus, number> = { blocked: 0, limit: 0.5, working: 1, done: 2, idle: 3, unknown: 4 };

export const STATUS_LABEL: Record<ShownStatus, string> = { working: tr("dashboard.working"), blocked: tr("dashboard.needs_approval"), limit: tr("dashboard.stopped_by_limit"), idle: tr("dashboard.idle"), done: tr("dashboard.done"), unknown: tr("dashboard.unknown") };

export function ago(at: number | null, now: number): string {
  if (!at) return "";
  const minutes = Math.floor(Math.max(0, now - at) / 60000);
  if (minutes < 1) return tr("dashboard.just_now");
  if (minutes < 60) return tr("dashboard.m_ago", { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tr("dashboard.h_ago", { hours });
  return tr("dashboard.d_ago", { days: Math.floor(hours / 24) });
}

export function waited(at: number | null, now: number): string {
  const minutes = at ? Math.floor(Math.max(0, now - at) / 60000) : 0;
  if (minutes < 1) return ago(at, now);
  if (minutes < 60) return tr("dashboard.for_minutes", { minutes });
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? tr("dashboard.for_hours", { hours }) : tr("dashboard.for_days", { days: Math.floor(hours / 24) });
}

function statusAmong(snapshot: SessionSnapshot | null, held: Held, inside: (pane: PaneInfo) => boolean): ShownStatus {
  return groupStatus((snapshot?.panes ?? []).filter((pane) => isAgentPane(pane) && inside(pane) && !held(pane.pane_id)).map(shownStatus));
}

export function teamStatus(snapshot: SessionSnapshot | null, held: Held, workspace: WorkspaceInfo): ShownStatus {
  return statusAmong(snapshot, held, (pane) => pane.workspace_id === workspace.workspace_id);
}

export function tabMark(snapshot: SessionSnapshot | null, held: Held, tabId: string): ShownStatus | null {
  const status = statusAmong(snapshot, held, (pane) => pane.tab_id === tabId);
  return status === "idle" || status === "unknown" ? null : status;
}

function isAgentPane(pane: PaneInfo): boolean {
  return !pane.popup_id && (!!pane.agent || pane.kind === "agent");
}

export interface IdleRow {
  paneId: string;
  where: string;
  text: string;
  at: number;
}

export interface HeldRow {
  paneId: string;
  where: string;
  status: ShownStatus;
  reason: string | null;
}

type Held = (paneId: string) => boolean;
type Skipped = (key: string) => boolean;

const askSkip = (paneId: string, id: string) => `ask:${paneId}:${id}`;
export const sameAskSkip = (paneId: string, { id, text }: AgentUiAsk) => `${askSkip(paneId, id)} ${text}`;
export const NO_WAITINGS: PluginWaitings = { items: [], ready: true, hides: () => false };
export const NO_TEAMS: PluginTeams = { member: () => null, missing: () => [] };
export const requestSkip = (paneId: string, id = "") => `request:${paneId}:${id}`;

export function asksOf(snapshot: SessionSnapshot, pane: PaneInfo, more: PluginWaitings): AgentUiAsk[] {
  const tab = snapshot.tabs.find((item) => item.tab_id === pane.tab_id);
  return tab?.role?.rank === "member" ? [] : (pane.agent_asks ?? []).filter((ask) => !more.hides(ask, pane.pane_id));
}

export { helpersWork, starterHears };

interface Waiting {
  pane: PaneInfo;
  skip: string;
  ask: AgentUiAsk | null;
  request: PaneRequest | null;
  first: boolean;
}

function blockedOn(pane: PaneInfo, skipped: Skipped): Waiting[] {
  if (pane.agent_status !== "blocked") return [];
  const requests = pane.agent_requests ?? [];
  if (requests.length === 0) return [{ pane, skip: requestSkip(pane.pane_id), ask: null, request: null, first: true }].filter(({ skip }) => !skipped(skip));
  const at = requests.findIndex(({ id }) => !skipped(requestSkip(pane.pane_id, id)));
  return at < 0 ? [] : [{ pane, skip: requestSkip(pane.pane_id, requests[at]!.id), ask: null, request: requests[at]!, first: at === 0 }];
}

function waiting(snapshot: SessionSnapshot, held: Held, skipped: Skipped, more: PluginWaitings): Waiting[] {
  const teams = new Set(snapshot.workspaces.filter(isTeam).map((w) => w.workspace_id));
  return snapshot.panes
    .filter((pane) => teams.has(pane.workspace_id) && isAgentPane(pane) && !held(pane.pane_id))
    .flatMap((pane) => [
      ...blockedOn(pane, skipped),
      ...asksOf(snapshot, pane, more)
        .map((ask) => ({ pane, skip: sameAskSkip(pane.pane_id, ask), ask, request: null, first: true }))
        .filter(({ skip, ask }) => !skipped(skip) && !skipped(askSkip(pane.pane_id, ask.id))),
    ]);
}

export function skipRemains(key: string, snapshot: SessionSnapshot, more: PluginWaitings): boolean {
  if (!key.startsWith("ask:") && !key.startsWith("request:")) return !more.ready || more.items.length === 0 || more.items.some((item) => item.key === key);
  return snapshot.panes.some(({ pane_id: paneId, agent_asks: asks = [], agent_requests: requests = [] }) => {
    if (key.startsWith(askSkip(paneId, ""))) return asks.length === 0 || asks.some(({ id }) => key === askSkip(paneId, id) || key.startsWith(`${askSkip(paneId, id)} `));
    return key.startsWith(requestSkip(paneId)) && (requests.length === 0 || requests.some(({ id }) => key === requestSkip(paneId, id)));
  });
}

function latest(...times: (number | null | undefined)[]): number | null {
  const known = times.filter((t): t is number => typeof t === "number" && t > 0);
  return known.length > 0 ? Math.max(...known) : null;
}

function warningOf(pane: PaneInfo, member: PluginTeamMember | null, at: number | null, now: number): string | null {
  if (pane.restore_error || !pane.agent) return tr("dashboard.interrupted");
  if (pane.agent_limit) return STATUS_LABEL.limit;
  const quiet = at !== null && now - at > QUIET_MS;
  const told = member?.warning;
  if (pane.agent_background) return null;
  if (pane.agent_status === "working") return quiet ? tr("dashboard.no_progress") : told?.while === "working" && (told.at ?? Infinity) >= (at ?? 0) ? told.label : null;
  if (pane.agent_status === "blocked" || !member?.owes) return null;
  if (told?.while === "resting") return told.label;
  return quiet ? tr("dashboard.stopped_for_a_while") : null;
}

export function titleOf(pane: PaneInfo): string {
  if (pane.agent_limit) return waitingText(pane.agent_limit);
  const title = pane.terminal_title_stripped ?? pane.terminal_title ?? pane.title ?? "";
  return pane.agent_gist ?? (title === "Claude Code" ? "" : title);
}

export function doing(pane: PaneInfo): string {
  return backgroundText(pane.agent_background ?? []) ?? pane.agent_step ?? titleOf(pane);
}

function memberRow(pane: PaneInfo, tab: TabInfo, member: PluginTeamMember | null, activity: PaneActivity | undefined, now: number): MemberRow {
  const at = latest(activity?.moved_at, activity?.status_at, member?.moved_at);
  const warning = warningOf(pane, member, at, now);
  const title = titleOf(pane);
  const told = member?.warning && warning === member.warning.label ? member.warning.text : null;
  const fixed = pane.restore_error ?? (pane.agent_limit ? title : null) ?? told ?? null;
  const behind = backgroundText(pane.agent_background ?? []);
  const text = fixed ?? behind ?? member?.text ?? pane.agent_step ?? (title || (member?.past ?? ""));
  const since = pane.agent_status === "working" && !warning ? (member?.since ?? (pane.agent_since ? Date.parse(pane.agent_since) : null)) : null;
  return { key: `pane:${pane.pane_id}`, paneId: pane.pane_id, workspaceId: pane.workspace_id, tab: tab.label, lead: tab.role?.rank === "lead", status: shownStatus(pane), text, background: fixed === null && behind !== null, at, since, warning, file: member?.file ?? null, menu: member?.menu ?? [] };
}

function rank(row: MemberRow): number {
  if (row.lead) return -1;
  return row.warning ? 0.5 : STATUS_ORDER[row.status];
}

export function buildTeams(snapshot: SessionSnapshot, activity: Activity | null, now: number, held: Held, teams: PluginTeams): TeamBlock[] {
  const out: TeamBlock[] = [];
  for (const workspace of snapshot.workspaces.filter(isTeam)) {
    const rows = snapshot.tabs
      .filter((tab) => tab.workspace_id === workspace.workspace_id)
      .flatMap((tab) => {
        const member = teams.member(tab.tab_id);
        return snapshot.panes
          .filter((pane) => pane.tab_id === tab.tab_id && isAgentPane(pane))
          .map((pane, index) => (held(pane.pane_id) ? null : memberRow(pane, tab, index === 0 ? member : null, activity?.[pane.pane_id], now)))
          .filter((row) => row !== null);
      });
    for (const { key, paneId, tab, lead = false, text, at } of teams.missing(workspace.workspace_id)) {
      rows.push({ key, paneId, workspaceId: workspace.workspace_id, tab, lead, status: "unknown", text, background: false, at, since: null, warning: tr("dashboard.interrupted"), file: null, menu: [] });
    }
    if (rows.length === 0) continue;
    rows.sort((a, b) => rank(a) - rank(b));
    out.push({
      workspaceId: workspace.workspace_id,
      label: teamName(workspace),
      working: rows.filter((row) => row.status === "working").length,
      blocked: rows.filter((row) => row.status === "blocked").length,
      warnings: rows.filter((row) => row.warning).length,
      rows,
    });
  }
  return out;
}

export interface TeamSessions {
  label: string;
  sessions: { paneId: string; tab: string; status: ShownStatus }[];
}

export function sessionsOf(snapshot: SessionSnapshot): TeamSessions[] {
  return snapshot.workspaces.filter(isTeam).flatMap((workspace) => {
    const sessions = snapshot.tabs
      .filter((tab) => tab.workspace_id === workspace.workspace_id)
      .flatMap((tab) =>
        snapshot.panes
          .filter((pane) => pane.tab_id === tab.tab_id && pane.kind === "agent" && !pane.popup_id && !!pane.agent && !pane.restore_error)
          .map((pane) => ({ paneId: pane.pane_id, tab: tab.label === String(tab.number) ? (tab.auto_label ?? (titleOf(pane) || agentDisplayName(pane.agent))) : tab.label, status: shownStatus(pane) })),
      );
    return sessions.length > 0 ? [{ label: teamName(workspace), sessions }] : [];
  });
}

function teamOf(snapshot: SessionSnapshot, workspaceId: string | null): string | null {
  const workspace = snapshot.workspaces.find((each) => each.workspace_id === workspaceId);
  return workspace ? teamName(workspace) : null;
}

function placeOf(snapshot: SessionSnapshot, pane: PaneInfo): string {
  const workspace = teamOf(snapshot, pane.workspace_id) ?? "";
  const tab = snapshot.tabs.find((t) => t.tab_id === pane.tab_id);
  return tab && tab.label !== String(tab.number) ? `${workspace} · ${tab.label}` : workspace;
}

function workPlace(snapshot: SessionSnapshot, pane: PaneInfo): string {
  const lead = snapshot.tabs.find((tab) => tab.tab_id === pane.tab_id)?.role?.rank === "lead";
  return lead ? (teamOf(snapshot, pane.workspace_id) ?? "") : placeOf(snapshot, pane);
}

export function buildWorking(snapshot: SessionSnapshot, held: Held): { paneId: string; text: string }[] {
  return snapshot.panes
    .filter((pane) => isAgentPane(pane) && !held(pane.pane_id) && shownStatus(pane) === "working")
    .map((pane) => ({ paneId: pane.pane_id, text: [workPlace(snapshot, pane), doing(pane)].filter(Boolean).join(" · ") }));
}

export function buildIdle(snapshot: SessionSnapshot, activity: Activity | null, now: number, held: Held): IdleRow[] {
  const teams = new Set(snapshot.workspaces.filter(isTeam).map((w) => w.workspace_id));
  return snapshot.panes
    .filter((pane) => teams.has(pane.workspace_id) && isAgentPane(pane) && !held(pane.pane_id) && pane.agent_status !== "working" && pane.agent_status !== "blocked" && !pane.agent_limit)
    .flatMap((pane) => {
      const at = latest(activity?.[pane.pane_id]?.moved_at, activity?.[pane.pane_id]?.status_at);
      if (at === null || now - at < IDLE_MS) return [];
      return [{ paneId: pane.pane_id, where: placeOf(snapshot, pane), text: titleOf(pane), at }];
    })
    .sort((a, b) => a.at - b.at);
}

export function buildHeld(snapshot: SessionSnapshot, reasonOf: (paneId: string) => string | null, held: Held): HeldRow[] {
  return snapshot.panes.filter((pane) => held(pane.pane_id)).map((pane) => ({ paneId: pane.pane_id, where: placeOf(snapshot, pane), status: shownStatus(pane), reason: reasonOf(pane.pane_id) }));
}

function requestText(pane: PaneInfo, request: PaneActivity["request"] | undefined): string {
  const text = request ? (reasonFirst(request) ?? shortenHome(request.text)) : "";
  if (!request?.tool || request.tool === "AskUserQuestion") return text || titleOf(pane) || STATUS_LABEL.blocked;
  return text ? tr("dashboard.approve", { tool: request.tool, text }) : tr("dashboard.approve_2", { tool: request.tool });
}

function pluginNeeds(snapshot: SessionSnapshot, held: Held, skipped: Skipped, items: PluginWaiting[]): NeedRow[] {
  return items
    .filter((item) => (item.paneId === null || !held(item.paneId)) && !skipped(item.key))
    .map((item) => {
      const pane = snapshot.panes.find(({ pane_id }) => pane_id === item.paneId);
      const where = pane ? workPlace(snapshot, pane) : (teamOf(snapshot, item.workspaceId) ?? item.title);
      return { key: `need:${item.key}`, skip: item.key, paneId: pane?.pane_id ?? null, workspaceId: item.workspaceId, where, text: item.text, at: item.at, ask: null, plugin: item };
    });
}

export function buildNeeds(snapshot: SessionSnapshot, activity: Activity | null, held: Held, skipped: Skipped, more: PluginWaitings = NO_WAITINGS): NeedRow[] {
  const asked = waiting(snapshot, held, skipped, more).map(({ pane, skip, ask, request, first }): NeedRow => {
    const base = { key: ["need", pane.pane_id, ...(ask ? [ask.id] : [])].join(":"), skip, paneId: pane.pane_id, workspaceId: pane.workspace_id, where: workPlace(snapshot, pane), ask, plugin: null };
    const moved = activity?.[pane.pane_id];
    if (!ask) return { ...base, text: requestText(pane, (activity || !first ? request : null) ?? moved?.request), at: moved?.status_at ?? null };
    return { ...base, text: ask.line, at: ask.at ? Date.parse(ask.at) : null };
  });
  return [...asked, ...pluginNeeds(snapshot, held, skipped, more.items)]
    .sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
}
