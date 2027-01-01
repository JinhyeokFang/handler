import { osName } from "@handler/shared/os-name";
import { agentDisplayName } from "@handler/shared/agent-names";
import { tr } from "@handler/shared/i18n";
import type { PaneInfo, PopupInfo } from "@handler/shared";
import { focusPane, runAction } from "./actions.js";
import { bridge } from "./bridge.js";
import { contextMenu, h, layerOfKind, promptDialog, pushLayer, showToast, textField, type Layer } from "./layers.js";
import { formatCombo, keyMatches, keyText, workingLabels, type Binding } from "./keys.js";
import { createPluginView, namedActions, resolveActionId, type PluginView } from "./plugin-host.js";
import { measureCell } from "./panes/terminal.js";
import { shownStatus, STATUS_LABEL, type ShownStatus } from "./dashboard-model.js";
import { waitingText } from "./panes/agent/limits.js";
import { rendererFor, renderers } from "./panes-view.js";
import { on, patch } from "./patch.js";
import { store } from "./store.js";
import { isFar, isHere, rememberPopup } from "./origin.js";
import { teamName } from "./team-name.js";
import { errorText, shortenHome } from "./kit/call.js";
import { ICONS, iconElement, statusElement } from "./icons.js";

function bindingLabel(bindings: Binding[] | undefined): string {
  return workingLabels(store.keymap!, bindings ?? []).join(" / ");
}

function indexedLabel(list: { binding: Binding; index: number }[] | undefined): string {
  if (!list) return "";
  const parts: string[] = [];
  let i = 0;
  while (i < list.length) {
    const run = list.slice(i, i + 9);
    const prefix = run[0]?.binding.label.endsWith("1") ? run[0].binding.label.slice(0, -1) : null;
    if (run.length === 9 && prefix !== null && run.every((r, k) => r.binding.label === `${prefix}${k + 1}`)) {
      parts.push(`${prefix}1..9`);
      i += 9;
    } else {
      parts.push(list[i]!.binding.label);
      i++;
    }
  }
  return parts.join(" / ");
}

function commandRows(): [string, string][] {
  const titles = new Map(namedActions().map(({ id, title }) => [id, title]));
  const rows = new Map<string, { title: string; bindings: Binding[] }>();
  store.keymap!.commands.forEach(({ command, bindings }, index) => {
    const id = command.type === "plugin_action" ? resolveActionId(command.command) : `${index}`;
    const known = rows.get(id);
    if (known) known.bindings.push(...bindings);
    else rows.set(id, { title: titles.get(id) ?? command.description ?? command.command, bindings: [...bindings] });
  });
  return [...rows.values()].map(({ title, bindings }) => [bindingLabel(bindings), title]);
}

