import { tr } from "@handler/shared/i18n";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { sessionDataDir, type LayoutNode } from "@handler/shared";
import type { Daemon, OpenPaneRequest } from "../daemon.js";
import { ApiFailure, isSidePane, leafPaneIds, type PaneState, type TabState, type WorkspaceState } from "../state.js";
import { optStr } from "./params.js";

const KEPT = 30;

type ClosedPane = Pick<PaneState, "id" | "cwd" | "label" | "agentName" | "agentSession" | "agentResume"> & Partial<Pick<PaneState, "agentChat" | "sideOf" | "plugin">> & { kind: PaneState["kind"] };

export interface ClosedTab {
  id: string;
  at: number;
  workspaceId: string;
  team: string;
  tabId: string;
  label: string | null;
  name: string;
  index: number;
  root: LayoutNode;
  panes: ClosedPane[];
}

export function shownLayout(node: LayoutNode, kept: Set<string>): LayoutNode | null {
  if (node.type === "pane") return kept.has(node.pane_id ?? "") ? node : null;
  const first = shownLayout(node.first, kept);
  const second = shownLayout(node.second, kept);
  return first && second ? { ...node, first, second } : (first ?? second);
}

export class ClosedTabs {
  private entries: ClosedTab[] | null = null;

  constructor(private readonly daemon: Daemon) {}

  private get path(): string {
    return join(sessionDataDir(), "closed-tabs.json");
  }

  list(): ClosedTab[] {
    if (this.entries) return this.entries;
    try {
      this.entries = JSON.parse(readFileSync(this.path, "utf8")) as ClosedTab[];
    } catch {
      this.entries = [];
    }
    return this.entries;
  }

