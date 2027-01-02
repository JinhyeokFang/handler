import { tr } from "@handler/shared/i18n";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type TeamSettings,
  decodePublicNumber,
  paneId as makePaneId,
  tabId as makeTabId,
  workspaceId as makeWorkspaceId,
  type LayoutNode,
  type PaneKind,
  type PluginPaneInfo,
  type SplitDirection,
  type AgentUiImage,
  type AgentUiLimit, type WorkspaceKind } from "@handler/shared";
import type { Agent } from "./agent/agents.js";

export interface AgentSessionRef {
  source: string;
  agent: string;
  kind: "id" | "path";
  value: string;
}

export interface AgentResumeRef {
  source: string;
  agent: string;
  argv: string[];
}

export interface BackgroundTask {
  id: string;
  name: string;
  kind: string | null;
  type: string | null;
  waits: boolean;
  tool_use_id?: string | null;
  command?: string | null;
  started_at?: string | null;
}

export interface AgentRunState {
  stopped: boolean;
  turn: boolean;
  tasks: string[];
  background?: BackgroundTask[];
  queued: { uuid: string; text: string; images: AgentUiImage[]; typed?: boolean; sent_at?: string }[];
}

export interface AgentChatState {
  agent: Agent;
  session: string | null;
  model: string | null;
  effort: string | null;
  mode: string | null;
  folders?: string[];
  profile?: string | null;
}

export interface PaneState {
  id: string;
  workspaceId: string;
  tabId: string;
  kind: PaneKind;
  terminalId: string;
  cwd: string;
  label: string | null;
  agentName: string | null;
  managedAgentKind: string | null;
  agentSession: AgentSessionRef | null;
  agentResume: AgentResumeRef | null;
  agentRun: AgentRunState | null;
  agentLimit: AgentUiLimit | null;
  agentChat: AgentChatState | null;
  agentUnseen?: boolean;
  launchArgv: string[] | null;
  restoreError: string | null;
  plugin: PluginPaneInfo | null;
  openedByHerdrPlugin?: boolean;
  popupId: string | null;
  parentPaneId?: string | null;
  sideOf?: string;
  childTask?: { since: number; seenWorking: boolean } | null;
}

export interface SideState {
  view: string;
  ratio: number;
  folder: string | null;
  consolePaneId: string | null;
}

export interface TabState {
  id: string;
  workspaceId: string;
  number: number;
  customName: string | null;
  root: LayoutNode;
  focusedPaneId: string;
  rootPaneId: string;
  zoomed: boolean;
  side?: SideState;
}

export type { WorkspaceKind };

export interface WorkspaceState {
  id: string;
  kind: WorkspaceKind;
  customName: string | null;
  identityCwd: string;
  tabs: TabState[];
  activeTabId: string;
  nextPaneNumber: number;
  nextTabNumber: number;
  settings: TeamSettings;
}

export interface SidebarState {
  sidebarCollapsed: boolean | null;
  sidebarWidth: number | null;
  sidebarSectionSplit: number | null;
  collapsedSpaceKeys: string[];
}

export interface NewPaneRequest {
  cwd: string;
  kind?: PaneKind;
  label?: string | null;
  launchArgv?: string[] | null;
  plugin?: PluginPaneInfo | null;
  popupId?: string | null;
}

export const unavailableDirectoryError = (): string => tr("window.saved_folder_not_found");

export const SIDE_PLUGIN_ID = "handler.side";
export const SIDE_ENTRYPOINT_ID = "side";
export const SIDE_VIEW_ENTRYPOINT_ID = "view";

export function isSidePane(pane: PaneState): boolean {
  return pane.plugin?.plugin_id === SIDE_PLUGIN_ID && pane.plugin.entrypoint_id === SIDE_ENTRYPOINT_ID;
}

export function sideConsoleKey(tabId: string): string {
  return `side:${tabId}`;
}

