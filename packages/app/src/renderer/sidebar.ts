import { keySigns } from "@handler/shared/os-text";
import { tr } from "@handler/shared/i18n";
import { machineHeading, machineKey } from "./machine-group.js";
import { resolveRows, type ResolvedToken } from "@handler/shared/sidebar-rows";
import type { MachineState, WorkspaceInfo } from "@handler/shared";
import { errorText } from "./kit/call.js";
import { closeWorkspace, focusPane, newTab, openTabWindow, newWorkspace, renameWorkspace } from "./actions.js";
import { groupStatus, sessionsOf, STATUS_LABEL, teamStatus, type ShownStatus } from "./dashboard-model.js";
import { bridge } from "./bridge.js";
import { contextMenu, h, showToast, type MenuItem } from "./layers.js";
import { on, patch } from "./patch.js";
import { part, steadyPart } from "./parts.js";
import { pluginScreens, pluginStatuses, pluginTeamWork } from "./plugin-host.js";
import { groupNow, iconMarkup, screenNameOf, togglePluginScreen } from "./plugin-screens.js";
import { store, teamColor, type AgentEntry, type ScreenName } from "./store.js";
import { offerTiles } from "./panes-view.js";
import { savedMachines, setSavedMachines } from "./saved-machines.js";
import { teamName } from "./team-name.js";
import { ICONS, iconElement, statusElement } from "./icons.js";
import { toggleDashboard, waitingCount } from "./dashboard.js";
import { toggleScreen } from "./screens.js";
import { openSayDialog } from "./say.js";
import { openSearch } from "./search.js";
import { pickTeamFolder } from "./folders.js";
import { openSettingsPage, unsavedSettings } from "./settings/index.js";
import { kindOf, kindScreen } from "./workspace-kinds.js";
import { selectTeam } from "./settings/page-team.js";

interface WorktreeInfo {
  repo_key?: string;
  is_linked_worktree?: boolean;
  checkout_path?: string;
}

interface Entry {
  workspace: WorkspaceInfo;
  indented: boolean;
  lastChild: boolean;
}

type Hooks = {
  openGlobalMenu(x: number, y: number): void;
  openWorktree(kind: "new" | "open" | "remove", workspaceId?: string): void;
  toggleSidebar(): void;
  saveUi(): void;
};

let hooks: Hooks;
let sidebar: HTMLElement;
let dragWorkspace: string | null = null;
let closeTiles: () => void = () => undefined;
let shownWorkspace: string | null = null;

export function initSidebar(element: HTMLElement, value: Hooks): void {
  sidebar = element;
  hooks = value;
  const show = (list: MachineState[]) => {
    setSavedMachines(list);
    renderSidebar();
  };
  bridge.onMachines(show);
  void bridge.machines().then(show);
}

function worktree(ws: WorkspaceInfo): WorktreeInfo | null {
  return ((ws as unknown as { worktree?: WorktreeInfo | null }).worktree ?? null) as WorktreeInfo | null;
}

function workspaceTokens(ws: WorkspaceInfo): Record<string, string> {
  return ((ws as unknown as { tokens?: Record<string, string> }).tokens ?? {}) as Record<string, string>;
}

function entries(collapsed: Set<string>): Entry[] {
  const list = store.teamWorkspaces();
  const members = new Map<string, WorkspaceInfo[]>();
  for (const ws of list) {
    const key = worktree(ws)?.repo_key;
    if (key) members.set(key, [...(members.get(key) ?? []), ws]);
  }
  const grouped = new Set(
    [...members.entries()].filter(([, ms]) => ms.some((m) => worktree(m)?.is_linked_worktree) && ms.some((m) => !worktree(m)?.is_linked_worktree)).map(([k]) => k),
  );
  const emitted = new Set<string>();
  const out: Entry[] = [];
  for (const ws of list) {
    const key = worktree(ws)?.repo_key;
    if (!key || !grouped.has(key)) {
      out.push({ workspace: ws, indented: false, lastChild: false });
      continue;
    }
    if (emitted.has(key)) continue;
    emitted.add(key);
    const group = members.get(key)!;
    for (const parent of group.filter((m) => !worktree(m)?.is_linked_worktree)) out.push({ workspace: parent, indented: false, lastChild: false });
    const children = group.filter((m) => worktree(m)?.is_linked_worktree);
    if (collapsed.has(key)) {
      const active = children.find((c) => store.isViewWorkspace(c.workspace_id));
      if (active) out.push({ workspace: active, indented: true, lastChild: true });
      continue;
    }
    children.forEach((child, i) => out.push({ workspace: child, indented: true, lastChild: i === children.length - 1 }));
  }
  return out;
}

