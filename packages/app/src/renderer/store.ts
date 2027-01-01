import { isTeam } from "./workspace-kinds.js";
import { compareInAgentView, inAgentView, type AgentViewEntry } from "@handler/shared/agent-view";
import type { AgentStatus, HandlerConfig, LayoutNode, PaneInfo, SessionSnapshot, TabInfo, TabLayoutEvent, WorkspaceInfo } from "@handler/shared";
import { holdKeyOf } from "@handler/shared/status";
import { TEAM_COLORS } from "@handler/shared/team";
import { workTab } from "@handler/shared/work-tab";
import type { ConfigPayload, GitInfo } from "./bridge.js";
import { resolveKeymap, type ResolvedKeymap } from "./keys.js";
import { lacksTool, pluginKeys, resolveActionId, type PluginKey } from "./plugin-host.js";
import { applyPalette, resolvePalette, userThemeTokens } from "./theme.js";
import type { Palette } from "./palettes.js";

export interface FocusRequest {
  method: "pane.focus" | "tab.focus" | "workspace.focus";
  params: Record<string, unknown>;
}

export type Mode = "terminal" | "prefix" | "navigate" | "resize" | "copy";
export type PluginScreenName = `plugin:${string}`;
export type ScreenName = "dashboard" | "settings" | PluginScreenName;

export interface UiState {
  sidebar_width?: number;
  sidebar_section_split?: number;
  sidebar_collapsed?: boolean;
  collapsed_space_keys?: string[];
}

export interface AgentEntry {
  pane: PaneInfo;
  workspace: WorkspaceInfo;
  tab: TabInfo | undefined;
  stateChangeSeq: number;
}

class Store {
  snapshot: SessionSnapshot | null = null;
  layouts: TabLayoutEvent[] = [];
  ui: UiState = {};
  uiEdits = 0;
  configPayload: ConfigPayload | null = null;
  keymap: ResolvedKeymap | null = null;
  palette: Palette | null = null;
  themeName = "catppuccin";
  mode: Mode = "terminal";
  navigateWorkspaceIndex = 0;
  git = new Map<string, GitInfo>();
  previousPane: string | null = null;
  lastFocusedPane: string | null = null;
  statusSeq = new Map<string, { status: AgentStatus; seq: number }>();
  view: { workspaceId: string; tabId: string } | null = null;
  followDaemon = true;
  screen: ScreenName | null = null;
  private seq = 0;
  private listeners = new Set<() => void>();

