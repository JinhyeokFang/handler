import { nameOf } from "@handler/shared/talk/home";
import { tr } from "@handler/shared/i18n";
import type { PaneDirection } from "@handler/shared";
import { errorText } from "./kit/call.js";
import { choosePaneKind } from "./launcher.js";
import { chooseAgent, defaultAgent, openAgent } from "./agents.js";
import { openTaskDialog } from "./task.js";
import { bridge } from "./bridge.js";
import { cloneFocused } from "./clone.js";
import { toggleDashboard } from "./dashboard.js";
import { confirmDialog, promptDialog, showToast } from "./layers.js";
import { intercepted } from "./intercepts.js";
import { host, pluginTabEntries, type InvocationContext } from "./plugin-host.js";
import { closeScreen } from "./screens.js";
import { moveToSide } from "./side/side.js";
import { folderFor, openFileTab, openSideTab, pickBase } from "./side/tab.js";
import type { ViewName } from "./side/views.js";
import { store } from "./store.js";
import { kindOf } from "./workspace-kinds.js";
import { moveTabs, tabUnits } from "./tab-pairs.js";

type Hooks = {
  openHelp(): void;
  openSettings(): void;
  openGoto(): void;
  openWorktree(kind: "new" | "open" | "remove"): void;
  openSearch(scope?: string): void;
  pluginAction(id: string, context: InvocationContext | null, from?: string): Promise<void>;
  actionFailed(id: string, error: unknown): void;
  enterMode(mode: "navigate" | "resize" | "copy"): void;
  toggleSidebar(): void;
  side(action: string): void;
  render(): void;
  notificationTarget(): string | null;
  nextWaiting(): void;
  sendToFocused(data: string): void;
};

let hooks: Hooks;

export function setActionHooks(value: Hooks): void {
  hooks = value;
}

async function call(method: string, params: Record<string, unknown> = {}): Promise<void> {
  try {
    await bridge.request(method, params);
  } catch (error) {
    console.warn(`${method} failed`, error);
  }
}

export function focusPane(paneId: string): Promise<void> {
  return call("pane.focus", { pane_id: paneId });
}

function openChosen(kind: "agent" | "claude", title: string, params: Record<string, unknown>): void {
  const near = params.workspace_id ?? store.pane(params.target_pane_id as string | undefined)?.workspace_id;
  const agent = kind === "claude" ? "claude" : defaultAgent(near as string | undefined);
  if (agent !== "claude") return void openOther(agent, title, params);
  const team = store.workspace(params.workspace_id as string | undefined);
  void call("agent.ui.open", { agent, cwd: team?.settings?.cwd ?? store.paneCwd(store.focusedPaneId()), ...params, focus: true });
}

async function openOther(agent: string | null, title: string, params: Record<string, unknown>): Promise<void> {
  const picked = agent ?? (await chooseAgent(title, (params.workspace_id ?? params.target_pane_id) as string | undefined, defaultAgent(params.workspace_id as string | undefined)))?.agent;
  if (!picked) return;
  const team = store.workspace(params.workspace_id as string | undefined);
  const cwd = team?.settings?.cwd ?? store.paneCwd((params.target_pane_id as string | undefined) ?? store.focusedPaneId());
  await openAgent(picked, { cwd, ...params }).catch((error: Error) => showToast({ title: tr("window.other_agents"), body: error.message, position: store.config.ui.toast.handler.position }));
}

export function openAgentTab(agent: string): void {
  const ws = store.focusedWorkspace();
  void openOther(agent, "", { placement: "tab", ...(ws ? { workspace_id: ws.workspace_id } : {}) });
}

function runCommandIndex(index: number): void {
  window.dispatchEvent(new CustomEvent("handler:run-command", { detail: index }));
}