function helpGroups(): [string, [string, string][]][] {
  const km = store.keymap!;
  const own = (mac: string, other = mac.replaceAll("cmd+", "ctrl+")) => (osName === "macos" ? mac : other);
  const a = (name: string) => bindingLabel(km.actions.get(name));
  const nav = (name: string) => bindingLabel(km.navigate.get(name));
  const groups: [string, [string, string][]][] = [
    [
      tr("keys.general"),
      [
        [km.prefixes.map(formatCombo).join(" / "), tr("keys.prefix_key")],
        ["shift shift", tr("keys.search")],
        [a("help"), tr("keys.keyboard_shortcuts")],
        [[own("cmd+,"), a("settings")].filter(Boolean).join(" / "), tr("keys.settings")],
        [own("cmd+n", "ctrl+shift+n"), tr("keys.new_window")],
        [own("cmd+`"), tr("keys.next_window")],
        [own("cmd+= / cmd+-"), tr("keys.zoom_in_out")],
        [a("detach"), tr("keys.close_window_only")],
        [a("reload_config"), tr("keys.reload_settings")],
        [a("open_notification_target"), tr("keys.go_to_the_pane_that_notified")],
      ],
    ],
    [
      tr("keys.browse"),
      [
        ["esc", tr("keys.exit")],
        [`${nav("navigate_workspace_up")} / ${nav("navigate_workspace_down")}`, tr("keys.select_a_workspace")],
        [`${nav("navigate_pane_left")} / ${nav("navigate_pane_down")} / ${nav("navigate_pane_up")} / ${nav("navigate_pane_right")} / left / right`, tr("keys.move_between_panes")],
        ["tab / shift+tab", tr("keys.next_pane")],
        ["enter", tr("keys.open_workspace")],
        ["1..9", tr("keys.select_workspace_by_number")],
      ],
    ],
    [
      tr("keys.workspaces_and_tabs"),
      [
        [a("workspace_picker"), tr("keys.browse_workspaces")],
        [a("goto"), tr("keys.go_to_window")],
        [a("dashboard"), tr("keys.dashboard")],
        [a("new_workspace"), tr("keys.new_workspace")],
        [a("new_worktree"), tr("keys.new_worktree")],
        [a("open_worktree"), tr("keys.open_worktree")],
        [a("remove_worktree"), tr("keys.delete_worktree_folder")],
        [a("rename_workspace"), tr("keys.rename_workspace")],
        [a("close_workspace"), tr("keys.close_workspace")],
        [a("previous_workspace"), tr("keys.previous_workspace")],
        [a("next_workspace"), tr("keys.next_workspace")],
        [indexedLabel(km.indexed.get("switch_workspace")), tr("keys.select_workspace_by_number")],
        [a("previous_agent"), tr("keys.previous_agent")],
        [a("next_agent"), tr("keys.next_agent")],
        [a("next_waiting"), tr("keys.go_to_a_pane_waiting_for")],
        [indexedLabel(km.indexed.get("focus_agent")), tr("keys.select_agent_by_number")],
        [a("new_tab"), tr("keys.new_tab")],
        [a("rename_tab"), tr("keys.rename_tab")],
        [a("previous_tab"), tr("keys.previous_tab")],
        [a("next_tab"), tr("keys.next_tab")],
        [a("move_tab_previous"), tr("keys.move_tab_left")],
        [a("move_tab_next"), tr("keys.move_tab_right")],
        [indexedLabel(km.indexed.get("switch_tab")), tr("keys.select_tab_by_number")],
        [a("close_tab"), tr("keys.close_tab")],
        [a("reopen_tab"), tr("keys.reopen_closed_tab")],
      ],
    ],
    [
      tr("keys.terminal"),
      [
        [own("cmd+f", "ctrl+shift+f"), tr("keys.find_in_output")],
        [own("cmd+alt+up / cmd+alt+down", "ctrl+shift+up / ctrl+shift+down"), tr("keys.go_to_previous_next_command")],
        [own("cmd+alt+c", "ctrl+alt+shift+c"), tr("keys.copy_command_output")],
        [own("cmd+a", "ctrl+shift+a"), tr("keys.select_all")],
      ],
    ],
    [
      tr("keys.folder_and_editor"),
      [
        [own("cmd+f / cmd+alt+f"), tr("keys.find_replace")],
        ["ctrl+g", tr("keys.go_to_line_number")],
        ["alt+up / alt+down", tr("keys.move_line")],
        ["shift+alt+up / shift+alt+down", tr("keys.copy_line")],
        [own("cmd+shift+k"), tr("keys.delete_line")],
        [own("cmd+/"), tr("keys.add_or_remove_a_comment")],
        ["n / shift+r", tr("keys.folder_new_file_rename")],
        [own("cmd+backspace"), tr("keys.folder_move_to_trash")],
        ["shift+r / shift+z", tr("keys.changes_revert_this_part_undo")],
        ["enter", tr("keys.changes_open_in_the_folder_view")],
      ],
    ],
    [
      tr("keys.panes"),
      [
        [a("split_vertical"), tr("keys.split_right")],
        [a("split_horizontal"), tr("keys.split_down")],
        [a("close_pane"), tr("keys.close_pane")],
        [a("clone_session"), tr("keys.duplicate_session")],
        [a("clone_session_right"), tr("keys.duplicate_session_right")],
        [a("clone_session_down"), tr("keys.duplicate_session_down")],
        [a("clone_session_tab"), tr("keys.duplicate_session_new_tab")],
        [a("rename_pane"), tr("keys.rename_pane")],
        [a("edit_scrollback"), tr("keys.open_past_output_in_an_editor")],
        [a("clear_pane"), tr("keys.clear_pane")],
        [a("copy_mode"), tr("keys.copy_mode")],
        [a("zoom"), tr("keys.zoom_pane")],
        [a("resize_mode"), tr("keys.resize_mode")],
        [a("resize_pane_left"), tr("keys.resize_pane_left")],
        [a("resize_pane_down"), tr("keys.resize_pane_down")],
        [a("resize_pane_up"), tr("keys.resize_pane_up")],
        [a("resize_pane_right"), tr("keys.resize_pane_right")],
        [a("toggle_sidebar"), tr("keys.show_or_hide_the_sidebar")],
        [a("focus_pane_left"), tr("keys.go_to_the_pane_on_the")],
        [a("focus_pane_down"), tr("keys.go_to_the_pane_below")],
        [a("focus_pane_up"), tr("keys.go_to_the_pane_above")],
        [a("focus_pane_right"), tr("keys.go_to_the_pane_on_the_2")],
        [a("swap_pane_left"), tr("keys.swap_with_the_pane_on_the")],
        [a("swap_pane_down"), tr("keys.swap_with_the_pane_below")],
        [a("swap_pane_up"), tr("keys.swap_with_the_pane_above")],
        [a("swap_pane_right"), tr("keys.swap_with_the_pane_on_the_2")],
        [a("cycle_pane_next"), tr("keys.next_pane")],
        [a("cycle_pane_previous"), tr("keys.previous_pane")],
        [a("last_pane"), tr("keys.last_used_pane")],
      ],
    ],
    [
      tr("keys.side_panel"),
      [
        [a("toggle_side"), tr("keys.show_or_hide_the_side_panel")],
        [a("side_files"), tr("keys.file")],
        [a("side_folder"), tr("keys.folder")],
        [a("side_changes"), tr("keys.changes")],
        [a("side_console"), tr("keys.console")],
        [a("side_tasks"), tr("keys.tasks")],
        [a("side_next_view"), tr("keys.next_view")],
        [a("side_previous_view"), tr("keys.previous_view")],
        ["up / down / enter", tr("keys.tasks_select_expand")],
        ["a", tr("keys.tasks_this_tab_all_sessions")],
        ["q", tr("keys.close_the_side_panel_except_console")],
      ],
    ],
  ];
  groups.push([tr("keys.commands"), commandRows()]);
  return groups.map(([title, rows]) => [title, rows.filter(([keys]) => keys !== "")]);
}