  get config(): HandlerConfig {
    return this.configPayload!.config;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(): void {
    for (const listener of this.listeners) listener();
  }

  setConfig(payload: ConfigPayload): void {
    this.configPayload = payload;
    this.refreshKeymap();
    const { palette, name } = resolvePalette(payload.config);
    this.palette = palette;
    this.themeName = name;
    applyPalette(palette, { useTheme: themeChosen(payload.config), systemAccent: payload.systemAccent, userTokens: userThemeTokens(payload.config) });
  }

  keymapFor(keys: HandlerConfig["keys"], userFields: string[], defaultKeys: Record<string, unknown>, suggested: PluginKey[]): ResolvedKeymap {
    const command = keys.command.filter((entry) => entry.type !== "plugin_action" || !lacksTool(entry.command));
    const chosen = new Set(command.map((entry) => resolveActionId(entry.command)));
    return resolveKeymap({ ...this.config, keys: { ...keys, command } }, userFields, defaultKeys, suggested.filter(({ action }) => !chosen.has(action)));
  }

  refreshKeymap(): void {
    const { config, userFields, defaultKeys } = this.configPayload!;
    this.keymap = this.keymapFor(config.keys, userFields, defaultKeys, pluginKeys());
  }

  setState(snapshot: SessionSnapshot, layouts: TabLayoutEvent[], ui?: UiState): void {
    const focused = snapshot.focused_pane_id;
    if (focused && focused !== this.lastFocusedPane) {
      if (this.lastFocusedPane) this.previousPane = this.lastFocusedPane;
      this.lastFocusedPane = focused;
    }
    for (const pane of snapshot.panes) {
      const prev = this.statusSeq.get(pane.pane_id);
      if (!prev || prev.status !== pane.agent_status) this.statusSeq.set(pane.pane_id, { status: pane.agent_status, seq: ++this.seq });
    }
    this.snapshot = snapshot;
    this.layouts = layouts;
    if (ui) this.ui = { ...this.ui, ...ui };
    const viewWs = this.view ? snapshot.workspaces.find((w) => w.workspace_id === this.view!.workspaceId) : undefined;
    const viewTabOk = this.view ? snapshot.tabs.some((t) => t.tab_id === this.view!.tabId) : false;
    if (this.followDaemon || !viewWs || !viewTabOk) {
      const ws = (this.followDaemon ? undefined : viewWs) ?? snapshot.workspaces.find((w) => w.workspace_id === snapshot.focused_workspace_id);
      this.view = ws ? { workspaceId: ws.workspace_id, tabId: ws.active_tab_id } : null;
    }
  }

  focusAhead({ method, params }: FocusRequest): boolean {
    const snapshot = this.snapshot;
    if (!snapshot) return false;
    const pane = method === "pane.focus" ? this.pane(params.pane_id as string) : undefined;
    const tab = method === "workspace.focus" ? this.tab(this.workspace(params.workspace_id as string)?.active_tab_id) : this.tab(pane?.tab_id ?? (params.tab_id as string));
    const layout = this.layout(tab?.tab_id);
    if (!tab || !layout || (method === "pane.focus" && !this.panesInLayout(layout.root).includes(pane?.pane_id ?? ""))) return false;
    const paneId = pane?.pane_id ?? layout.focused_pane_id;
    this.setState(
      {
        ...snapshot,
        focused_workspace_id: tab.workspace_id,
        focused_tab_id: tab.tab_id,
        focused_pane_id: paneId,
        workspaces: snapshot.workspaces.map((item) => ({ ...item, focused: item.workspace_id === tab.workspace_id, ...(item.workspace_id === tab.workspace_id ? { active_tab_id: tab.tab_id } : {}) })),
        tabs: snapshot.tabs.map((item) => ({ ...item, focused: item.tab_id === tab.tab_id })),
        panes: snapshot.panes.map((item) => ({ ...item, focused: item.pane_id === paneId })),
      },
      this.layouts.map((item) => (item === layout ? { ...item, focused_pane_id: paneId } : item)),
    );
    return true;
  }

  teamWorkspaces(): WorkspaceInfo[] {
    return (this.snapshot?.workspaces ?? []).filter(isTeam);
  }

  isViewWorkspace(id: string): boolean {
    return this.view?.workspaceId === id;
  }

  workspace(id: string | null | undefined): WorkspaceInfo | undefined {
    return this.snapshot?.workspaces.find((w) => w.workspace_id === id);
  }

  focusedWorkspace(): WorkspaceInfo | undefined {
    return this.workspace(this.view?.workspaceId ?? this.snapshot?.focused_workspace_id);
  }

  tabNamed(tab: TabInfo): boolean {
    return tab.label !== String(tab.number) && tab.label !== String(this.tabsOf(tab.workspace_id).findIndex((other) => other.tab_id === tab.tab_id) + 1);
  }

  tabName(tab: TabInfo | undefined): string {
    if (!tab) return "";
    if (this.tabNamed(tab)) return tab.label;
    if (tab.auto_label) return tab.auto_label;
    const pane = this.pane(this.layout(tab.tab_id)?.focused_pane_id ?? "");
    const name = (pane?.title ?? pane?.terminal_title_stripped ?? pane?.agent ?? "").trim();
    return name.length > 40 ? `${name.slice(0, 39)}…` : name || tab.label;
  }

  tabsOf(workspaceId: string | null | undefined): TabInfo[] {
    return (this.snapshot?.tabs ?? []).filter((t) => t.workspace_id === workspaceId);
  }

  tab(id: string | null | undefined): TabInfo | undefined {
    return this.snapshot?.tabs.find((t) => t.tab_id === id);
  }

  focusedTab(): TabInfo | undefined {
    if (this.view && this.tab(this.view.tabId)) return this.tab(this.view.tabId);
    const ws = this.focusedWorkspace();
    return this.tab(ws?.active_tab_id ?? this.snapshot?.focused_tab_id);
  }

  pane(id: string | null | undefined): PaneInfo | undefined {
    return this.snapshot?.panes.find((p) => p.pane_id === id);
  }

  layout(tabId: string | null | undefined): TabLayoutEvent | undefined {
    return this.layouts.find((l) => l.tab_id === tabId);
  }

  focusedPaneId(): string | null {
    const tab = this.focusedTab();
    return this.layout(tab?.tab_id)?.focused_pane_id ?? null;
  }

  focusedPane(): PaneInfo | undefined {
    return this.pane(this.focusedPaneId());
  }

  panesInLayout(node: LayoutNode | undefined, out: string[] = []): string[] {
    if (!node) return out;
    if (node.type === "pane") {
      if (node.pane_id) out.push(node.pane_id);
    } else {
      this.panesInLayout(node.first, out);
      this.panesInLayout(node.second, out);
    }
    return out;
  }

  paneCwd(paneId: string | null | undefined): string | null {
    const pane = this.pane(paneId);
    if (!pane && paneId) return this.snapshot?.tabs.find((tab) => tab.side?.console_pane_id === paneId)?.side?.console_cwd ?? null;
    return pane?.foreground_cwd ?? pane?.cwd ?? null;
  }

  workspaceCwd(workspaceId: string): string | null {
    const ws = this.workspace(workspaceId);
    if (!ws) return null;
    const layout = this.layout(ws.active_tab_id);
    const shown = [layout?.focused_pane_id, ...this.panesInLayout(layout?.root)];
    const worked = workTab(this.snapshot, workspaceId, null);
    const others = this.snapshot!.panes.filter((pane) => pane.tab_id === worked && !pane.popup_id).map((pane) => pane.pane_id);
    const own = [...shown, ...others].find((id) => id && !this.pane(id)?.plugin && this.paneCwd(id));
    return this.paneCwd(own) ?? this.paneCwd(layout?.focused_pane_id) ?? this.paneCwd(shown[1]);
  }

  agents(): AgentEntry[] {
    const snap = this.snapshot;
    if (!snap) return [];
    const order = new Map(snap.workspaces.map((w, i) => [w.workspace_id, i]));
    const out: AgentEntry[] = [];
    for (const pane of snap.panes) {
      if (!pane.agent && pane.kind !== "agent") continue;
      const workspace = this.workspace(pane.workspace_id);
      if (!workspace) continue;
      out.push({ pane, workspace, tab: this.tab(pane.tab_id), stateChangeSeq: this.statusSeq.get(pane.pane_id)?.seq ?? 0 });
    }
    out.sort((a, b) => {
      const wa = order.get(a.workspace.workspace_id)! - order.get(b.workspace.workspace_id)!;
      if (wa !== 0) return wa;
      const tabs = snap.tabs;
      const ta = tabs.findIndex((t) => t.tab_id === a.tab?.tab_id) - tabs.findIndex((t) => t.tab_id === b.tab?.tab_id);
      if (ta !== 0) return ta;
      return a.pane.pane_id.localeCompare(b.pane.pane_id, undefined, { numeric: true });
    });
    return out;
  }

  holdKey(paneId: string): string | null {
    return holdKeyOf(this.ui.collapsed_space_keys ?? [], paneId);
  }

  private inView(agent: AgentEntry): AgentViewEntry {
    const { pane, workspace, tab } = agent;
    return {
      status: pane.agent_status,
      workspace_id: workspace.workspace_id,
      tab_id: pane.tab_id,
      pane_id: pane.pane_id,
      agent: pane.agent ?? null,
      state_change_seq: agent.stateChangeSeq,
      tokens: pane.tokens ?? {},
      workspace_order: this.snapshot!.workspaces.indexOf(workspace),
      tab_order: tab?.number ?? 0,
      pane_order: Number.parseInt(pane.pane_id.split(":p")[1] ?? "0", 36),
      attention: statusPriority(pane.agent_status),
    };
  }

  orderedAgents(): AgentEntry[] {
    let list = this.agents().filter((agent) => this.holdKey(agent.pane.pane_id) === null);
    const view = this.snapshot?.agent_view;
    if (view) {
      const place = { workspace_id: this.view?.workspaceId ?? null, tab_id: this.view?.tabId ?? null };
      list = list.filter((agent) => inAgentView(this.inView(agent), view.filter, place));
      if (view.sort.length > 0) return list.sort((a, b) => compareInAgentView(this.inView(a), this.inView(b), view.sort));
    }
    if (this.config.ui.agent_panel_sort === "priority") {
      list.sort((a, b) => statusPriority(b.pane.agent_status) - statusPriority(a.pane.agent_status) || b.stateChangeSeq - a.stateChangeSeq);
    }
    return list;
  }
}

export function statusPriority(status: AgentStatus): number {
  switch (status) {
    case "blocked":
      return 4;
    case "done":
      return 3;
    case "working":
      return 2;
    case "idle":
      return 1;
    default:
      return 0;
  }
}

export const store = new Store();

export function teamColor(ws: WorkspaceInfo | undefined): string | null {
  return ws?.settings?.color ? (TEAM_COLORS[ws.settings.color as keyof typeof TEAM_COLORS] ?? null) : null;
}

function themeChosen(config: ConfigPayload["config"]): boolean {
  const theme = config.theme;
  if (theme.name !== null || theme.custom !== null || config.ui.accent !== "cyan") return true;
  return theme.auto_switch && theme.dark_name !== null;
}