export function newWorkspace(anchor: HTMLElement | null = null): void {
  void choosePaneKind({ anchor, title: tr("window.new_workspace"), commands: anchor !== null }).then((choice) => {
    if (!choice || "view" in choice) return;
    if ("command" in choice) return runCommandIndex(choice.command);
    if ("task" in choice) return openTaskDialog({ placement: "workspace" });
    if ("agent" in choice) return void openOther(choice.agent, tr("window.new_workspace"), { placement: "workspace" });
    if (choice.kind !== "terminal") return openChosen(choice.kind, tr("window.new_workspace"), { placement: "workspace" });
    newTerminalWorkspace();
  });
}

function newTerminalWorkspace(): void {
  const source = store.focusedWorkspace();
  const create = (label: string | null) => call("workspace.create", { focus: true, label, source_workspace_id: source?.workspace_id ?? null });
  if (!store.config.ui.prompt_new_workspace_name) {
    void create(null);
    return;
  }
  const cwd = source ? store.workspaceCwd(source.workspace_id) : null;
  const suggested = cwd ? labelFromCwd(cwd) : "workspace";
  promptDialog(tr("window.new_workspace"), suggested, (value) => void create(value.trim() ? value.trim() : null), { submitLabel: tr("window.create") });
}

function labelFromCwd(cwd: string): string {
  const name = nameOf(cwd);
  return name === "/" ? "~" : name;
}

export function renameWorkspace(workspaceId?: string): void {
  const ws = workspaceId ? store.workspace(workspaceId) : store.focusedWorkspace();
  if (!ws) return;
  promptDialog(kindOf(ws)?.texts.rename ?? tr("window.rename_workspace"), ws.label, (value) => void call("workspace.rename", { workspace_id: ws.workspace_id, label: value }));
}

function worktreeKey(workspaceId: string): { key: string; linked: boolean } | null {
  const info = (store.workspace(workspaceId) as unknown as { worktree?: { repo_key?: string; is_linked_worktree?: boolean } | null })?.worktree;
  return info?.repo_key ? { key: info.repo_key, linked: !!info.is_linked_worktree } : null;
}

function groupMembers(workspaceId: string): string[] {
  const own = worktreeKey(workspaceId);
  if (!own || own.linked) return [workspaceId];
  const members = (store.snapshot?.workspaces ?? []).filter((w) => worktreeKey(w.workspace_id)?.key === own.key).map((w) => w.workspace_id);
  const hasChild = members.some((id) => worktreeKey(id)?.linked);
  return hasChild ? members : [workspaceId];
}

export function closeWorkspace(workspaceId?: string, group?: boolean): void {
  const ws = workspaceId ? store.workspace(workspaceId) : store.focusedWorkspace();
  if (!ws) return;
  const members = groupMembers(ws.workspace_id);
  const closeGroup = group ?? members.length > 1;
  const close = () => void call("workspace.close", { workspace_id: ws.workspace_id, close_group: closeGroup });
  if (!store.config.ui.confirm_close) return close();
  const scopeIds = closeGroup ? members : [ws.workspace_id];
  const panes = store.snapshot!.panes.filter((p) => scopeIds.includes(p.workspace_id)).length;
  const paneText = panes === 1 ? tr("window.n1_pane") : tr("window.panes", { panes });
  const scope = closeGroup ? tr("window.workspace", { count: scopeIds.length, paneText }) : paneText;
  confirmDialog(closeGroup ? tr("window.close_worktree_workspaces_too") : kindOf(ws)?.texts.close ?? tr("window.close_workspace"), `${ws.label} — ${scope}`, close);
}

const complain = (title: string) => (error: unknown) => showToast({ title, body: errorText(error), position: store.config.ui.toast.handler.position });

export function toSide(paneId: string): void {
  moveToSide(host(), paneId).catch(complain(tr("side.cant_move_to_the_side_panel")));
}

export function toFileTab(paneId: string, path: string, line: number | null): void {
  const tabId = store.pane(paneId)?.tab_id;
  if (tabId) openFileTab(host(), tabId, path, line).catch(complain(tr("side.couldnt_open_the_tab")));
}