export function isPopupPane(pane: PaneState): boolean {
  return pane.popupId !== null && pane.popupId !== sideConsoleKey(pane.tabId);
}

let terminalCounter = 0;

export function newTerminalId(): string {
  terminalCounter += 1;
  return `term_${process.pid.toString(16)}${Date.now().toString(16)}${terminalCounter.toString(16)}`;
}

export function leafPaneIds(node: LayoutNode): string[] {
  if (node.type === "pane") return node.pane_id ? [node.pane_id] : [];
  return [...leafPaneIds(node.first), ...leafPaneIds(node.second)];
}

function replaceLeaf(node: LayoutNode, paneId: string, replacement: LayoutNode): LayoutNode {
  if (node.type === "pane") return node.pane_id === paneId ? replacement : node;
  return { ...node, first: replaceLeaf(node.first, paneId, replacement), second: replaceLeaf(node.second, paneId, replacement) };
}

function removeLeaf(node: LayoutNode, paneId: string): LayoutNode | null {
  if (node.type === "pane") return node.pane_id === paneId ? null : node;
  const first = removeLeaf(node.first, paneId);
  const second = removeLeaf(node.second, paneId);
  if (first === null) return second;
  if (second === null) return first;
  return { ...node, first, second };
}

function setRatioAt(node: LayoutNode, path: string, ratio: number): LayoutNode {
  if (node.type === "pane") return node;
  if (path === "") return { ...node, ratio };
  const [head, rest] = [path[0], path.slice(1)];
  return head === "0"
    ? { ...node, first: setRatioAt(node.first, rest, ratio) }
    : { ...node, second: setRatioAt(node.second, rest, ratio) };
}

