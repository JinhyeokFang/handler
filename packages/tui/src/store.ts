import { hostname } from "node:os";
import { compareInAgentView, inAgentView, type AgentViewEntry } from "@handler/shared/agent-view";
import { placeOfId } from "@handler/shared/joined/names";
import { groupStatus, holdKeyOf, shownStatus, type ShownStatus } from "@handler/shared/status";
import type { AgentStatus, HandlerConfig, LayoutNode, PaneInfo, SessionSnapshot, TabInfo, TabLayoutEvent, WorkspaceInfo, WorkspaceMachine } from "@handler/shared";

export interface AgentEntry {
  pane: PaneInfo;
  workspace: WorkspaceInfo;
  tab: TabInfo | undefined;
}

const URGENCY: Record<ShownStatus, number> = { blocked: 5, done: 4, working: 3, limit: 2, idle: 1, unknown: 0 };

export function panesOf(node: LayoutNode | undefined): string[] {
  if (!node) return [];
  return node.type === "pane" ? (node.pane_id ? [node.pane_id] : []) : [...panesOf(node.first), ...panesOf(node.second)];
}

export function isFar(id: string | null | undefined): boolean {
  return !!id && placeOfId(id) !== null;
}

export class Store {
  snapshot: SessionSnapshot | null = null;
  layouts: TabLayoutEvent[] = [];
  ui: { sidebar_collapsed?: boolean | null; collapsed_space_keys?: string[] } = {};
  view: { workspaceId: string; tabId: string } | null = null;
  alone = false;
  previousPane: string | null = null;
  private readonly focus = new Map<string, string>();
  private readonly activeTabs = new Map<string, string>();
  private readonly changedAt = new Map<string, { status: AgentStatus; seq: number }>();
  private seq = 0;
  private daemonFocus = "";

  constructor(public config: HandlerConfig) {}

  take(state: { snapshot: SessionSnapshot; tab_layouts: TabLayoutEvent[]; ui_state?: Store["ui"]; clients?: number }): void {
    const { snapshot } = state;
    this.snapshot = snapshot;
    this.layouts = state.tab_layouts;
    if (state.ui_state) this.ui = state.ui_state;
    this.alone = state.clients === 1;
    for (const pane of snapshot.panes) if (this.changedAt.get(pane.pane_id)?.status !== pane.agent_status) this.changedAt.set(pane.pane_id, { status: pane.agent_status, seq: ++this.seq });
    const elsewhere = isFar(snapshot.focused_workspace_id);
    const focus = elsewhere ? this.daemonFocus : `${snapshot.focused_workspace_id} ${snapshot.focused_tab_id} ${snapshot.focused_pane_id}`;
    const moved = focus !== this.daemonFocus;
    this.daemonFocus = focus;
    const shown = this.view && snapshot.tabs.some(({ tab_id: id }) => id === this.view!.tabId);
    if (!shown || (moved && this.alone)) {
      const near = this.view && !shown ? this.tabsOf(this.view.workspaceId)[0] : undefined;
      const tab = (moved && this.alone) || !near ? this.tab(snapshot.focused_tab_id) : near;
      this.view = tab ? { workspaceId: tab.workspace_id, tabId: tab.tab_id } : null;
      if (tab && snapshot.focused_pane_id && this.pane(snapshot.focused_pane_id)?.tab_id === tab.tab_id) this.focus.set(tab.tab_id, snapshot.focused_pane_id);
    }
    const alive = new Set(snapshot.tabs.map(({ tab_id: id }) => id));
    for (const tabId of this.focus.keys()) if (!alive.has(tabId)) this.focus.delete(tabId);
  }

  show(paneId: string): void {
    const pane = this.pane(paneId);
    if (!pane) return;
    const before = this.focusedPaneId();
    if (before && before !== paneId) this.previousPane = before;
    this.view = { workspaceId: pane.workspace_id, tabId: pane.tab_id };
    this.activeTabs.set(pane.workspace_id, pane.tab_id);
    this.focus.set(pane.tab_id, paneId);
  }

  workspace(id: string | null | undefined): WorkspaceInfo | undefined {
    return this.snapshot?.workspaces.find((each) => each.workspace_id === id);
  }

  workspaces(): WorkspaceInfo[] {
    const all = this.snapshot?.workspaces ?? [];
    const rank = ({ kind, machine }: WorkspaceInfo) => (machine ? 2 : (kind ?? "team") === "team" ? 0 : 1);
    return [0, 1, 2].flatMap((each) => all.filter((space) => rank(space) === each));
  }

  machineOf(id: string | null | undefined): WorkspaceMachine | null {
    const place = id ? placeOfId(id) : null;
    return place ? (this.snapshot?.workspaces.find(({ machine }) => machine?.id === place)?.machine ?? null) : null;
  }

  offline(id: string | null | undefined): boolean {
    return isFar(id) && !this.machineOf(id)?.online;
  }

  leads(id: string | null | undefined): boolean {
    return this.alone && !isFar(id);
  }

  tab(id: string | null | undefined): TabInfo | undefined {
    return this.snapshot?.tabs.find((each) => each.tab_id === id);
  }

  tabsOf(workspaceId: string | null | undefined): TabInfo[] {
    return (this.snapshot?.tabs ?? []).filter((each) => each.workspace_id === workspaceId);
  }