function openView(workspaceId: string, view: string): void {
  const entry = pluginTabEntries().find(({ key }) => key === view);
  const tabId = store.workspace(workspaceId)?.active_tab_id;
  const opening = entry ? bridge.request("plugin.pane.open", { plugin_id: entry.pluginId, entrypoint: entry.entrypoint, placement: "tab", workspace_id: workspaceId, focus: true, folder: folderFor(store.snapshot, workspaceId) }) : tabId ? openSideTab(host(), tabId, { view: view as ViewName }) : null;
  opening?.catch(complain(tr("side.couldnt_open_the_tab")));
}

export function newTab(workspaceId?: string, anchor: HTMLElement | null = null): void {
  const ws = workspaceId ? store.workspace(workspaceId) : store.focusedWorkspace();
  if (!ws) return;
  void choosePaneKind({ anchor, title: tr("window.new_tab"), commands: anchor !== null, workspaceId: ws.workspace_id, viewsFor: kindOf(ws)?.replyTab ? undefined : pickBase(store.snapshot, ws.active_tab_id) }).then((choice) => {
    if (!choice) return;
    if ("view" in choice) return openView(ws.workspace_id, choice.view);
    if ("command" in choice) return runCommandIndex(choice.command);
    if ("task" in choice) return openTaskDialog({ placement: "tab", workspaceId: ws.workspace_id });
    if ("agent" in choice) return void openOther(choice.agent, tr("window.new_tab"), { placement: "tab", workspace_id: ws.workspace_id });
    if (choice.kind !== "terminal") return openChosen(choice.kind, tr("window.new_tab"), { placement: "tab", workspace_id: ws.workspace_id });
    newTerminalTab(ws.workspace_id);
  });
}

function newTerminalTab(workspaceId: string): void {
  const ws = store.workspace(workspaceId);
  if (!ws) return;
  const create = (label: string | null) => call("tab.create", { workspace_id: ws.workspace_id, focus: true, label });
  if (!store.config.ui.prompt_new_tab_name) {
    void create(null);
    return;
  }
  const defaultName = String(store.tabsOf(ws.workspace_id).length + 1);
  promptDialog(tr("window.new_tab"), defaultName, (value) => {
    const trimmed = value.trim();
    void create(trimmed && trimmed !== defaultName ? trimmed : null);
  });
}

export function openTabWindow(tabId: string | undefined, point: { x: number; y: number } | null = null): void {
  const tab = store.tab(tabId);
  if (tab) bridge.openWindow({ workspaceId: tab.workspace_id, tabId: tab.tab_id, screen: null }, point);
}

export function renameTab(tabId?: string): void {
  const tab = tabId ? store.tab(tabId) : store.focusedTab();
  if (!tab) return;
  promptDialog(tr("window.rename_tab"), tab.label, (value) => void call("tab.rename", { tab_id: tab.tab_id, label: value }));
}

function confirmLastTabClose(workspaceId: string, onConfirm: () => void): boolean {
  if (!store.config.ui.confirm_close) return false;
  if (store.tabsOf(workspaceId).length > 1) return false;
  const ws = store.workspace(workspaceId);
  if (!ws) return false;
  const panes = store.snapshot!.panes.filter((p) => p.workspace_id === workspaceId).length;
  confirmDialog(kindOf(ws)?.texts.close ?? tr("window.close_workspace"), `${ws.label} — ${panes === 1 ? tr("window.n1_pane") : tr("window.panes", { panes })}`, onConfirm);
  return true;
}

export function closeTab(tabId?: string): void {
  const tab = tabId ? store.tab(tabId) : store.focusedTab();
  if (!tab) return;
  const close = () => {
    window.dispatchEvent(new CustomEvent("handler:keep-panes", { detail: store.panesInLayout(store.layout(tab.tab_id)?.root) }));
    void call("tab.close", { tab_id: tab.tab_id });
  };
  if (!confirmLastTabClose(tab.workspace_id, close)) close();
}