  private save(entries: ClosedTab[]): void {
    this.entries = entries.slice(0, KEPT);
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileSync(this.path, `${JSON.stringify(this.entries)}\n`, { mode: 0o600 });
    } catch (err) {
      console.error(`closed tabs: ${(err as Error).message}`);
    }
  }

  rememberTab(tab: TabState, only: string | null = null): void {
    const workspace = this.daemon.state.workspace(tab.workspaceId);
    if (workspace.kind !== "team") return;
    const panes = leafPaneIds(tab.root)
      .filter((id) => only === null || id === only)
      .map((id) => this.daemon.state.pane(id))
      .flatMap((pane): ClosedPane[] => {
        if (isSidePane(pane) || pane.popupId) return [];
        const { id, kind, label, sideOf, agentName, agentSession, agentResume, agentChat } = pane;
        return [{ id, kind, cwd: this.daemon.foregroundCwds.get(id) ?? pane.cwd, label, agentName, agentSession, agentResume, agentChat, sideOf, ...(kind === "plugin" ? { plugin: pane.plugin } : {}) }];
      });
    const root = shownLayout(tab.root, new Set(panes.map((pane) => pane.id)));
    if (!root) return;
    const info = this.daemon.tabInfo(tab);
    const title = panes.map((pane) => this.daemon.paneInfo(this.daemon.state.pane(pane.id))).map((pane) => pane.plugin?.title ?? pane.label ?? pane.title ?? pane.terminal_title_stripped).find((text) => !!text);
    const entry: ClosedTab = {
      id: randomUUID(),
      at: Date.now(),
      workspaceId: workspace.id,
      team: this.daemon.workspaceInfo(workspace).label,
      tabId: tab.id,
      label: tab.customName,
      name: tab.customName ?? title ?? info.auto_label ?? panes[0]!.cwd.replace(homedir(), "~"),
      index: workspace.tabs.indexOf(tab),
      root,
      panes,
    };
    this.save([entry, ...this.list()]);
  }

  private open(closed: ClosedPane, request: OpenPaneRequest): PaneState {
    const cwd = existsSync(closed.cwd) ? closed.cwd : homedir();
    const common = { ...request, cwd, label: closed.label };
    if (closed.kind === "plugin") return this.daemon.openPane({ ...common, kind: "plugin", plugin: closed.plugin! }).pane;
    if (closed.kind !== "agent" || !this.daemon.agentPanes) {
      const { pane } = this.daemon.openPane(common);
      if (closed.sideOf) pane.sideOf = closed.sideOf;
      return pane;
    }
    const pane = this.daemon.agentPanes.reopen(common, closed);
    if (closed.agentName) void this.daemon.dispatch("agent.rename", { target: pane.id, name: closed.agentName }, { clientId: null }).catch(() => undefined);
    return pane;
  }

  private alreadyOpen(entry: ClosedTab): PaneState | null {
    const sessions = new Set(entry.panes.flatMap((pane) => pane.agentSession?.value ?? []));
    return [...this.daemon.state.panes.values()].find((pane) => pane.agentSession && sessions.has(pane.agentSession.value)) ?? null;
  }

  private place(entry: ClosedTab, node: LayoutNode, paneId: string): void {
    if (node.type === "pane") return;
    const first = entry.panes.find((pane) => pane.id === leafPaneIds(node.second)[0])!;
    const second = this.open(first, { placement: "split", targetPaneId: paneId, direction: node.direction, ratio: node.ratio, focus: false, cwd: first.cwd });
    this.place(entry, node.first, paneId);
    this.place(entry, node.second, second.id);
  }

  private openTab(entry: ClosedTab, workspace: WorkspaceState | undefined): PaneState {
    const first = entry.panes.find((pane) => pane.id === leafPaneIds(entry.root)[0])!;
    if (!workspace) return this.open(first, { placement: "workspace", workspaceLabel: entry.team, focus: true, cwd: first.cwd });
    const pane = this.open(first, { placement: "tab", workspaceId: workspace.id, tabLabel: entry.label, focus: true, cwd: first.cwd });
    const from = workspace.tabs.findIndex((tab) => tab.id === pane.tabId);
    const [tab] = workspace.tabs.splice(from, 1);
    workspace.tabs.splice(Math.min(entry.index, workspace.tabs.length), 0, tab!);
    return pane;
  }

  reopen(id: string | null): PaneState {
    const entry = id === null ? this.list()[0] : this.list().find((item) => item.id === id);
    if (!entry) throw new ApiFailure("closed_tab_not_found", tr("closed.theres_no_tab_to_reopen"));
    const open = this.alreadyOpen(entry);
    let pane = open;
    if (!pane) {
      const workspaces = this.daemon.state.workspaces;
      const same = workspaces.find((item) => item.id === entry.workspaceId) ?? workspaces.find((item) => this.daemon.workspaceInfo(item).label === entry.team);
      const tab = same?.tabs.find((item) => item.id === entry.tabId);
      if (tab) pane = this.open(entry.panes[0]!, { placement: "split", targetPaneId: tab.focusedPaneId, direction: "right", focus: true, cwd: entry.panes[0]!.cwd });
      else {
        pane = this.openTab(entry, same);
        this.place(entry, entry.root, pane.id);
        if (!same && entry.label) this.daemon.state.renameTab(pane.tabId, entry.label);
      }
    }
    this.save(this.list().filter((item) => item !== entry));
    this.daemon.state.focusPane(pane.id);
    this.daemon.publish("tab_focused", { tab_id: pane.tabId, workspace_id: pane.workspaceId });
    this.daemon.scheduleSave();
    return pane;
  }
}

export function registerClosedTabMethods(daemon: Daemon): void {
  daemon.state.reserveWorkspaceIds(daemon.closedTabs.list().map((entry) => entry.workspaceId));
  daemon.registerMethods({
    "tab.closed": () => ({
      type: "closed_tabs",
      tabs: daemon.closedTabs.list().map(({ id, at, team, name, panes }) => ({ closed_id: id, at, team, name, panes: panes.length, claude: panes.some((pane) => pane.kind === "agent") })),
    }),
    "tab.reopen": (params) => {
      const pane = daemon.closedTabs.reopen(optStr(params, "closed_id"));
      return { type: "tab_reopened", tab: daemon.tabInfo(daemon.state.tab(pane.tabId)), pane: daemon.paneInfo(pane) };
    },
  });
}
