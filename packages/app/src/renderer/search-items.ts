import { teamName } from "./team-name.js";
import { locale, tr } from "@handler/shared/i18n";
import type { PaneInfo, SessionSnapshot } from "@handler/shared";
import { teamStatus } from "./dashboard-model.js";
import { isHeld } from "./holds.js";
import { prefs } from "./prefs.js";
import { basename, shortenHome } from "./kit/call.js";
import { kindOf } from "./workspace-kinds.js";
import { matchPrepared, Prepared, Term, type Match } from "./fuzzy.js";

const TITLE_BONUS = 40;
const RECENTS_KEY = "handler.search.recents";
const MAX_RECENTS = 120;

export type PlaceScope = "agent" | "pane" | "tab" | "blocked";

export const SIGILS: Record<string, PlaceScope> = { "@": "agent", "%": "pane", $: "tab", "!": "blocked" };

export interface Item {
  kind: "agent" | "tab" | "space" | "own" | "pane";
  key: string;
  title: string;
  detail: string;
  subtitle: string;
  workspaceId: string;
  workspaceLabel: string;
  tabId: string | null;
  paneId: string | null;
  agent: string | null;
  agentName: string | null;
  status: string;
  tabNumber: number | null;
  focused: boolean;
  fields: string[];
  prepared: Prepared[];
  detailField: number;
}

interface AgentRecord {
  pane_id?: string;
  tab_id?: string;
  workspace_id?: string;
  agent?: string | null;
  display_agent?: string | null;
  name?: string | null;
  agent_status?: string;
  agent_limit?: unknown;
  title?: string | null;
  cwd?: string | null;
  foreground_cwd?: string | null;
  terminal_title_stripped?: string | null;
}

function statusOrder(status: string): number {
  return ({ blocked: 0, limit: 0, done: 1, working: 2, idle: 3, none: 5 } as Record<string, number>)[status] ?? 4;
}

function clean(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u0008\u000a-\u001f]/g, "").trim();
}

function first(...values: unknown[]): string {
  for (const value of values) {
    const cleaned = clean(value);
    if (cleaned) return cleaned;
  }
  return "";
}

function normalize(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(" ").toLowerCase();
}

function summaryRepeatsTitle(summary: string, title: string, cwd: string, workspace: string): boolean {
  if (normalize(summary) === normalize(title)) return true;
  const index = summary.lastIndexOf(" | ");
  if (index < 0) return false;
  const head = summary.slice(0, index);
  const suffix = normalize(summary.slice(index + 3));
  const folder = normalize(basename(cwd));
  return normalize(head) === normalize(title) && ((folder !== "" && suffix === folder) || (normalize(workspace) !== "" && suffix === normalize(workspace)));
}

function makeItem(init: Omit<Item, "fields" | "prepared" | "detailField">, extraTerms: string[] = []): Item {
  const number = init.tabNumber !== null ? `#${init.tabNumber}` : "";
  const candidates = [init.title, init.detail, init.subtitle, init.workspaceLabel, ...extraTerms, init.agent ?? "", init.agentName ?? "", init.status, number];
  const seen = new Set<string>();
  const fields: string[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    fields.push(candidate);
  }
  const detailField = init.detail ? fields.indexOf(init.detail) : -1;
  return { ...init, fields, prepared: fields.map((field) => new Prepared(field)), detailField };
}

function agentsOf(snapshot: SessionSnapshot): AgentRecord[] {
  const listed = (snapshot.agents ?? []) as AgentRecord[];
  if (listed.length > 0) return listed;
  return snapshot.panes.filter((pane) => pane.agent && pane.kind !== "plugin").map((pane) => ({ ...pane }) as AgentRecord);
}