function parentGroupKey(ws: WorkspaceInfo): string | null {
  const info = worktree(ws);
  if (!info?.repo_key || info.is_linked_worktree) return null;
  const hasChild = (store.snapshot?.workspaces ?? []).some((c) => worktree(c)?.repo_key === info.repo_key && worktree(c)?.is_linked_worktree);
  return hasChild ? info.repo_key : null;
}

function workLine(ws: WorkspaceInfo): { text: string; title: string } | null {
  const work = pluginTeamWork(ws.workspace_id)[0];
  if (work) return { text: work.line, title: `${work.title}\n${work.line}` };
  return ws.work_line ? { text: ws.work_line, title: ws.work_line } : null;
}

const statusOf = (ws: WorkspaceInfo) => teamStatus(store.snapshot, (paneId) => store.holdKey(paneId) !== null, ws);

function displayedStatus(ws: WorkspaceInfo, collapsed: Set<string>): ShownStatus {
  const key = parentGroupKey(ws);
  if (!key || !collapsed.has(key)) return statusOf(ws);
  return groupStatus((store.snapshot?.workspaces ?? []).filter((c) => worktree(c)?.repo_key === key).map(statusOf));
}

function renderTokens(row: ResolvedToken[], status: ShownStatus, styles: { primary: string; secondary: string }): HTMLElement {
  const line = h("div", { class: "token-row" });
  row.forEach((token, i) => {
    if (i > 0) {
      const prev = row[i - 1]!;
      line.append(h("span", { class: "token-sep" }, prev.kind === "state_icon" || token.kind === "git_status" || token.kind === "branch" ? "" : "·"));
    }
    let el: HTMLElement;
    if (token.kind === "state_icon") {
      el = statusElement(status, store.config.ui.status_indicators);
      el.classList.add("token");
    } else if (token.kind === "state_text") {
      el = h("span", { class: `token state-text status-${status}` }, token.text);
    } else if (token.kind === "git_status") {
      el = h("span", { class: "token git-status" }, token.text);
    } else if (token.kind === "branch") {
      el = h("span", { class: "token flex branch secondary" }, iconElement(ICONS.branch), token.text);
    } else {
      const primary = token.kind === "workspace" || token.kind === "agent";
      el = h("span", { class: `token flex ${primary ? styles.primary : styles.secondary}` }, token.text);
    }
    if (token.fg) el.style.color = token.fg;
    if (token.bold !== undefined) el.style.fontWeight = token.bold ? "bold" : "normal";
    if (token.dim) el.style.opacity = "0.6";
    line.append(el);
  });
  return line;
}

function gitStatusText(ws: WorkspaceInfo): string | null {
  const git = store.git.get(ws.workspace_id);
  if (!git || (git.ahead === 0 && git.behind === 0)) return null;
  return [git.ahead > 0 ? `↑${git.ahead}` : "", git.behind > 0 ? `↓${git.behind}` : ""].filter(Boolean).join(" ");
}

export function openTeamSettings(workspaceId: string): void {
  selectTeam(workspaceId);
  openSettingsPage("team");
}

function sayToTeam(workspaceId: string): void {
  const own = new Set(store.snapshot!.panes.filter((pane) => pane.workspace_id === workspaceId).map((pane) => pane.pane_id));
  openSayDialog(sessionsOf(store.snapshot!).flatMap(({ sessions }) => sessions.map(({ paneId }) => paneId)).filter((paneId) => own.has(paneId)));
}