export interface ClosedTab {
  closed_id: string;
  at: number;
  team: string;
  name: string;
  panes: number;
  claude: boolean;
}

export async function closedTabs(): Promise<ClosedTab[]> {
  return ((await bridge.request("tab.closed")) as unknown as { tabs: ClosedTab[] }).tabs;
}

export async function reopenTab(closedId: string | null = null): Promise<void> {
  try {
    await bridge.request("tab.reopen", { closed_id: closedId });
    closeScreen();
  } catch (error) {
    showToast({ title: tr("window.couldnt_reopen_the_tab"), body: errorText(error), position: store.config.ui.toast.handler.position });
  }
}

export function closePane(paneId?: string): void {
  const pane = store.pane(paneId ?? store.focusedPaneId());
  if (!pane) return;
  const close = () => {
    window.dispatchEvent(new CustomEvent("handler:keep-panes", { detail: [pane.pane_id] }));
    void call("pane.close", { pane_id: pane.pane_id });
  };
  const others = store.snapshot!.panes.some((p) => p.tab_id === pane.tab_id && p.pane_id !== pane.pane_id && !p.popup_id);
  if (others) close();
  else if (!confirmLastTabClose(pane.workspace_id, close)) close();
}

export function renamePane(paneId?: string): void {
  const pane = store.pane(paneId ?? store.focusedPaneId());
  if (!pane) return;
  promptDialog(tr("window.rename_pane"), pane.label ?? "", (value) => void call("pane.rename", { pane_id: pane.pane_id, label: value.trim() ? value : null }));
}

export function split(direction: "right" | "down", paneId?: string): void {
  const target = paneId ?? store.focusedPaneId();
  if (!target) return;
  void choosePaneKind({ anchor: null, title: direction === "right" ? tr("window.split_right") : tr("window.split_down"), commands: false }).then((choice) => {
    if (!choice || "command" in choice || "view" in choice) return;
    if ("task" in choice) return openTaskDialog({ placement: "split", targetPaneId: target, direction });
    if ("agent" in choice) return void openOther(choice.agent, direction === "right" ? tr("window.split_right") : tr("window.split_down"), { placement: "split", target_pane_id: target, direction });
    if (choice.kind !== "terminal") return openChosen(choice.kind, "", { placement: "split", target_pane_id: target, direction, cwd: store.paneCwd(target) });
    void call("pane.split", { target_pane_id: target, direction, focus: true });
  });
}

export function zoom(paneId?: string): void {
  void call("pane.zoom", { pane_id: paneId ?? store.focusedPaneId(), mode: "toggle" });
}

export function focusDirection(direction: PaneDirection): void {
  void call("pane.focus_direction", { pane_id: store.focusedPaneId(), direction });
}

export function swapDirection(direction: PaneDirection): void {
  void call("pane.swap", { pane_id: store.focusedPaneId(), direction });
}

export function resizeDirection(direction: PaneDirection): void {
  void call("pane.resize", { pane_id: store.focusedPaneId(), direction });
}

function cyclePane(delta: number): void {
  const tab = store.focusedTab();
  const layout = store.layout(tab?.tab_id);
  if (!layout) return;
  const panes = store.panesInLayout(layout.root);
  const index = panes.indexOf(layout.focused_pane_id);
  const next = panes[(index + delta + panes.length) % panes.length];
  if (next) void focusPane(next);
}

function moveTab(delta: number): void {
  const tab = store.focusedTab();
  if (!tab) return;
  const units = tabUnits(store.tabsOf(tab.workspace_id));
  const from = units.findIndex((unit) => unit.includes(tab));
  if (units.length <= 1 || from < 0) return;
  const [moved] = units.splice(from, 1);
  const to = (from + delta + units.length + 1) % (units.length + 1);
  moveTabs(moved!.map((t) => t.tab_id), units[to]?.[0]!.tab_id ?? null);
}