function tabItems(snapshot: SessionSnapshot): Item[] {
  const labels = new Map(snapshot.workspaces.map((ws) => [ws.workspace_id, first(teamName(ws), tr("search.workspace", { number: ws.number }))]));
  const panes = new Map(snapshot.panes.map((pane) => [pane.pane_id, pane]));
  const firstPane = new Map<string, PaneInfo>();
  for (const pane of snapshot.panes) if (!firstPane.has(pane.tab_id) && pane.kind !== "plugin") firstPane.set(pane.tab_id, pane);
  const agentsByTab = new Map<string, AgentRecord[]>();
  for (const agent of agentsOf(snapshot)) {
    if (!agent.tab_id) continue;
    agentsByTab.set(agent.tab_id, [...(agentsByTab.get(agent.tab_id) ?? []), agent]);
  }
  const items: Item[] = [];
  for (const tab of snapshot.tabs) {
    const workspaceLabel = labels.get(tab.workspace_id) ?? "";
    const tabAgents = agentsByTab.get(tab.tab_id) ?? [];
    const label = clean(tab.label);
    if (tabAgents.length === 0) {
      const pane = firstPane.get(tab.tab_id) ?? snapshot.panes.find((each) => each.tab_id === tab.tab_id && !each.popup_id);
      const named = pane?.kind === "plugin" && tab.auto_label ? clean(tab.auto_label) : label;
      const cwd = shortenHome(first(pane?.foreground_cwd, pane?.cwd));
      items.push(
        makeItem({ kind: "tab", key: tab.tab_id, title: first(named, basename(cwd), "tab"), detail: "", subtitle: cwd, workspaceId: tab.workspace_id, workspaceLabel, tabId: tab.tab_id, paneId: pane?.pane_id ?? null, agent: null, agentName: null, status: pane?.kind === "plugin" ? "none" : clean(tab.agent_status) || "none", tabNumber: tab.number, focused: tab.tab_id === snapshot.focused_tab_id }),
      );
      continue;
    }
    for (const agent of tabAgents) {
      const pane = agent.pane_id ? panes.get(agent.pane_id) : undefined;
      const cwd = shortenHome(first(agent.foreground_cwd, agent.cwd, pane?.foreground_cwd, pane?.cwd));
      const summary = first(pane?.title, agent.title, pane?.label, agent.terminal_title_stripped, pane?.terminal_title_stripped);
      const title = first(label, summary, basename(cwd), "agent");
      const detail = summaryRepeatsTitle(summary, title, cwd, workspaceLabel) ? "" : summary;
      items.push(
        makeItem({
          kind: "agent",
          key: agent.pane_id ?? tab.tab_id,
          title,
          detail,
          subtitle: cwd,
          workspaceId: tab.workspace_id,
          workspaceLabel,
          tabId: tab.tab_id,
          paneId: agent.pane_id ?? null,
          agent: first(agent.display_agent, agent.agent) || null,
          agentName: first(agent.name) || null,
          status: agent.agent_limit ? "limit" : clean(agent.agent_status) || "none",
          tabNumber: tab.number,
          focused: agent.pane_id === snapshot.focused_pane_id || (tabAgents.length === 1 && tab.tab_id === snapshot.focused_tab_id),
        }),
      );
    }
  }
  if (snapshot.workspaces.length > 1) {
    for (const ws of snapshot.workspaces) {
      const active = snapshot.tabs.find((tab) => tab.tab_id === ws.active_tab_id);
      const label = labels.get(ws.workspace_id) ?? ws.workspace_id;
      const own = kindOf(ws);
      const terms = own?.words ?? ["team", "space", "workspace"];
      items.push(makeItem({ kind: own ? "own" : "space", key: ws.workspace_id, title: label, detail: "", subtitle: clean(active?.label), workspaceId: ws.workspace_id, workspaceLabel: label, tabId: null, paneId: null, agent: null, agentName: null, status: teamStatus(snapshot, isHeld, ws), tabNumber: null, focused: ws.focused }, terms));
    }
  }
  return items;
}

function paneItems(snapshot: SessionSnapshot): Item[] {
  const labels = new Map(snapshot.workspaces.map((ws) => [ws.workspace_id, first(teamName(ws), tr("search.workspace", { number: ws.number }))]));
  const tabs = new Map(snapshot.tabs.map((tab) => [tab.tab_id, tab]));
  const items: Item[] = [];
  for (const pane of snapshot.panes) {
    const name = clean(pane.label);
    if (!name || pane.kind === "plugin") continue;
    const tab = tabs.get(pane.tab_id);
    const tabLabel = clean(tab?.label);
    items.push(
      makeItem(
        {
          kind: "pane",
          key: `pane:${pane.pane_id}`,
          title: name,
          detail: tabLabel && tabLabel.toLowerCase() !== name.toLowerCase() ? tabLabel : "",
          subtitle: shortenHome(first(pane.foreground_cwd, pane.cwd)),
          workspaceId: pane.workspace_id,
          workspaceLabel: labels.get(pane.workspace_id) ?? "",
          tabId: pane.tab_id,
          paneId: pane.pane_id,
          agent: first(pane.display_agent, pane.agent) || null,
          agentName: null,
          status: pane.agent_limit ? "limit" : clean(pane.agent_status) || "none",
          tabNumber: tab?.number ?? null,
          focused: pane.pane_id === snapshot.focused_pane_id,
        },
        ["pane", pane.pane_id, first(pane.terminal_title_stripped, pane.title)],
      ),
    );
  }
  return items;
}