export function openHelp(): void {
  if (layerOfKind("help")) return;
  let query = "";
  let searching = false;
  const field = textField("");
  field.element.classList.add("overlay-search-input");
  const list = h("div", { class: "help-list" });
  const search = h("div", { class: "overlay-search" });
  const footer = h("div", { class: "overlay-footer" });
  const paint = () => {
    list.replaceChildren();
    const q = query.toLowerCase();
    let any = false;
    for (const [group, entries] of helpGroups()) {
      const rows = q ? entries.filter(([k, l]) => keyMatches(k, q) || l.toLowerCase().includes(q)) : entries;
      if (rows.length === 0) continue;
      any = true;
      list.append(h("div", { class: "help-group" }, group));
      for (const [key, label] of rows) list.append(h("div", { class: "help-row" }, h("span", { class: "help-key" }, keyText(key)), h("span", { class: "help-label" }, label)));
    }
    if (any && !q) list.append(h("div", { class: "help-empty" }, tr("keys.set_keys_for_actions_not_listed")));
    if (!any) list.append(h("div", { class: "help-empty" }, tr("keys.no_results")));
    if (!searching || !field.element.isConnected) search.replaceChildren(iconElement(ICONS.search, "icon search-icon"), searching ? field.element : h("span", { class: "muted" }, query ? query : tr("keys.find_by_name_or_key")));
    footer.textContent = searching ? tr("keys.to_scroll_esc_to_end_search") : tr("keys.to_search_to_scroll_esc_to");
  };
  field.element.addEventListener("input", () => {
    query = field.value();
    paint();
  });
  const panel = h("div", { class: "overlay-panel help-panel" }, h("div", { class: "overlay-title help-title" }, tr("keys.keyboard_shortcuts"), h("button", { class: "icon-button", type: "button", title: tr("keys.close_esc"), "aria-label": tr("keys.close"), onclick: () => layer.close() }, iconElement(ICONS.close))), search, h("div", { class: "overlay-rule" }), list, footer);
  paint();
  const layer: Layer = pushLayer({
    element: panel,
    kind: "help",
    handleKey(event) {
      if (searching) {
        if (event.key === "Escape") {
          searching = false;
          paint();
          return true;
        }
        if (event.key === "Enter") {
          searching = false;
          paint();
          return true;
        }
        if (event.key === "ArrowDown") list.scrollBy({ top: 20 });
        if (event.key === "ArrowUp") list.scrollBy({ top: -20 });
        return false;
      }
      if (event.key === "/") {
        searching = true;
        paint();
        requestAnimationFrame(() => field.element.focus());
        return true;
      }
      if (event.key === "Escape" || event.key === "Enter") {
        if (query && event.key === "Escape") {
          query = "";
          field.element.value = "";
          paint();
          return true;
        }
        layer.close();
        return true;
      }
      const line = 20;
      if (event.key === "j" || event.key === "ArrowDown") list.scrollBy({ top: line });
      else if (event.key === "k" || event.key === "ArrowUp") list.scrollBy({ top: -line });
      else if (event.key === "PageDown") list.scrollBy({ top: list.clientHeight });
      else if (event.key === "PageUp") list.scrollBy({ top: -list.clientHeight });
      return true;
    },
  });
}