  pane(id: string | null | undefined): PaneInfo | undefined {
    return this.snapshot?.panes.find((each) => each.pane_id === id);
  }

  layout(tabId: string | null | undefined): TabLayoutEvent | undefined {
    return this.layouts.find((each) => each.tab_id === tabId);
  }

  get here(): { workspace: WorkspaceInfo | undefined; tab: TabInfo | undefined } {
    return { workspace: this.workspace(this.view?.workspaceId), tab: this.tab(this.view?.tabId) };
  }

  paneOfTab(tabId: string | null | undefined): string | null {
    const layout = this.layout(tabId);
    if (!layout) return null;
    const own = this.focus.get(layout.tab_id);
    const panes = panesOf(layout.root);
    return own && panes.includes(own) ? own : panes.includes(layout.focused_pane_id) ? layout.focused_pane_id : (panes[0] ?? null);
  }

  paneOfWorkspace(workspaceId: string): string | null {
    const own = this.activeTabs.get(workspaceId);
    return this.paneOfTab(own && this.tab(own) ? own : this.workspace(workspaceId)?.active_tab_id);
  }

  focusedPaneId(): string | null {
    return this.paneOfTab(this.view?.tabId);
  }

  cwdOf(paneId: string | null | undefined): string | null {
    const pane = this.pane(paneId);
    return pane?.foreground_cwd ?? pane?.cwd ?? null;
  }

  tabName(tab: TabInfo | undefined): string {
    if (!tab) return "";
    const place = String(this.tabsOf(tab.workspace_id).indexOf(tab) + 1);
    if (tab.label !== String(tab.number) && tab.label !== place) return tab.label;
    const pane = this.pane(this.layout(tab.tab_id)?.focused_pane_id);
    return (tab.auto_label ?? pane?.title ?? pane?.terminal_title_stripped ?? pane?.agent ?? "").trim() || tab.label;
  }

  statusOf(pane: PaneInfo | undefined): ShownStatus {
    return pane ? shownStatus(pane) : "unknown";
  }

  tabStatus(tab: TabInfo): ShownStatus {
    return groupStatus((this.snapshot?.panes ?? []).filter((pane) => pane.tab_id === tab.tab_id).map(shownStatus));
  }

  agents(urgentFirst: boolean): AgentEntry[] {
    const { snapshot } = this;
    if (!snapshot) return [];
    const tabs = new Map(snapshot.tabs.map((tab, index) => [tab.tab_id, { tab, index }]));
    const spaces = new Map(this.workspaces().map((workspace, index) => [workspace.workspace_id, { workspace, index }]));
    let list = snapshot.panes
      .filter((pane) => (pane.agent || pane.kind === "agent") && !pane.popup_id && spaces.has(pane.workspace_id) && !this.held(pane.pane_id))
      .map((pane): AgentEntry => ({ pane, workspace: spaces.get(pane.workspace_id)!.workspace, tab: tabs.get(pane.tab_id)?.tab }));
    const place = (entry: AgentEntry) => spaces.get(entry.workspace.workspace_id)!.index * 10_000 + (tabs.get(entry.pane.tab_id)?.index ?? 0);
    list.sort((a, b) => place(a) - place(b));
    const view = snapshot.agent_view;
    if (view) {
      const at = { workspace_id: this.view?.workspaceId ?? null, tab_id: this.view?.tabId ?? null };
      const entryOf = ({ pane, workspace, tab }: AgentEntry): AgentViewEntry => ({
        status: pane.agent_status,
        workspace_id: workspace.workspace_id,
        tab_id: pane.tab_id,
        pane_id: pane.pane_id,
        agent: pane.agent ?? null,
        state_change_seq: this.changedAt.get(pane.pane_id)?.seq ?? 0,
        tokens: pane.tokens ?? {},
        workspace_order: spaces.get(workspace.workspace_id)!.index,
        tab_order: tab?.number ?? 0,
        pane_order: 0,
        attention: URGENCY[shownStatus(pane)],
      });
      list = list.filter((entry) => inAgentView(entryOf(entry), view.filter, at));
      if (view.sort.length > 0) return list.sort((a, b) => compareInAgentView(entryOf(a), entryOf(b), view.sort));
    }
    if (!urgentFirst) return list;
    return list.sort((a, b) => URGENCY[shownStatus(b.pane)] - URGENCY[shownStatus(a.pane)] || (this.changedAt.get(b.pane.pane_id)?.seq ?? 0) - (this.changedAt.get(a.pane.pane_id)?.seq ?? 0));
  }

  held(paneId: string): boolean {
    return holdKeyOf(this.ui.collapsed_space_keys ?? [], paneId) !== null;
  }

  counts(): Record<ShownStatus, number> {
    const out: Record<ShownStatus, number> = { blocked: 0, done: 0, working: 0, limit: 0, idle: 0, unknown: 0 };
    for (const { pane } of this.agents(false)) out[shownStatus(pane)] += 1;
    return out;
  }

  title(): string {
    const { workspace, tab } = this.here;
    return this.config.ui.window_title.replaceAll("{hostname}", hostname().split(".")[0]!).replaceAll("{workspace}", workspace?.label ?? "").replaceAll("{tab}", this.tabName(tab));
  }
}