interface Recent {
  key: string;
  title: string;
  ts: number;
}

function loadRecents(): Recent[] {
  try {
    const parsed = JSON.parse(prefs.getItem(RECENTS_KEY) ?? "[]") as Recent[];
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry?.key === "string" && entry.key).slice(0, MAX_RECENTS) : [];
  } catch {
    return [];
  }
}

function saveRecents(recents: Recent[]): void {
  prefs.setItem(RECENTS_KEY, JSON.stringify(recents.slice(0, MAX_RECENTS)));
}

function rankOf(recents: Recent[], key: string, title: string): number | null {
  const byKey = recents.findIndex((entry) => entry.key === key);
  if (byKey >= 0) return byKey;
  if (title) {
    const byTitle = recents.findIndex((entry) => entry.title === title);
    if (byTitle >= 0) return byTitle;
  }
  return null;
}

export function remember(item: Item): void {
  const recents = loadRecents();
  if (recents[0]?.key === item.key) return;
  saveRecents([{ key: item.key, title: item.title, ts: Math.floor(Date.now() / 1000) }, ...recents.filter((entry) => entry.key !== item.key)]);
}

function scoreItem(terms: Term[], item: Item): { score: number; fieldPositions: Map<number, number[]> } | null {
  let total = 0;
  const fieldPositions = new Map<number, number[]>();
  for (const term of terms) {
    let best: { value: number; index: number; found: Match } | null = null;
    item.prepared.forEach((field, index) => {
      const found = matchPrepared(term, field);
      if (!found) return;
      const value = found.score + (index === 0 ? TITLE_BONUS : 0);
      if (!best || value > best.value) best = { value, index, found };
    });
    if (!best) return null;
    const chosen = best as { value: number; index: number; found: Match };
    total += chosen.value;
    if (chosen.found.positions.length > 0) fieldPositions.set(chosen.index, [...(fieldPositions.get(chosen.index) ?? []), ...chosen.found.positions]);
  }
  for (const [index, marks] of fieldPositions) fieldPositions.set(index, [...new Set(marks)].sort((a, b) => a - b));
  return { score: total, fieldPositions };
}

function inScope(item: Item, scope: PlaceScope | null): boolean {
  if (scope === "blocked") return item.status === "blocked" || item.status === "done";
  return scope === null || item.kind === scope;
}

function isTeam(item: Item): boolean {
  return item.kind === "space" || item.kind === "own";
}

export function recentItems(items: Item[]): Item[] {
  const recents = loadRecents();
  return items
    .filter((item) => !item.focused && !isTeam(item))
    .flatMap((item) => {
      const rank = rankOf(recents, item.key, item.title);
      return rank === null ? [] : [{ item, rank }];
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ item }) => item);
}

function restingItems(items: Item[]): Item[] {
  const recent = recentItems(items);
  const rest = items
    .filter((item) => !recent.includes(item))
    .sort(
      (a, b) =>
        Number(a.focused) - Number(b.focused) ||
        Number(isTeam(a)) - Number(isTeam(b)) ||
        statusOrder(a.status) - statusOrder(b.status) ||
        a.workspaceLabel.localeCompare(b.workspaceLabel, locale()) ||
        (a.tabNumber ?? Infinity) - (b.tabNumber ?? Infinity) ||
        a.title.localeCompare(b.title, locale()),
    );
  return [...recent, ...rest];
}

export function findItems(items: Item[], words: string[], scope: PlaceScope | null): Item[] {
  const candidates = items.filter((item) => inScope(item, scope));
  if (words.length === 0) return restingItems(candidates);
  const terms = words.map((word) => new Term(word));
  const recents = loadRecents();
  return candidates
    .flatMap((item) => {
      const found = scoreItem(terms, item);
      return found ? [{ item, score: found.score, rank: rankOf(recents, item.key, item.title) ?? MAX_RECENTS }] : [];
    })
    .sort((a, b) => b.score - a.score || a.rank - b.rank || statusOrder(a.item.status) - statusOrder(b.item.status) || a.item.title.length - b.item.title.length)
    .map(({ item }) => item);
}

export function marksOf(item: Item, words: string[]): Map<number, number[]> {
  return scoreItem(words.map((word) => new Term(word)), item)?.fieldPositions ?? new Map();
}

export function placeItems(snapshot: SessionSnapshot): Item[] {
  return [...tabItems(snapshot), ...paneItems(snapshot)];
}