function toggleMuted(ws: WorkspaceInfo): void {
  bridge.request("workspace.update_settings", { workspace_id: ws.workspace_id, settings: { muted: ws.settings?.muted ? null : true } }).catch((error: unknown) => {
    showToast({ title: tr("window.couldnt_change_the_notification_setting"), body: errorText(error), position: store.config.ui.toast.handler.position });
  });
}

export function workspaceMenu(ws: WorkspaceInfo, x: number, y: number): void {
  const info = worktree(ws);
  const key = parentGroupKey(ws);
  const rename = { label: tr("window.rename"), action: () => renameWorkspace(ws.workspace_id) };
  const apart = { label: tr("window.open_in_a_new_window"), action: () => openTabWindow(ws.active_tab_id) };
  const kind = kindOf(ws);
  const items: MenuItem[] = kind
    ? [{ label: kind.texts.newTab, action: () => newTab(ws.workspace_id) }, rename]
    : [apart, rename, { label: tr("window.change_workspace_folder"), action: () => void pickTeamFolder(ws.workspace_id) }, { label: tr("window.send_a_message_to_all"), action: () => sayToTeam(ws.workspace_id) }, { label: tr("window.turn_off_notifications"), checked: ws.settings?.muted === true, action: () => toggleMuted(ws) }, { label: tr("window.workspace_settings"), action: () => openTeamSettings(ws.workspace_id) }];
  if (info?.is_linked_worktree) {
    items.push({ label: tr("window.close"), action: () => closeWorkspace(ws.workspace_id) });
    items.push({ label: tr("window.delete_worktree_folder"), action: () => hooks.openWorktree("remove", ws.workspace_id) });
  } else if (key) {
    const collapsed = new Set(store.ui.collapsed_space_keys ?? []);
    items.push({ label: tr("window.close_with_worktrees"), action: () => closeWorkspace(ws.workspace_id, true) });
    items.push({ label: tr("window.new_worktree"), action: () => hooks.openWorktree("new", ws.workspace_id) });
    items.push({ label: tr("window.open_worktree"), action: () => hooks.openWorktree("open", ws.workspace_id) });
    items.push({ label: collapsed.has(key) ? tr("window.expand") : tr("window.collapse"), action: () => toggleGroup(key) });
  } else if (info?.repo_key || store.git.has(ws.workspace_id)) {
    items.push({ label: tr("window.close"), action: () => closeWorkspace(ws.workspace_id) });
    items.push({ label: tr("window.new_worktree"), action: () => hooks.openWorktree("new", ws.workspace_id) });
    items.push({ label: tr("window.open_worktree"), action: () => hooks.openWorktree("open", ws.workspace_id) });
  } else {
    items.push({ label: tr("window.close"), action: () => closeWorkspace(ws.workspace_id) });
  }
  contextMenu(x, y, items);
}

function toggleGroup(key: string): void {
  const set = new Set(store.ui.collapsed_space_keys ?? []);
  if (set.has(key)) set.delete(key);
  else set.add(key);
  store.ui.collapsed_space_keys = [...set];
  hooks.saveUi();
  renderSidebar();
}

function startWidthDrag(event: MouseEvent): void {
  event.preventDefault();
  const rect = sidebar.getBoundingClientRect();
  const cell = cellWidth();
  const cfg = store.config.ui;
  const move = (e: MouseEvent) => {
    const cols = Math.round((e.clientX - rect.left) / cell);
    store.ui.sidebar_width = Math.min(cfg.sidebar_max_width, Math.max(cfg.sidebar_min_width, cols));
    sidebar.style.width = sidebarWidth(store.ui.sidebar_width);
  };
  const up = () => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    document.body.classList.remove("dragging", "drag-col");
    hooks.saveUi();
    window.dispatchEvent(new Event("resize"));
  };
  document.body.classList.add("dragging", "drag-col");
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
}