function stepTab(delta: number): void {
  const ws = store.focusedWorkspace();
  if (!ws) return;
  const tabs = store.tabsOf(ws.workspace_id);
  if (tabs.length === 0) return;
  const index = tabs.findIndex((t) => t.tab_id === ws.active_tab_id);
  const next = tabs[(index + delta + tabs.length) % tabs.length]!;
  void call("tab.focus", { tab_id: next.tab_id });
}

function stepWorkspace(delta: number): void {
  const list = store.teamWorkspaces();
  if (list.length === 0) return;
  const index = list.findIndex((w) => store.isViewWorkspace(w.workspace_id));
  const next = list[(index + delta + list.length) % list.length]!;
  void call("workspace.focus", { workspace_id: next.workspace_id });
}

function stepAgent(delta: number): void {
  const agents = store.orderedAgents();
  if (agents.length === 0) return;
  const focused = store.focusedPaneId();
  const index = agents.findIndex((a) => a.pane.pane_id === focused);
  const next = agents[index < 0 ? (delta > 0 ? 0 : agents.length - 1) : (index + delta + agents.length) % agents.length]!;
  void focusPane(next.pane.pane_id);
}

function goTo(action: string, index: number): void {
  if (action === "switch_tab") {
    const ws = store.focusedWorkspace();
    const tab = ws ? store.tabsOf(ws.workspace_id)[index - 1] : undefined;
    if (tab) void call("tab.focus", { tab_id: tab.tab_id });
  } else if (action === "switch_workspace") {
    const ws = store.teamWorkspaces()[index - 1];
    if (ws) void call("workspace.focus", { workspace_id: ws.workspace_id });
  } else if (action === "focus_agent") {
    const agent = store.orderedAgents()[index - 1];
    if (agent) void focusPane(agent.pane.pane_id);
  }
}

export function runIndexed(action: string, index: number): void {
  runAction(`${action}:${index}`);
}

const INDEXED = /^(switch_tab|switch_workspace|focus_agent):(\d+)$/;
const SEARCH = /^search(?::(.+))?$/;
const SCREEN_ACTIONS = new Set([
  "help",
  "settings",
  "dashboard",
  "goto",
  "detach",
  "reload_config",
  "toggle_sidebar",
  "new_workspace",
  "new_worktree",
  "open_worktree",
  "workspace_picker",
  "open_notification_target",
  "previous_workspace",
  "next_workspace",
  "previous_agent",
  "next_agent",
  "new_tab",
  "previous_tab",
  "next_tab",
  "reopen_tab",
  "next_waiting",
]);

export function chooseAction(action: string, from?: string): void {
  if (!SCREEN_ACTIONS.has(action)) closeScreen();
  runAction(action, from);
}

export function runAction(action: string, from?: string): void {
  const done = intercepted("action", { id: action, context: null }, ({ id, context }) => runChosen(id, context, from), from);
  Promise.resolve(done).catch((error: unknown) => hooks.actionFailed(action, error));
}

export async function runChosen(id: string, context: InvocationContext | null, from?: string): Promise<void> {
  if (!performAction(id)) await hooks.pluginAction(id, context, from);
}

function performAction(action: string): boolean {
  if (action.includes(".")) return false;
  const [, indexed, index] = INDEXED.exec(action) ?? [];
  const search = SEARCH.exec(action);
  if (indexed) goTo(indexed, Number(index));
  else if (search) hooks.openSearch(search[1]);
  else if (store.screen && !SCREEN_ACTIONS.has(action)) closeScreen();
  else return runOwn(action) !== false;
  return true;
}