type GotoFilter = "blocked" | "working" | "idle" | "done" | null;

interface GotoRow {
  kind: "workspace" | "pane";
  workspaceId: string;
  paneId?: string;
  label: string;
  note?: string;
  status?: ShownStatus;
  agent?: string | null;
  current?: boolean;
  detail: string;
  meta: string;
}

function paneTitle(pane: PaneInfo): string | null {
  const title = pane.terminal_title_stripped ?? pane.terminal_title ?? null;
  return title === "Claude Code" ? null : title;
}

function paneLabel(pane: PaneInfo): string {
  const tab = store.tab(pane.tab_id);
  const named = tab && tab.label !== String(tab.number) ? tab.label : null;
  return pane.label ?? named ?? paneTitle(pane) ?? (pane.agent ? agentDisplayName(pane.agent) : (pane.foreground_program ?? tr("keys.terminal")));
}

function paneNote(pane: PaneInfo): string {
  const note = pane.agent_limit ? waitingText(pane.agent_limit) : pane.agent_gist ?? paneTitle(pane) ?? "";
  return note === paneLabel(pane) ? "" : note;
}

export function openGoto(): void {
  if (layerOfKind("goto")) return;
  let query = "";
  let filter: GotoFilter = null;
  let searching = false;
  let selected: string | null = store.focusedPaneId();
  const field = textField("");
  const searchLine = h("div", { class: "overlay-search" });
  const total = h("span", { class: "goto-count" });
  const list = h("div", { class: "goto-list" });
  const detail = h("div", { class: "goto-detail" });
  const meta = h("div", { class: "goto-meta" });
  const footer = h("div", { class: "overlay-footer" });
  const rows = (): GotoRow[] => {
    const out: GotoRow[] = [];
    const q = query.toLowerCase();
    for (const ws of store.teamWorkspaces()) {
      const panes = (store.snapshot?.panes ?? [])
        .filter((p) => p.workspace_id === ws.workspace_id && !p.popup_id)
        .sort((a, b) => (store.snapshot?.tabs ?? []).findIndex((t) => t.tab_id === a.tab_id) - (store.snapshot?.tabs ?? []).findIndex((t) => t.tab_id === b.tab_id));
      const matched = panes.filter((p) => {
        if (filter && shownStatus(p) !== filter) return false;
        if (!q) return true;
        const hay = [paneLabel(p), p.agent ?? "", teamName(ws), store.tab(p.tab_id)?.label ?? "", p.cwd ?? ""].join(" ").toLowerCase();
        return q.split(/\s+/).every((word) => hay.includes(word));
      });
      if (matched.length === 0) continue;
      out.push({ kind: "workspace", workspaceId: ws.workspace_id, label: teamName(ws), detail: shortenHome(store.workspaceCwd(ws.workspace_id) ?? ""), meta: tr("keys.pane", { count: panes.length }) });
      for (const p of matched) {
        const tab = store.tab(p.tab_id);
        out.push({
          kind: "pane",
          workspaceId: ws.workspace_id,
          paneId: p.pane_id,
          label: paneLabel(p),
          note: paneNote(p),
          status: shownStatus(p),
          agent: p.display_agent ?? p.agent ?? null,
          current: p.pane_id === store.focusedPaneId(),
          detail: `${teamName(ws)} / ${store.tabName(tab)} / ${p.pane_id}`,
          meta: shortenHome(p.foreground_cwd ?? p.cwd ?? ""),
        });
      }
    }
    return out;
  };
  const selectedIndex = (list: GotoRow[]) => {
    const i = list.findIndex((r) => (r.kind === "pane" ? r.paneId : r.workspaceId) === selected);
    return i < 0 ? 0 : i;
  };
  const paint = () => {
    const all = rows();
    const index = selectedIndex(all);
    const count = all.filter((r) => r.kind === "pane").length;
    total.textContent = tr("keys.pane", { count });
    if (!searching || !field.element.isConnected) searchLine.replaceChildren(iconElement(ICONS.search, "icon search-icon"), searching ? field.element : h("span", { class: "muted" }, filter ? tr("keys.only_panes", { status: STATUS_LABEL[filter] }) : query ? query : tr("keys.find_a_pane")), total);
    const lines = all.map((row, i) => {
      const isPane = row.kind === "pane";
      const nextIsPane = all[i + 1]?.kind === "pane";
      const el = h("div", { class: `goto-row${i === index ? " selected" : ""}${isPane ? "" : " workspace"}`, dataset: { key: `${row.kind}:${isPane ? row.paneId : row.workspaceId}` } });
      if (isPane) {
        void nextIsPane;
        el.append(statusElement(row.status!, store.config.ui.status_indicators), iconElement(row.agent ? ICONS.sparkle : ICONS.terminal, "icon goto-kind"), h("span", { class: "goto-label" }, row.label));
        if (row.current) el.append(h("span", { class: "goto-current", title: tr("keys.current_pane") }, tr("keys.now")));
        el.append(h("span", { class: "goto-note" }, row.note ?? ""), h("span", { class: "goto-state" }, row.agent ? STATUS_LABEL[row.status!] : tr("keys.terminal")));
      } else {
        el.append(iconElement(ICONS.folder, "icon goto-kind"), h("span", { class: "goto-label" }, row.label));
      }
      on(el, "click", () => {
        if (selected === (isPane ? row.paneId : row.workspaceId)) open(row);
        else {
          selected = isPane ? row.paneId! : row.workspaceId;
          paint();
        }
      });
      return el;
    });
    patch(list, lines.length > 0 ? lines : [h("div", { class: "goto-empty" }, tr("keys.no_results"))]);
    const current = all[index];
    detail.textContent = current ? current.detail : "";
    meta.textContent = current ? current.meta : "";
    footer.textContent = searching ? tr("keys.to_select_enter_to_open_esc") : tr("keys.to_select_for_workspaces_to_search");
    list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  };
  const open = (row: GotoRow | undefined) => {
    if (!row) return;
    layer.close();
    if (row.kind === "pane") void focusPane(row.paneId!);
    else void bridge.request("workspace.focus", { workspace_id: row.workspaceId });
  };
  const move = (d: number) => {
    const all = rows();
    if (all.length === 0) return;
    const i = (selectedIndex(all) + d + all.length) % all.length;
    const row = all[i]!;
    selected = row.kind === "pane" ? row.paneId! : row.workspaceId;
    paint();
  };
  const jumpWorkspace = (d: number) => {
    const all = rows();
    const heads = all.map((r, i) => [r, i] as const).filter(([r]) => r.kind === "workspace");
    if (heads.length === 0) return;
    const cur = selectedIndex(all);
    let target = d > 0 ? heads.find(([, i]) => i > cur) : [...heads].reverse().find(([, i]) => i < cur);
    if (!target) target = d > 0 ? heads[0] : heads[heads.length - 1];
    const [, i] = target!;
    const row = all[i + 1]?.kind === "pane" ? all[i + 1]! : all[i]!;
    selected = row.kind === "pane" ? row.paneId! : row.workspaceId;
    paint();
  };
  field.element.addEventListener("input", () => {
    query = field.value();
    const all = rows();
    const first = all.find((r) => r.kind === "pane");
    if (first) selected = first.paneId!;
    paint();
  });
  const panel = h("div", { class: "overlay-panel goto-panel" }, h("div", { class: "overlay-title" }, tr("keys.go_to")), searchLine, h("div", { class: "overlay-rule" }), list, detail, meta, footer);
  paint();
  const layer: Layer = pushLayer({
    element: panel,
    kind: "goto",
    handleKey(event) {
      if (searching) {
        if (event.key === "Escape") {
          searching = false;
          paint();
          return true;
        }
        if (event.key === "Enter") {
          open(rows()[selectedIndex(rows())]);
          return true;
        }
        if (event.key === "ArrowDown" || (event.ctrlKey && event.code === "KeyN")) move(1);
        else if (event.key === "ArrowUp" || (event.ctrlKey && event.code === "KeyP")) move(-1);
        else return false;
        return true;
      }
      switch (event.key) {
        case "Escape":
          if (query || filter) {
            query = "";
            filter = null;
            field.element.value = "";
            paint();
          } else layer.close();
          break;
        case "Enter":
          open(rows()[selectedIndex(rows())]);
          break;
        case "ArrowDown":
        case "j":
          move(1);
          break;
        case "ArrowUp":
        case "k":
          move(-1);
          break;
        case "ArrowRight":
        case "l":
          jumpWorkspace(1);
          break;
        case "ArrowLeft":
        case "h":
          jumpWorkspace(-1);
          break;
        case "/":
          searching = true;
          filter = null;
          paint();
          requestAnimationFrame(() => field.element.focus());
          break;
        case "b":
          filter = "blocked";
          paint();
          break;
        case "w":
          filter = "working";
          paint();
          break;
        case "i":
          filter = "idle";
          paint();
          break;
        case "d":
          filter = "done";
          paint();
          break;
        case "a":
          filter = null;
          paint();
          break;
      }
      return true;
    },
  });
}