function startSplitDrag(event: MouseEvent): void {
  event.preventDefault();
  const spaces = sidebar.querySelector<HTMLElement>(".sidebar-spaces")!;
  const agents = sidebar.querySelector<HTMLElement>(".sidebar-agents")!;
  const top = spaces.getBoundingClientRect().top;
  const height = agents.getBoundingClientRect().bottom - top;
  const move = (e: MouseEvent) => {
    store.ui.sidebar_section_split = Math.min(0.85, Math.max(0.15, (e.clientY - top) / height));
    spaces.style.flexGrow = String(store.ui.sidebar_section_split);
    agents.style.flexGrow = String(1 - store.ui.sidebar_section_split);
  };
  const up = () => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    document.body.classList.remove("dragging", "drag-row");
    hooks.saveUi();
  };
  document.body.classList.add("dragging", "drag-row");
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
}

function agentRow({ pane, workspace, tab }: AgentEntry): HTMLElement {
  const { rows, rows_by_agent } = store.config.ui.sidebar.agents;
  const name = pane.display_agent ?? pane.agent ?? (pane.kind === "agent" ? "claude" : null);
  const resolved = resolveRows(rows_by_agent[pane.agent ?? ""] ?? rows, (token) => {
    switch (token) {
      case "state_text":
        return pane.state_labels?.[pane.agent_status] ?? STATUS_LABEL[pane.agent_status];
      case "machine":
        return workspace.machine?.label ?? store.configPayload?.remote ?? null;
      case "workspace":
        return workspace.label;
      case "tab":
        return tab && (tab.label !== String(tab.number) || store.tabsOf(workspace.workspace_id).length > 1) ? store.tabName(tab) : null;
      case "pane":
        return pane.label ?? null;
      case "agent":
        return name;
      case "terminal_title":
        return pane.terminal_title ?? null;
      case "terminal_title_stripped":
        return pane.terminal_title_stripped ?? null;
      default:
        return token.startsWith("$") ? (pane.tokens?.[token.slice(1)] ?? null) : null;
    }
  });
  const focused = pane.pane_id === store.focusedPaneId();
  const item = h("div", { class: `agent-item${focused ? " focused" : ""}`, dataset: { paneId: pane.pane_id } });
  (resolved.length ? resolved : [[{ kind: "state_icon", text: "" }]]).forEach((row, i) => {
    const line = renderTokens(row, pane.agent_status, { primary: focused ? "primary-focused" : "primary", secondary: "secondary" });
    if (i > 0) line.classList.add("sub-row");
    item.append(line);
  });
  on(item, "click", () => void focusPane(pane.pane_id));
  return part("sidebar.agent", pane.pane_id, item, () => ({ paneId: pane.pane_id, title: `${teamName(workspace)} · ${store.tabName(tab)}`, status: pane.agent_status, active: focused, open: () => void focusPane(pane.pane_id) }));
}

function agentSection(folded: boolean): HTMLElement {
  const cfg = store.config.ui;
  const agents = store.orderedAgents();
  const view = store.snapshot?.agent_view;
  const priority = cfg.agent_panel_sort === "priority";
  const sort = view?.sort.length
    ? h("span", { class: "agent-view", title: view.source }, view.label ?? view.source)
    : h("button", { class: "agent-sort", title: tr("window.change_order") }, view?.label ? `${view.label} · ` : "", priority ? tr("window.most_urgent_first") : tr("window.workspace_order"));
  if (sort instanceof HTMLButtonElement) on(sort, "click", () => void bridge.writeConfig("ui", "agent_panel_sort", priority ? "spaces" : "priority"));
  const section = h("div", { class: "sidebar-agents" }, sectionHeading("section:agents", tr("window.agents"), agents.length, sort));
  const list = h("div", { class: "sidebar-list agent-list" });
  if (!folded) {
    agents.forEach((agent, i) => {
      const row = agentRow(agent);
      if (i > 0 && cfg.sidebar.agents.row_gap > 0) row.style.marginTop = `calc(var(--row-h) * ${cfg.sidebar.agents.row_gap})`;
      list.append(row);
    });
  }
  section.append(list);
  return section;
}

function sidebarWidth(columns: number): string {
  return `min(calc(var(--col-w) * ${columns}), 30vw)`;
}

function cellWidth(): number {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--col-w")) || 9;
}