export function gitRepoRoot(cwd: string): string | null {
  let current = cwd;
  for (;;) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function fallbackLabelFromCwd(cwd: string): string {
  if (cwd === homedir()) return "~";
  const name = basename(cwd);
  return name.length > 0 ? name : cwd;
}

export function automaticWorkspaceLabel(cwd: string): string {
  const repo = gitRepoRoot(cwd);
  if (repo) {
    const name = basename(repo);
    if (name.length > 0) return name;
  }
  return fallbackLabelFromCwd(cwd);
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export class ApiFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class SessionState {
  workspaces: WorkspaceState[] = [];
  panes = new Map<string, PaneState>();
  focusedWorkspaceId: string | null = null;
  selectedWorkspaceId: string | null = null;
  nextWorkspaceCounter = 1;
  sidebar: SidebarState = { sidebarCollapsed: null, sidebarWidth: null, sidebarSectionSplit: null, collapsedSpaceKeys: [] };

  uiState(): { sidebar_width: number | null; sidebar_section_split: number | null; sidebar_collapsed: boolean | null; collapsed_space_keys: string[] } {
    return {
      sidebar_width: this.sidebar.sidebarWidth,
      sidebar_section_split: this.sidebar.sidebarSectionSplit,
      sidebar_collapsed: this.sidebar.sidebarCollapsed,
      collapsed_space_keys: [...this.sidebar.collapsedSpaceKeys],
    };
  }

  setUiState(params: Record<string, unknown>): void {
    if ("sidebar_width" in params) this.sidebar.sidebarWidth = typeof params.sidebar_width === "number" ? params.sidebar_width : null;
    if ("sidebar_section_split" in params) this.sidebar.sidebarSectionSplit = typeof params.sidebar_section_split === "number" ? params.sidebar_section_split : null;
    if ("sidebar_collapsed" in params) this.sidebar.sidebarCollapsed = typeof params.sidebar_collapsed === "boolean" ? params.sidebar_collapsed : null;
    if (Array.isArray(params.collapsed_space_keys)) this.sidebar.collapsedSpaceKeys = params.collapsed_space_keys.filter((k): k is string => typeof k === "string");
  }

  workspace(id: string): WorkspaceState {
    const found = this.workspaces.find((w) => w.id === id);
    if (!found) throw new ApiFailure("workspace_not_found", `workspace ${id} not found`);
    return found;
  }

  tab(id: string): TabState {
    for (const workspace of this.workspaces) {
      const found = workspace.tabs.find((t) => t.id === id);
      if (found) return found;
    }
    throw new ApiFailure("tab_not_found", `tab ${id} not found`);
  }

  pane(id: string): PaneState {
    const found = this.panes.get(id);
    if (!found) throw new ApiFailure("pane_not_found", `pane ${id} not found`);
    return found;
  }

  focusedWorkspace(): WorkspaceState | null {
    return this.workspaces.find((w) => w.id === this.focusedWorkspaceId) ?? null;
  }

  activeTab(workspace: WorkspaceState): TabState {
    return workspace.tabs.find((t) => t.id === workspace.activeTabId) ?? workspace.tabs[0]!;
  }

  focusedPaneId(): string | null {
    const workspace = this.focusedWorkspace();
    return workspace ? this.activeTab(workspace).focusedPaneId : null;
  }

  workspaceLabel(workspace: WorkspaceState): string {
    if (workspace.customName) return workspace.customName;
    const firstTab = workspace.tabs[0];
    const root = firstTab ? this.panes.get(firstTab.rootPaneId) : undefined;
    return automaticWorkspaceLabel(root?.cwd ?? workspace.identityCwd);
  }

  tabLabel(tab: TabState): string {
    if (tab.customName) return tab.customName;
    return String(this.workspace(tab.workspaceId).tabs.indexOf(tab) + 1);
  }

  renameWorkspace(workspaceId: string, name: string | null): WorkspaceState {
    const workspace = this.workspace(workspaceId);
    workspace.customName = name && name.length > 0 ? name : null;
    return workspace;
  }

  setWorkspaceKind(workspaceId: string, kind: WorkspaceKind): WorkspaceState {
    const workspace = this.workspace(workspaceId);
    workspace.kind = kind;
    return workspace;
  }

  teams(): WorkspaceState[] {
    return this.workspaces.filter((w) => w.kind === "team");
  }

  renameTab(tabId: string, name: string | null): TabState {
    const tab = this.tab(tabId);
    tab.customName = name && name.length > 0 ? name : null;
    return tab;
  }

  reserveWorkspaceIds(ids = this.workspaces.map((workspace) => workspace.id)): void {
    for (const id of ids) {
      const number = decodePublicNumber(id.slice(1));
      if (number !== undefined && number >= this.nextWorkspaceCounter) this.nextWorkspaceCounter = number + 1;
    }
  }

  createWorkspace(label: string | null, pane: NewPaneRequest, focus: boolean, kind: WorkspaceKind = "team"): { workspace: WorkspaceState; tab: TabState; pane: PaneState } {
    const id = makeWorkspaceId(this.nextWorkspaceCounter++);
    const workspace: WorkspaceState = {
      id,
      kind,
      customName: label && label.length > 0 ? label : null,
      identityCwd: pane.cwd,
      tabs: [],
      activeTabId: "",
      nextPaneNumber: 1,
      nextTabNumber: 1,
      settings: {},
    };
    this.workspaces.push(workspace);
    const created = this.createTab(workspace.id, null, pane, true);
    if (focus || this.focusedWorkspaceId === null) this.focusedWorkspaceId = id;
    return { workspace, ...created };
  }

  createTab(workspaceId: string, label: string | null, paneRequest: NewPaneRequest, focus: boolean): { tab: TabState; pane: PaneState } {
    const workspace = this.workspace(workspaceId);
    const number = workspace.nextTabNumber++;
    const id = makeTabId(workspace.id, number);
    const pane = this.newPane(workspace, id, paneRequest);
    const tab: TabState = {
      id,
      workspaceId: workspace.id,
      number,
      customName: label && label.length > 0 ? label : null,
      root: { type: "pane", pane_id: pane.id },
      focusedPaneId: pane.id,
      rootPaneId: pane.id,
      zoomed: false,
    };
    workspace.tabs.push(tab);
    if (focus || workspace.activeTabId === "") workspace.activeTabId = id;
    return { tab, pane };
  }

  splitPane(targetPaneId: string, direction: SplitDirection, ratio: number, paneRequest: NewPaneRequest, focus: boolean): PaneState {
    const target = this.shownPane(targetPaneId);
    const workspace = this.workspace(target.workspaceId);
    const tab = this.tab(target.tabId);
    const pane = this.newPane(workspace, tab.id, paneRequest);
    tab.root = replaceLeaf(tab.root, target.id, {
      type: "split",
      direction,
      ratio,
      first: { type: "pane", pane_id: target.id },
      second: { type: "pane", pane_id: pane.id },
    });
    tab.zoomed = false;
    if (focus) tab.focusedPaneId = pane.id;
    return pane;
  }

  addSidePane(tabId: string, paneRequest: NewPaneRequest): PaneState {
    const tab = this.tab(tabId);
    const pane = this.newPane(this.workspace(tab.workspaceId), tab.id, paneRequest);
    tab.root = { type: "split", direction: "right", ratio: this.side(tab).ratio, first: tab.root, second: { type: "pane", pane_id: pane.id } };
    tab.zoomed = false;
    return pane;
  }

  side(tab: TabState): SideState {
    tab.side ??= { view: "files", ratio: 0.5, folder: null, consolePaneId: null };
    return tab.side;
  }

  sidePane(tab: TabState): PaneState | null {
    for (const id of leafPaneIds(tab.root)) {
      const pane = this.panes.get(id);
      if (pane && isSidePane(pane)) return pane;
    }
    return null;
  }

  private rememberSideRatio(tab: TabState, pane: PaneState): void {
    const { root } = tab;
    if (!isSidePane(pane) || root.type !== "split" || root.direction !== "right") return;
    if (root.second.type === "pane" && root.second.pane_id === pane.id) this.side(tab).ratio = root.ratio;
  }

  createDetachedPane(tabId: string, request: NewPaneRequest): PaneState {
    const tab = this.tab(tabId);
    return this.newPane(this.workspace(tab.workspaceId), tab.id, request);
  }

  setSplitRatio(tabId: string, path: string, ratio: number): TabState {
    const tab = this.tab(tabId);
    tab.root = setRatioAt(tab.root, path, Math.min(0.95, Math.max(0.05, ratio)));
    return tab;
  }

  removePane(paneId: string): { closedTabId: string | null; closedWorkspaceId: string | null } {
    const pane = this.pane(paneId);
    this.panes.delete(paneId);
    const workspace = this.workspace(pane.workspaceId);
    const tab = this.tab(pane.tabId);
    if (tab.side?.consolePaneId === paneId) tab.side.consolePaneId = null;
    this.rememberSideRatio(tab, pane);
    const root = removeLeaf(tab.root, paneId);
    if (root !== null) {
      tab.root = root;
      tab.zoomed = false;
      const remaining = leafPaneIds(root);
      if (tab.focusedPaneId === paneId) tab.focusedPaneId = remaining[0]!;
      if (tab.rootPaneId === paneId) tab.rootPaneId = remaining[0]!;
      return { closedTabId: null, closedWorkspaceId: null };
    }
    return this.removeTab(workspace, tab);
  }

  detachPane(paneId: string): void {
    const pane = this.pane(paneId);
    this.removePane(paneId);
    this.panes.set(paneId, pane);
  }

  tabForPane(pane: PaneState): TabState {
    const workspace = this.workspace(pane.workspaceId);
    const number = workspace.nextTabNumber++;
    const id = makeTabId(workspace.id, number);
    pane.tabId = id;
    pane.popupId = null;
    const tab: TabState = { id, workspaceId: workspace.id, number, customName: null, root: { type: "pane", pane_id: pane.id }, focusedPaneId: pane.id, rootPaneId: pane.id, zoomed: false };
    workspace.tabs.push(tab);
    return tab;
  }

  placeTabAfter(tab: TabState, after: TabState): void {
    const { tabs } = this.workspace(tab.workspaceId);
    tabs.splice(tabs.indexOf(tab), 1);
    tabs.splice(tabs.indexOf(after) + 1, 0, tab);
  }

  closeTab(tabId: string): string[] {
    const tab = this.tab(tabId);
    const paneIds = leafPaneIds(tab.root);
    for (const id of paneIds) this.panes.delete(id);
    this.removeTab(this.workspace(tab.workspaceId), tab);
    return paneIds;
  }

  closeWorkspace(workspaceId: string): string[] {
    const workspace = this.workspace(workspaceId);
    const paneIds = workspace.tabs.flatMap((t) => leafPaneIds(t.root));
    for (const id of paneIds) this.panes.delete(id);
    this.dropWorkspace(workspace);
    return paneIds;
  }

  private shownPane(paneId: string): PaneState {
    const pane = this.pane(paneId);
    if (pane.popupId !== sideConsoleKey(pane.tabId)) return pane;
    const tab = this.tab(pane.tabId);
    return this.sidePane(tab) ?? this.pane(tab.focusedPaneId);
  }

  focusPane(paneId: string): PaneState {
    const pane = this.shownPane(paneId);
    const workspace = this.workspace(pane.workspaceId);
    const tab = this.tab(pane.tabId);
    tab.focusedPaneId = pane.id;
    workspace.activeTabId = tab.id;
    this.focusedWorkspaceId = workspace.id;
    return pane;
  }

  focusTab(tabId: string): TabState {
    const tab = this.tab(tabId);
    const workspace = this.workspace(tab.workspaceId);
    workspace.activeTabId = tab.id;
    this.focusedWorkspaceId = workspace.id;
    return tab;
  }

  focusWorkspace(workspaceId: string): WorkspaceState {
    const workspace = this.workspace(workspaceId);
    this.focusedWorkspaceId = workspace.id;
    return workspace;
  }

  private newPane(workspace: WorkspaceState, tabId: string, request: NewPaneRequest): PaneState {
    const pane: PaneState = {
      id: makePaneId(workspace.id, workspace.nextPaneNumber++),
      workspaceId: workspace.id,
      tabId,
      kind: request.kind ?? "terminal",
      terminalId: newTerminalId(),
      cwd: request.cwd,
      label: request.label ?? null,
      agentName: null,
      managedAgentKind: null,
      agentSession: null,
      agentResume: null,
      agentRun: null,
      agentLimit: null,
      agentChat: null,
      launchArgv: request.launchArgv ?? null,
      restoreError: null,
      plugin: request.plugin ?? null,
      popupId: request.popupId ?? null,
    };
    this.panes.set(pane.id, pane);
    return pane;
  }

  private removeTab(workspace: WorkspaceState, tab: TabState): { closedTabId: string | null; closedWorkspaceId: string | null } {
    const index = workspace.tabs.indexOf(tab);
    workspace.tabs.splice(index, 1);
    if (workspace.tabs.length === 0) {
      this.dropWorkspace(workspace);
      return { closedTabId: tab.id, closedWorkspaceId: workspace.id };
    }
    if (workspace.activeTabId === tab.id) workspace.activeTabId = workspace.tabs[Math.max(0, index - 1)]!.id;
    return { closedTabId: tab.id, closedWorkspaceId: null };
  }

  private dropWorkspace(workspace: WorkspaceState): void {
    const index = this.workspaces.indexOf(workspace);
    this.workspaces.splice(index, 1);
    if (this.focusedWorkspaceId === workspace.id) {
      this.focusedWorkspaceId = this.workspaces[Math.min(index, this.workspaces.length - 1)]?.id ?? null;
    }
    if (this.selectedWorkspaceId === workspace.id) this.selectedWorkspaceId = this.focusedWorkspaceId;
  }
}