function worktreeRequest(method: string, params: Record<string, unknown>, failure: string): Promise<unknown> {
  return bridge.request(method, params).catch((error: unknown) => {
    const text = errorText(error);
    showToast({ title: failure, body: /inside a Git work tree|not a git repository/i.test(text) ? tr("keys.this_workspaces_folder_isnt_a_git") : text, position: store.config.ui.toast.handler.position, kind: "request", durationMs: 8000 });
    return null;
  });
}

export function openWorktree(kind: "new" | "open" | "remove", workspaceId?: string): void {
  const ws = workspaceId ? store.workspace(workspaceId) : store.focusedWorkspace();
  if (!ws) return;
  if (kind === "new") {
    promptDialog(tr("keys.new_worktree"), "", (value) => void worktreeRequest("worktree.create", { workspace_id: ws.workspace_id, branch: value.trim() || null, focus: true }, tr("keys.couldnt_create_the_worktree")), { submitLabel: tr("keys.create"), placeholder: tr("keys.branch_name_leave_empty_to_choose") });
    return;
  }
  if (kind === "remove") {
    const info = (ws as unknown as { worktree?: { checkout_path?: string } }).worktree;
    promptDialog(tr("keys.delete_worktree_folder"), "", () => void worktreeRequest("worktree.remove", { workspace_id: ws.workspace_id }, tr("keys.couldnt_delete_the_worktree_folder")), {
      submitLabel: tr("keys.delete"),
      placeholder: info?.checkout_path ?? ws.label,
    });
    return;
  }
  void worktreeRequest("worktree.list", { workspace_id: ws.workspace_id }, tr("keys.couldnt_read_the_list_of_worktrees")).then((result) => {
    if (!result) return;
    const worktrees = ((result as { worktrees?: { path?: string; checkout_path?: string; branch?: string | null }[] }).worktrees ?? []).filter((w) => w.path ?? w.checkout_path);
    const rect = document.body.getBoundingClientRect();
    contextMenu(
      rect.width / 2 - 120,
      rect.height / 3,
      worktrees.length === 0
        ? [{ label: tr("keys.no_worktrees"), disabled: true }]
        : worktrees.map((w) => ({ label: w.branch ?? w.path ?? w.checkout_path ?? "", action: () => void worktreeRequest("worktree.open", { workspace_id: ws.workspace_id, path: w.path ?? w.checkout_path, focus: true }, tr("keys.couldnt_open_the_worktree")) })),
    );
  });
}