export function sidebarColumns(): number {
  const cfg = store.config.ui;
  return store.ui.sidebar_width ?? cfg.sidebar_width;
}

function sectionHeading(key: string, title: string, count: number, ...extra: (HTMLElement | null)[]): HTMLElement {
  const folded = new Set(store.ui.collapsed_space_keys ?? []).has(key);
  const label = h(
    "button",
    { class: "section-toggle", title: folded ? tr("window.expand") : tr("window.collapse") },
    iconElement(folded ? ICONS.chevronRight : ICONS.chevronDown, "icon section-chevron"),
    h("span", {}, title),
    folded && count > 0 ? h("span", { class: "section-count", title: tr("window.agent", { count }) }, String(count)) : null,
  );
  on(label, "click", () => toggleGroup(key));
  return h("div", { class: `sidebar-heading${folded ? " folded" : ""}` }, label, ...extra);
}

function agentCount(workspaceIds: Set<string>): number {
  return (store.snapshot?.panes ?? []).filter((p) => workspaceIds.has(p.workspace_id) && (p.agent || p.kind === "agent")).length;
}

function searchButton(): HTMLElement {
  const small = store.ui.sidebar_collapsed;
  const button = h("button", { class: "sidebar-search", title: tr("window.search_press_shift_twice") }, iconElement(ICONS.search), small ? null : h("span", {}, tr("window.search")));
  on(button, "click", () => openSearch());
  return part("sidebar.search", "", button, () => ({ collapsed: small === true, open: () => openSearch() }));
}

function screenButton(name: ScreenName, icon: string, label: string, key: string, count: number, about: string): HTMLElement {
  const title = [key ? `${label} (${keySigns(key)})` : label, about].filter(Boolean).join(" · ");
  const active = groupNow() === name.replace(/^plugin:/, "") || (store.screen === null && name === kindScreen(store.focusedWorkspace()));
  const button = h(
    "button",
    { class: `sidebar-dashboard${active ? " active" : ""}`, title, "aria-label": label, dataset: { key: name } },
    iconElement(icon),
    store.ui.sidebar_collapsed ? null : h("span", {}, label),
    count > 0 ? h("span", { class: "sidebar-dashboard-count" }, String(count)) : null,
  );
  const open = () => (name.startsWith("plugin:") ? togglePluginScreen(name.slice("plugin:".length)) : name === "dashboard" ? toggleDashboard() : toggleScreen(name));
  on(button, "click", open);
  return part("sidebar.screen", name, button, () => ({ id: name.replace(/^plugin:/, ""), title: label, active, count, open }));
}

function screenButtons(): HTMLElement[] {
  const waiting = waitingCount();
  const unsaved = unsavedSettings();
  const buttons = [
    { order: 10, button: screenButton("dashboard", ICONS.dashboard, tr("window.dashboard"), "⌘0", waiting, waiting > 0 ? tr("window.waiting_for_an_answer_2", { waiting }) : "") },
    ...pluginScreens().flatMap(({ key, screen, order, badge }) => (screen.menu === false || screen.group ? [] : [{ order, button: screenButton(screenNameOf(key), iconMarkup(screen.icon), screen.title, "", badge?.count ?? 0, badge?.title ?? "") }])),
  ];
  return [
    ...buttons.sort((a, b) => a.order - b.order).map(({ button }) => button),
    screenButton("settings", ICONS.settings, tr("window.settings"), "⌘,", 0, unsaved > 0 ? tr("window.unsaved_change", { unsaved }) : ""),
  ];
}

const statuses = h("div", { class: "plugin-statuses", dataset: { key: "plugin-statuses", own: "plugin-statuses" } });

function statusBox(): HTMLElement | null {
  return pluginStatuses().length > 0 ? statuses : null;
}

function placeStatuses(): void {
  const shown = pluginStatuses();
  if (shown.length !== statuses.children.length || shown.some((element, index) => statuses.children[index] !== element)) statuses.replaceChildren(...shown);
  const bar = document.getElementById("status-bar")!;
  if (sidebar.className === "hidden") bar.append(statuses);
  else if (statuses.parentElement === bar) statuses.remove();
  bar.classList.toggle("hidden", statuses.parentElement !== bar || shown.length === 0);
}