function runOwn(action: string): void | false {
  switch (action) {
    case "help":
      return hooks.openHelp();
    case "settings":
      return hooks.openSettings();
    case "new_workspace":
      return newWorkspace();
    case "new_worktree":
      return hooks.openWorktree("new");
    case "open_worktree":
      return hooks.openWorktree("open");
    case "remove_worktree":
      return hooks.openWorktree("remove");
    case "rename_workspace":
      return renameWorkspace();
    case "close_workspace":
      return closeWorkspace();
    case "workspace_picker":
      return hooks.enterMode("navigate");
    case "dashboard":
      return toggleDashboard();
    case "goto":
      return hooks.openGoto();
    case "detach":
      return bridge.detach();
    case "reload_config":
      return bridge.reloadConfig();
    case "open_notification_target": {
      const target = hooks.notificationTarget();
      if (target) void focusPane(target);
      return;
    }
    case "previous_workspace":
      return stepWorkspace(-1);
    case "next_workspace":
      return stepWorkspace(1);
    case "previous_agent":
      return stepAgent(-1);
    case "next_agent":
      return stepAgent(1);
    case "new_tab":
      return newTab();
    case "rename_tab":
      return renameTab();
    case "previous_tab":
      return stepTab(-1);
    case "next_tab":
      return stepTab(1);
    case "move_tab_previous":
      return moveTab(-1);
    case "move_tab_next":
      return moveTab(1);
    case "close_tab":
      return closeTab();
    case "reopen_tab":
      return void reopenTab();
    case "next_waiting":
      return hooks.nextWaiting();
    case "rename_pane":
      return renamePane();
    case "edit_scrollback": {
      const pane = store.focusedPaneId();
      if (pane) void call("pane.edit_scrollback", { pane_id: pane });
      return;
    }
    case "clear_pane": {
      const pane = store.focusedPaneId();
      if (pane) void call("pane.clear", { pane_id: pane });
      return;
    }
    case "copy_mode":
      return hooks.enterMode("copy");
    case "focus_pane_left":
      return focusDirection("left");
    case "focus_pane_down":
      return focusDirection("down");
    case "focus_pane_up":
      return focusDirection("up");
    case "focus_pane_right":
      return focusDirection("right");
    case "swap_pane_left":
      return swapDirection("left");
    case "swap_pane_down":
      return swapDirection("down");
    case "swap_pane_up":
      return swapDirection("up");
    case "swap_pane_right":
      return swapDirection("right");
    case "last_pane":
      if (store.previousPane && store.pane(store.previousPane)) void focusPane(store.previousPane);
      return;
    case "cycle_pane_next":
      return cyclePane(1);
    case "cycle_pane_previous":
      return cyclePane(-1);
    case "split_vertical":
      return split("right");
    case "split_horizontal":
      return split("down");
    case "close_pane":
      return closePane();
    case "clone_session":
      return cloneFocused();
    case "clone_session_right":
      return cloneFocused("right");
    case "clone_session_down":
      return cloneFocused("down");
    case "clone_session_tab":
      return cloneFocused("tab");
    case "zoom":
      return zoom();
    case "resize_mode":
      return hooks.enterMode("resize");
    case "resize_pane_left":
      return resizeDirection("left");
    case "resize_pane_down":
      return resizeDirection("down");
    case "resize_pane_up":
      return resizeDirection("up");
    case "resize_pane_right":
      return resizeDirection("right");
    case "toggle_sidebar":
      return hooks.toggleSidebar();
    case "toggle_side":
      return hooks.side("toggle");
    case "side_files":
      return hooks.side("files");
    case "side_folder":
      return hooks.side("folder");
    case "side_changes":
      return hooks.side("changes");
    case "side_console":
      return hooks.side("console");
    case "side_tasks":
      return hooks.side("tasks");
    case "side_next_view":
      return hooks.side("next-view");
    case "side_previous_view":
      return hooks.side("previous-view");
    default:
      return false;
  }
}