export function openGlobalMenu(x: number, y: number): void {
  contextMenu(x, y, [
    { label: tr("keys.settings"), action: () => runAction("settings") },
    { label: tr("keys.keyboard_shortcuts"), action: () => runAction("help") },
    { label: tr("keys.reload_settings"), action: () => runAction("reload_config") },
    { label: tr("keys.close_window_only"), action: () => runAction("detach") },
  ]);
}

const POPUP_MIN_COLS = 6;
const POPUP_MIN_ROWS = 4;
const TERMINAL_EDGE = { top: 4, right: 17, bottom: 3, left: 6 };
let popupLayer: Layer | null = null;
let popupInfo: PopupInfo | null = null;
let popupView: PluginView | null = null;

export interface PopupState {
  popup: PopupInfo;
  here?: boolean;
  saved: unknown;
}

function popupSize(value: number | string | null, total: number, cell: number, fallback: number): number {
  if (value === null || value === undefined) return Math.round(total * fallback);
  if (typeof value === "string" && value.endsWith("%")) return Math.round((total * Number(value.slice(0, -1))) / 100);
  return Math.min(total, Number(value) * cell);
}

export function showPopup(popup: PopupInfo, saved: unknown = null): void {
  closePopupLayer();
  popupInfo = popup;
  const frame = h("div", { class: "popup-frame" });
  const place = () => {
    const paneArea = document.getElementById("panes")!.getBoundingClientRect();
    const cell = measureCell();
    const width = Math.min(paneArea.width, Math.max(POPUP_MIN_COLS * cell.width, popupSize(popup.width, paneArea.width, cell.width, 0.5)));
    const height = Math.min(paneArea.height, Math.max(POPUP_MIN_ROWS * cell.height, popupSize(popup.height, paneArea.height, cell.height, 0.5)));
    if (popup.pane_id) {
      const inset = [cell.height - TERMINAL_EDGE.top, 2 * cell.width - TERMINAL_EDGE.right, cell.height - TERMINAL_EDGE.bottom, cell.width - TERMINAL_EDGE.left];
      frame.style.setProperty("--popup-inset", inset.map((side) => `${Math.max(0, side)}px`).join(" "));
    }
    Object.assign(frame.style, {
      position: "fixed",
      left: `${paneArea.left + Math.round((paneArea.width - width) / 2)}px`,
      top: `${paneArea.top + Math.round((paneArea.height - height) / 2)}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
  };
  place();
  let focus = () => {};
  let dispose = () => {};
  let handleKey: (event: KeyboardEvent) => boolean = () => false;
  if (popup.plugin) {
    const view = createPluginView(popup.plugin, { paneId: null, popupId: popup.popup_id }, () => void bridge.request("popup.close", { for_pane_id: isFar(popup.popup_id) ? popup.popup_id : "here" }).catch(() => closePopupLayer(popup.popup_id)), saved);
    popupView = view;
    frame.append(view.element);
    focus = () => view.focus();
    dispose = () => view.dispose();
    handleKey = (event) => view.handleKey?.(event) ?? false;
    requestAnimationFrame(() => view.layout?.());
  } else if (popup.pane_id) {
    const renderer = rendererFor(popup.pane_id, "terminal");
    frame.append(renderer.element);
    focus = () => renderer.focus();
    requestAnimationFrame(() => {
      renderer.layout();
      renderer.focus();
    });
    dispose = () => {
      const r = renderers.get(popup.pane_id!);
      if (r) document.getElementById("holder")!.appendChild(r.element);
    };
  }
  const onResize = () => {
    place();
    requestAnimationFrame(() => renderers.get(popup.pane_id ?? "")?.layout());
  };
  popupLayer = pushLayer({
    element: frame,
    kind: "popup",
    dismissOnBackdrop: false,
    carried: popupView?.save !== undefined,
    onClose: () => {
      window.removeEventListener("resize", onResize);
      dispose();
      popupLayer = null;
      popupInfo = null;
      popupView = null;
    },
    handleKey,
  });
  popupLayer.element.classList.add("popup-backdrop");
  window.addEventListener("resize", onResize);
  requestAnimationFrame(focus);
}

export function closePopupLayer(popupId?: string): void {
  if (!popupLayer) return;
  if (popupId && popupInfo && popupInfo.popup_id !== popupId) return;
  popupLayer.close();
}

export function popupState(): PopupState | null | undefined {
  if (popupInfo?.pane_id) return undefined;
  return popupInfo && { popup: popupInfo, here: isHere(popupInfo.popup_id), saved: popupView?.save?.() ?? null };
}

export function restorePopup(state: PopupState | null | undefined): void {
  if (state === undefined || JSON.stringify(state) === JSON.stringify(popupState())) return;
  if (state && state.here !== false) rememberPopup(state.popup);
  if (state) showPopup(state.popup, state.saved);
  else closePopupLayer();
}

export function popupPaneId(): string | null {
  return popupInfo?.pane_id ?? null;
}

let peekLayer: Layer | null = null;

export function peekPane(paneId: string): void {
  peekLayer?.close();
  const info = store.pane(paneId);
  if (!info) return;
  const renderer = rendererFor(paneId, info.kind);
  const tab = store.tab(info.tab_id);
  const ws = store.workspace(info.workspace_id);
  const close = h("button", { class: "icon-button", title: tr("keys.close_esc") }, iconElement(ICONS.close));
  const open = h("button", { class: "peek-open" }, tr("keys.go_to_pane"));
  const frame = h(
    "div",
    { class: "peek-frame" },
    h("div", { class: "peek-header" }, h("span", { class: "peek-title" }, [ws?.label, store.tabName(tab), info.label ?? info.display_agent ?? info.agent].filter(Boolean).join(" · ")), open, close),
    h("div", { class: "peek-body" }, renderer.element),
  );
  const restore = () => {
    const current = renderers.get(paneId);
    if (current && frame.contains(current.element)) document.getElementById("holder")!.appendChild(current.element);
  };
  peekLayer = pushLayer({
    element: frame,
    kind: "peek",
    onClose: () => {
      restore();
      peekLayer = null;
      window.dispatchEvent(new Event("handler:peek-closed"));
    },
    handleKey: (event) => {
      if (event.key === "Escape") {
        peekLayer?.close();
        return true;
      }
      return false;
    },
  });
  peekLayer.element.classList.add("peek-backdrop");
  close.addEventListener("click", () => peekLayer?.close());
  open.addEventListener("click", () => {
    peekLayer?.close();
    void focusPane(paneId);
  });
  if (info.kind === "agent" || (!renderer.element.querySelector(".xterm") && !renderer.element.childElementCount)) requestAnimationFrame(() => renderer.layout());
}