function clearDropMarks(): void {
  sidebar.querySelectorAll(".drop-before,.drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"));
}

function teamPart(ws: WorkspaceInfo, row: HTMLElement, status: ShownStatus): HTMLElement {
  return part("sidebar.team", ws.workspace_id, row, () => ({ workspaceId: ws.workspace_id, title: teamName(ws), status, active: store.isViewWorkspace(ws.workspace_id), open: () => void bridge.request("workspace.focus", { workspace_id: ws.workspace_id }) }));
}

function renderExpanded(): void {
  const collapsedKeys = new Set(store.ui.collapsed_space_keys ?? []);
  const cfg = store.config.ui;
  const spaces = h("div", { class: "sidebar-spaces" });
  const addWorkspace = cfg.mouse_capture ? h("button", { class: "icon-button", title: tr("window.new_workspace") }, iconElement(ICONS.plus)) : null;
  if (addWorkspace) on(addWorkspace, "click", (event) => newWorkspace(event.currentTarget as HTMLElement));
  const teamsFolded = collapsedKeys.has("section:teams");
  spaces.append(sectionHeading("section:teams", tr("window.teams"), agentCount(new Set(store.teamWorkspaces().map((w) => w.workspace_id))), addWorkspace));
  const list = h("div", { class: "sidebar-list workspace-list" });
  const navigating = store.mode === "navigate";
  const entryList = entries(collapsedKeys);
  const headings = new Map(savedMachines().map((machine) => [machine.place, machine]));
  const headingOf = (machine: MachineState): HTMLElement => {
    headings.delete(machine.place);
    const own = new Set(store.teamWorkspaces().filter((ws) => ws.machine?.id === machine.place).map((ws) => ws.workspace_id));
    return machineHeading(machine, collapsedKeys.has(machineKey(machine)), own.size > 0 ? agentCount(own) : null, () => toggleGroup(machineKey(machine)));
  };
  entryList.forEach((entry, position) => {
    const ws = entry.workspace;
    const machine = ws.machine ? headings.get(ws.machine.id) : undefined;
    if (machine && !teamsFolded) list.append(headingOf(machine));
    if (ws.machine && collapsedKeys.has(`machine:${ws.machine.id}`) && !store.isViewWorkspace(ws.workspace_id)) return;
    const status = displayedStatus(ws, collapsedKeys);
    const git = store.git.get(ws.workspace_id);
    const label = entry.indented && git?.branch ? git.branch.replace(/^worktree\//, "") : ws.label;
    const resolved = resolveRows(cfg.sidebar.spaces.rows, (name) => {
      switch (name) {
        case "state_text":
          return STATUS_LABEL[status];
        case "workspace":
          return ws.settings?.icon ? `${ws.settings.icon} ${label}` : label;
        case "branch":
          return entry.indented ? null : (git?.branch ?? null);
        case "git_status":
          return entry.indented ? null : gitStatusText(ws);
        default:
          return name.startsWith("$") ? (workspaceTokens(ws)[name.slice(1)] ?? null) : null;
      }
    });
    if (teamsFolded) return;
    const selected = navigating && store.navigateWorkspaceIndex === store.teamWorkspaces().indexOf(ws);
    const item = h("div", {
      class: `workspace-item${store.isViewWorkspace(ws.workspace_id) ? " focused" : ""}${selected ? " selected" : ""}${dragWorkspace === ws.workspace_id ? " dragged" : ""}${ws.machine ? " far" : ""}${ws.machine?.online === false ? " offline" : ""}`,
      dataset: { workspaceId: ws.workspace_id },
      draggable: "true",
    });
    const color = teamColor(ws);
    if (color) item.style.setProperty("--team-color", color);
    item.classList.toggle("colored", color !== null);
    (resolved.length ? resolved : [[{ kind: "state_icon", text: "" }]]).forEach((row, i) => {
      const line = renderTokens(row, status, { primary: store.isViewWorkspace(ws.workspace_id) ? "primary-focused" : "primary", secondary: "secondary" });
      if (entry.indented) line.classList.add("indented");
      if (i > 0) line.classList.add("sub-row");
      item.append(line);
    });
    const work = workLine(ws);
    if (work) item.append(h("div", { class: `token-row sub-row work-line${entry.indented ? " indented" : ""}`, title: work.title }, h("span", { class: "token flex secondary" }, work.text)));
    const number = store.teamWorkspaces().indexOf(ws) + 1;
    if (store.keymap?.indexed.get("switch_workspace")?.some(({ binding, index }) => index === number && !binding.prefix && binding.combo.mods.cmd)) item.append(h("span", { class: "team-number" }, String(number)));
    const key = parentGroupKey(ws);
    if (key) {
      const toggle = h("span", { class: "group-toggle" }, iconElement(collapsedKeys.has(key) ? ICONS.chevronRight : ICONS.chevronDown));
      on(toggle, "click", (event) => {
        event.stopPropagation();
        toggleGroup(key);
      });
      item.append(toggle);
    }
    on(item, "click", () => void bridge.request("workspace.focus", { workspace_id: ws.workspace_id }));
    on(item, "contextmenu", (event) => {
      event.preventDefault();
      workspaceMenu(ws, event.clientX, event.clientY);
    });
    on(item, "dragstart", (event) => {
      dragWorkspace = ws.workspace_id;
      event.dataTransfer?.setData("text/plain", ws.workspace_id);
      (event.currentTarget as HTMLElement).classList.add("dragged");
      setTimeout(() => {
        if (dragWorkspace === ws.workspace_id && !store.screen && ws.machine?.id !== store.focusedWorkspace()?.machine?.id) closeTiles = offerTiles(ws.active_tab_id);
      });
    });
    on(item, "dragend", (event) => {
      dragWorkspace = null;
      closeTiles();
      closeTiles = () => undefined;
      clearDropMarks();
      (event.currentTarget as HTMLElement).classList.remove("dragged");
    });
    on(item, "dragover", (event) => {
      if (!dragWorkspace) return;
      event.preventDefault();
      const target = event.currentTarget as HTMLElement;
      const rect = target.getBoundingClientRect();
      const after = event.clientY > rect.top + rect.height / 2;
      clearDropMarks();
      target.classList.add(after ? "drop-after" : "drop-before");
    });
    on(item, "drop", (event) => {
      event.preventDefault();
      if (!dragWorkspace || dragWorkspace === ws.workspace_id) return;
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      const after = event.clientY > rect.top + rect.height / 2;
      const order = store.snapshot!.workspaces.map((w) => w.workspace_id);
      let insert = order.indexOf(ws.workspace_id) + (after ? 1 : 0);
      if (insert < 0) insert = order.length;
      void bridge.request("workspace.move", { workspace_id: dragWorkspace, insert_index: insert });
    });
    if (position > 0 && !entry.indented && cfg.sidebar.spaces.row_gap > 0) item.style.marginTop = `calc(var(--row-h) * ${cfg.sidebar.spaces.row_gap})`;
    list.append(teamPart(ws, item, status));
  });
  if (!teamsFolded) for (const machine of headings.values()) list.append(headingOf(machine));
  spaces.append(list);

  const footer = h("div", { class: "sidebar-footer" });
  const toggle = h("button", { class: "icon-button", title: tr("window.hide_sidebar") }, iconElement(ICONS.sidebar));
  on(toggle, "click", () => hooks.toggleSidebar());
  footer.append(toggle);
  if (cfg.mouse_capture) {
    const menu = h("button", { class: "icon-button", title: tr("window.menu") }, iconElement(ICONS.more));
    on(menu, "click", (event) => {
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      hooks.openGlobalMenu(rect.left, rect.bottom);
    });
    footer.append(menu);
  }

  const resize = h("div", { class: "sidebar-resize" });
  on(resize, "mousedown", (event) => startWidthDrag(event));

  const agentsFolded = collapsedKeys.has("section:agents");
  const agents = cfg.sidebar.agents.show ? [h("div", { class: "sidebar-section-divider" }), agentSection(agentsFolded)] : [];
  if (agents.length > 0) {
    const split = store.ui.sidebar_section_split ?? 0.5;
    if (!teamsFolded && !agentsFolded) {
      spaces.style.flexGrow = String(split);
      agents[1]!.style.flexGrow = String(1 - split);
      on(agents[0]!, "mousedown", (event) => startSplitDrag(event));
    }
    spaces.classList.toggle("folded", teamsFolded);
    agents[1]!.classList.toggle("folded", agentsFolded);
  }
  patch(sidebar, [h("div", { class: "titlebar-spacer" }), searchButton(), ...screenButtons(), spaces, ...agents, statusBox(), footer, resize]);
  sidebar.className = "expanded";
  sidebar.style.width = sidebarWidth(sidebarColumns());
  const focused = sidebar.querySelector<HTMLElement>(".workspace-item.selected, .workspace-item.focused");
  const focusedId = focused?.dataset.workspaceId ?? null;
  if (focusedId !== shownWorkspace) focused?.scrollIntoView({ block: "nearest" });
  shownWorkspace = focusedId;
}

function renderCollapsed(): void {
  const style = store.config.ui.status_indicators;
  const top = h("div", { class: "collapsed-workspaces" });
  store.teamWorkspaces().forEach((ws, i) => {
    const selected = store.mode === "navigate" && store.navigateWorkspaceIndex === i;
    const row = h("div", { class: `collapsed-row${store.isViewWorkspace(ws.workspace_id) ? " focused" : ""}${selected ? " selected" : ""}`, dataset: { workspaceId: ws.workspace_id }, title: workLine(ws) ? `${teamName(ws)} · ${workLine(ws)!.text}` : teamName(ws) }, h("span", { class: "collapsed-number" }, String(i + 1)), statusElement(statusOf(ws), style));
    on(row, "click", () => void bridge.request("workspace.focus", { workspace_id: ws.workspace_id }));
    top.append(teamPart(ws, row, statusOf(ws)));
  });
  const toggle = h("button", { class: "icon-button", title: tr("window.show_sidebar") }, iconElement(ICONS.sidebar));
  on(toggle, "click", () => hooks.toggleSidebar());
  const agents = h("div", { class: "collapsed-agents" });
  store.orderedAgents().forEach(({ pane, workspace, tab }, i) => {
    const row = h("div", { class: `collapsed-row${pane.pane_id === store.focusedPaneId() ? " focused" : ""}`, dataset: { paneId: pane.pane_id }, title: `${teamName(workspace)} · ${store.tabName(tab)}` }, h("span", { class: "collapsed-number" }, String(i + 1)), statusElement(pane.agent_status, style));
    on(row, "click", () => void focusPane(pane.pane_id));
    agents.append(row);
  });
  const below = store.config.ui.sidebar.agents.show ? [h("div", { class: "sidebar-section-divider" }), agents] : [];
  patch(sidebar, [h("div", { class: "titlebar-spacer" }), searchButton(), ...screenButtons(), top, ...below, statusBox(), h("div", { class: "sidebar-footer" }, toggle)]);
  sidebar.className = "collapsed";
  shownWorkspace = null;
  sidebar.style.width = "";
}

export function renderSidebar(): void {
  if (!store.snapshot || !store.configPayload) return;
  drawSidebar();
  placeStatuses();
  steadyPart("sidebar", "", sidebar, () => ({ collapsed: store.ui.sidebar_collapsed ?? false, screen: store.screen }));
}

function drawSidebar(): void {
  const collapsed = store.ui.sidebar_collapsed ?? false;
  if (document.body.classList.contains("mobile")) {
    sidebar.replaceChildren();
    shownWorkspace = null;
    sidebar.className = "hidden";
    sidebar.style.width = "0";
    return;
  }
  if (collapsed && store.config.ui.sidebar_collapsed_mode === "hidden") {
    sidebar.replaceChildren();
    shownWorkspace = null;
    sidebar.className = "hidden";
    sidebar.style.width = "0";
    return;
  }
  if (collapsed) renderCollapsed();
  else renderExpanded();
}
