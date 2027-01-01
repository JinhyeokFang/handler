import { agentChoices } from "@handler/shared/agent-names";
import { osName, type OsName } from "@handler/shared/os-name";
import { tr } from "@handler/shared/i18n";
import type { PluginConfigKey } from "@handler/shared";
import { LANGUAGES } from "../language.js";
import { pluginConfigRows } from "../plugin-host.js";
import { PERMISSION_MODES } from "./catalog.js";

export interface HandlerItem {
  section: string;
  key: string;
  label: string;
  help?: string;
  kind: "bool" | "enum" | "number" | "text" | "folder" | "folders";
  values?: [string, string][];
  min?: number;
  max?: number;
  integer?: boolean;
  placeholder?: string;
  nullable?: boolean;
  restart?: boolean;
  only?: OsName[];
  emptyFrom?: string;
}

export interface HandlerGroup {
  title: string;
  items: HandlerItem[];
}

const CORNERS: [string, string][] = [
  ["top-left", tr("settings.top_left")],
  ["top-center", tr("settings.top_center")],
  ["top-right", tr("settings.top_right")],
  ["bottom-left", tr("settings.bottom_left")],
  ["bottom-center", tr("settings.bottom_center")],
  ["bottom-right", tr("settings.bottom_right")],
];

const WEIGHTS: [string, string][] = ["normal", "bold", "100", "200", "300", "400", "500", "600", "700", "800", "900"].map((value) => [value, value === "normal" ? tr("settings.regular") : value === "bold" ? tr("settings.bold") : value]);

export const HANDLER_GROUPS: HandlerGroup[] = [
  {
    title: tr("settings.language"),
    items: [{ section: "ui", key: "language", label: tr("settings.app_language"), help: tr("settings.app_language_help"), kind: "enum", values: [["auto", tr("settings.follow_macos_language")], ...LANGUAGES.map(({ tag, name }): [string, string] => [tag, name])] }],
  },
  {
    title: tr("settings.font"),
    items: [
      { section: "ui", key: "font_family", label: tr("settings.terminal_font"), help: tr("settings.leave_empty_to_use_the_default_2"), kind: "text", placeholder: "D2CodingLigature Nerd Font Mono" },
      { section: "ui", key: "font_size", label: tr("settings.terminal_text_size"), kind: "number", min: 6, max: 72, integer: true },
      { section: "ui", key: "font_weight", label: tr("settings.weight"), kind: "enum", values: WEIGHTS },
      { section: "ui", key: "font_weight_bold", label: tr("settings.bold_text_weight"), kind: "enum", values: WEIGHTS },
      { section: "ui", key: "line_height", label: tr("settings.line_height"), help: tr("settings.from_1_to_3"), kind: "number", min: 1, max: 3 },
      { section: "ui", key: "letter_spacing", label: tr("settings.letter_spacing_px"), help: tr("settings.from_5_to_20"), kind: "number", min: -5, max: 20 },
      { section: "ui", key: "font_ligatures", label: tr("settings.ligatures"), help: tr("settings.joins_characters_such_as"), kind: "bool" },
    ],
  },
  {
    title: tr("settings.sidebar"),
    items: [
      { section: "ui", key: "status_indicators", label: tr("settings.status_display"), kind: "enum", values: [["dots", tr("settings.colored_dots")], ["symbols", tr("settings.different_shapes")]] },
      { section: "ui.sidebar.agents", key: "show", label: tr("settings.show_the_agent_list_in_the"), kind: "bool" },
      { section: "ui", key: "agent_panel_sort", label: tr("settings.agent_order"), kind: "enum", values: [["spaces", tr("settings.workspace_order")], ["priority", tr("settings.most_urgent_first")]] },
      { section: "ui", key: "sidebar_start_collapsed", label: tr("settings.start_collapsed"), kind: "bool", restart: true },
      { section: "ui", key: "sidebar_collapsed_mode", label: tr("settings.when_collapsed"), kind: "enum", values: [["compact", tr("settings.keep_a_narrow_strip")], ["hidden", tr("settings.hide")]] },
    ],
  },
  {
    title: tr("settings.tabs_and_panes"),
    items: [
      { section: "ui", key: "new_pane_kind", label: tr("settings.when_opening_something_new"), help: tr("settings.applies_to_new_tabs_split_panes"), kind: "enum", values: [["ask", tr("settings.ask_every_time")], ["terminal", tr("settings.always_a_terminal")], ["agent", tr("settings.always_default_agent")], ["claude", tr("settings.always_claude")]] },
      { section: "agents", key: "default", label: tr("settings.default_agent"), help: tr("settings.default_agent_help"), kind: "enum", values: [] },
      { section: "session", key: "new_agent_permission_mode", label: tr("settings.permission_mode_for_new_claude_panes"), help: tr("settings.duplicated_sessions_and_conversations_you_contin"), kind: "enum", values: [...PERMISSION_MODES, ["inherit", tr("settings.same_as_claude_code_settings")]] },
      { section: "session", key: "todo_tools", label: tr("settings.claude_to_do_tools"), help: tr("settings.lets_claude_keep_a_to_do"), kind: "bool" },
      { section: "session", key: "remote_control", label: tr("settings.turn_on_remote_control_for_new"), help: tr("settings.opens_panes_ready_to_continue_from"), kind: "bool" },
      { section: "session", key: "summarize_workspaces", label: tr("settings.summarize_workspaces"), help: tr("settings.summarize_workspaces_help"), kind: "bool" },
      { section: "ui", key: "confirm_close", label: tr("settings.ask_before_closing"), kind: "bool" },
      { section: "ui", key: "prompt_new_tab_name", label: tr("settings.ask_for_a_name_for_new"), kind: "bool" },
      { section: "ui", key: "prompt_new_workspace_name", label: tr("settings.ask_for_a_name_for_new_2"), kind: "bool" },
      { section: "ui", key: "tab_bar_position", label: tr("settings.tab_bar_position"), kind: "enum", values: [["top", tr("settings.top")], ["bottom", tr("settings.bottom")]] },
      { section: "ui", key: "hide_tab_bar_when_single_tab", label: tr("settings.hide_the_tab_bar_when_theres"), kind: "bool" },
      { section: "ui", key: "dim_inactive_panes", label: tr("settings.dim_panes_that_arent_selected"), kind: "bool" },
      { section: "ui", key: "pane_borders", label: tr("settings.pane_borders"), kind: "enum", values: [["auto", tr("settings.only_when_split")], ["always", tr("settings.always")], ["off", tr("settings.none")]] },
      { section: "ui", key: "pane_gaps", label: tr("settings.gaps_between_panes"), kind: "bool" },
      { section: "ui", key: "pane_scrollbars", label: tr("settings.scroll_bar"), kind: "bool" },
      { section: "ui", key: "window_title", label: tr("settings.window_title"), help: tr("settings.hostname_and_workspace_are_replaced_with"), kind: "text" },
    ],
  },
  {
    title: tr("settings.terminal"),
    items: [
      { section: "terminal", key: "option_as_alt", label: tr("settings.option_key"), help: tr("settings.choose_whether_option_types_special_characters"), kind: "enum", values: [["off", tr("settings.type_characters")], ["on", "Alt"], ["left", tr("settings.left_option_is_alt")], ["right", tr("settings.right_option_is_alt")]], only: ["macos"] },
      { section: "ui", key: "copy_on_select", label: tr("settings.copy_on_select"), kind: "bool" },
      { section: "ui", key: "mouse_scroll_lines", label: tr("settings.lines_per_scroll_step"), kind: "number", min: 1, max: 100, integer: true },
      { section: "terminal", key: "default_shell", label: tr("settings.shell"), help: tr("settings.leave_empty_to_use_your_login"), kind: "text", placeholder: { macos: "/bin/zsh", linux: "/bin/bash", windows: "pwsh.exe" }[osName] },
      { section: "terminal", key: "shell_mode", label: tr("settings.how_to_start_the_shell"), help: tr("settings.applies_to_panes_you_open_from"), kind: "enum", values: [["auto", tr("settings.automatic")], ["login", tr("settings.login_shell")], ["non_login", tr("settings.non_login_shell")]], only: ["macos", "linux"] },
      { section: "terminal", key: "new_cwd", label: tr("settings.folder_for_new_panes"), help: tr("settings.follow_means_the_current_panes_folder"), kind: "text", placeholder: "follow" },
      { section: "advanced", key: "scrollback_limit_bytes", label: tr("settings.scrollback_to_keep_bytes"), help: tr("settings.applies_to_panes_you_open_from"), kind: "number", min: 1, integer: true },
      { section: "experimental", key: "switch_ascii_input_source_in_prefix", label: tr("settings.switch_to_english_input_for_shortcuts"), help: tr("settings.pressing_the_prefix_key_switches_a"), kind: "bool", only: ["macos"] },
    ],
  },
  {
    title: tr("settings.notifications_and_sound"),
    items: [
      { section: "ui.toast", key: "delivery", label: tr("settings.show_notifications_in"), kind: "enum", values: [["off", tr("settings.dont_show")], ["handler", tr("settings.handler")], ["terminal", tr("settings.terminal")], ["system", tr("settings.macos_notifications")]] },
      { section: "ui.toast", key: "delay_seconds", label: tr("settings.notification_delay_seconds"), kind: "number", min: 0, integer: true },
      { section: "ui.toast", key: "child_finished", label: tr("settings.notify_even_while_sessions_are_sharing"), help: tr("settings.when_off_handler_only_logs_it"), kind: "bool" },
      { section: "ui.toast.handler", key: "position", label: tr("settings.position_of_notifications_in_handler"), kind: "enum", values: CORNERS },
      { section: "ui.toast.clipboard", key: "enabled", label: tr("settings.notify_when_something_is_copied"), kind: "bool" },
      { section: "ui.toast.clipboard", key: "position", label: tr("settings.position_of_copy_notifications"), kind: "enum", values: CORNERS },
      { section: "ui.sound", key: "enabled", label: tr("settings.sound"), help: tr("settings.plays_a_sound_when_the_status"), kind: "bool" },
      { section: "ui.sound", key: "done_path", label: tr("settings.sound_file_for_finished_work"), help: tr("settings.leave_empty_to_use_the_default_3"), kind: "text", nullable: true, placeholder: tr("settings.default_sound") },
      { section: "ui.sound", key: "request_path", label: tr("settings.sound_file_for_waiting_on_an"), help: tr("settings.leave_empty_to_use_the_default_3"), kind: "text", nullable: true, placeholder: tr("settings.default_sound") },
    ],
  },
  {
    title: tr("settings.usage_limits"),
    items: [
      { section: "session", key: "continue_team_after_limit", label: tr("settings.continue_team_sessions_when_the_limit"), help: tr("settings.when_the_limit_resets_the_lead"), kind: "bool" },
      { section: "session", key: "limit_continue_gap_seconds", label: tr("settings.seconds_between_panes"), help: tr("settings.if_several_panes_stopped_they_continue"), kind: "number", min: 0, integer: true },
    ],
  },
  {
    title: tr("settings.folders"),
    items: [
      { section: "folders", key: "screenshots", label: tr("settings.screenshots_folder"), help: tr("settings.shown_in_the_dashboards_library_you"), kind: "folder" },
      { section: "folders", key: "rules", label: tr("settings.rule_folders"), help: tr("settings.rule_folders_help"), kind: "folders" },
    ],
  },
  {
    title: tr("settings.tickets_and_prs"),
    items: [
      { section: "links", key: "ticket_pattern", label: tr("settings.ticket_number_pattern"), help: tr("settings.a_regular_expression_that_finds_ticket"), kind: "text", placeholder: "[A-Z]+-\\d+" },
      { section: "links", key: "ticket_url", label: tr("settings.ticket_url"), help: tr("settings.id_is_replaced_with_the_ticket"), kind: "text", placeholder: "https://example.com/issue/{id}" },
      { section: "links", key: "pull_url", label: tr("settings.pr_url"), help: tr("settings.repo_and_number_are_replaced_with"), kind: "text", placeholder: "https://github.com/example/{repo}/pull/{number}" },
    ],
  },
  {
    title: tr("settings.name"),
    items: [
      { section: "user", key: "name", label: tr("settings.your_name"), help: tr("settings.leave_empty_to_use_your_git"), kind: "text" },
    ],
  },
  {
    title: tr("settings.when_handler_reopens"),
    items: [
      { section: "session", key: "resume_agents_on_restore", label: tr("settings.reopen_claude_panes"), kind: "bool", restart: true },
      { section: "session", key: "continue_interrupted_on_restore", label: tr("settings.continue_interrupted_answers"), help: tr("settings.panes_that_closed_while_claude_was"), kind: "bool", restart: true },
      { section: "session", key: "keep_agents_alive", label: tr("settings.restart_claude_after_a_crash"), help: tr("settings.restarts_the_same_conversation_after_2"), kind: "bool", restart: true },
      { section: "experimental", key: "pane_history", label: tr("settings.restore_terminal_scrollback"), kind: "bool", restart: true },
    ],
  },
];

export const KEY_LABELS: Record<string, string> = {
  prefix: tr("settings.prefix_key"),
  help: tr("settings.keyboard_shortcuts"),
  settings: tr("settings.settings"),
  new_workspace: tr("settings.new_workspace"),
  new_worktree: tr("settings.new_worktree"),
  open_worktree: tr("settings.open_worktree"),
  remove_worktree: tr("settings.delete_worktree_folder"),
  rename_workspace: tr("settings.rename_workspace"),
  close_workspace: tr("settings.close_workspace"),
  workspace_picker: tr("settings.browse_workspaces"),
  goto: tr("settings.go_to_window"),
  dashboard: tr("settings.dashboard"),
  navigate_workspace_up: tr("settings.browse_workspace_above"),
  navigate_workspace_down: tr("settings.browse_workspace_below"),
  navigate_pane_left: tr("settings.browse_pane_to_the_left"),
  navigate_pane_down: tr("settings.browse_pane_below"),
  navigate_pane_up: tr("settings.browse_pane_above"),
  navigate_pane_right: tr("settings.browse_pane_to_the_right"),
  detach: tr("settings.close_window_only"),
  reload_config: tr("settings.reload_settings"),
  open_notification_target: tr("settings.go_to_the_pane_that_notified"),
  previous_workspace: tr("settings.previous_workspace"),
  next_workspace: tr("settings.next_workspace"),
  previous_agent: tr("settings.previous_agent"),
  next_agent: tr("settings.next_agent"),
  next_waiting: tr("settings.go_to_a_pane_waiting_for"),
  focus_agent: tr("settings.select_agent_by_number"),
  remote_image_paste: tr("settings.paste_image_into_a_remote_pane"),
  new_tab: tr("settings.new_tab"),
  rename_tab: tr("settings.rename_tab"),
  previous_tab: tr("settings.previous_tab"),
  next_tab: tr("settings.next_tab"),
  move_tab_previous: tr("settings.move_tab_left"),
  move_tab_next: tr("settings.move_tab_right"),
  switch_tab: tr("settings.select_tab_by_number"),
  switch_workspace: tr("settings.select_workspace_by_number"),
  close_tab: tr("settings.close_tab"),
  reopen_tab: tr("settings.reopen_closed_tab"),
  rename_pane: tr("settings.rename_pane"),
  edit_scrollback: tr("settings.open_past_output_in_an_editor"),
  clear_pane: tr("settings.clear_pane"),
  copy_mode: tr("settings.copy_mode"),
  focus_pane_left: tr("settings.go_to_the_pane_on_the"),
  focus_pane_down: tr("settings.go_to_the_pane_below"),
  focus_pane_up: tr("settings.go_to_the_pane_above"),
  focus_pane_right: tr("settings.go_to_the_pane_on_the_2"),
  swap_pane_left: tr("settings.swap_with_the_pane_on_the"),
  swap_pane_down: tr("settings.swap_with_the_pane_below"),
  swap_pane_up: tr("settings.swap_with_the_pane_above"),
  swap_pane_right: tr("settings.swap_with_the_pane_on_the_2"),
  cycle_pane_next: tr("settings.next_pane"),
  cycle_pane_previous: tr("settings.previous_pane"),
  last_pane: tr("settings.last_used_pane"),
  split_vertical: tr("settings.split_right"),
  split_horizontal: tr("settings.split_down"),
  close_pane: tr("settings.close_pane"),
  clone_session: tr("settings.duplicate_session"),
  clone_session_right: tr("settings.duplicate_session_pane_on_the_right"),
  clone_session_down: tr("settings.duplicate_session_pane_below"),
  clone_session_tab: tr("settings.duplicate_session_new_tab"),
  zoom: tr("settings.zoom_pane"),
  resize_mode: tr("settings.resize_mode"),
  resize_pane_left: tr("settings.resize_pane_left"),
  resize_pane_down: tr("settings.resize_pane_down"),
  resize_pane_up: tr("settings.resize_pane_up"),
  resize_pane_right: tr("settings.resize_pane_right"),
  toggle_sidebar: tr("settings.show_or_hide_the_sidebar"),
  toggle_side: tr("settings.show_or_hide_the_side_panel"),
  side_files: tr("settings.side_panel_file"),
  side_folder: tr("settings.side_panel_folder"),
  side_changes: tr("settings.side_panel_changes"),
  side_console: tr("settings.side_panel_console"),
  side_tasks: tr("settings.side_panel_tasks"),
  side_next_view: tr("settings.side_panel_next_view"),
  side_previous_view: tr("settings.side_panel_previous_view"),
};

const PLUGIN_KINDS = { text: "text", pattern: "text", bool: "bool", int: "number", texts: "folders" } as const;

function pluginItem(row: PluginConfigKey): HandlerItem | null {
  const kind = row.type === "text" && row.folder ? "folder" : row.type === "texts" && !row.folder ? null : (PLUGIN_KINDS as Partial<Record<string, HandlerItem["kind"]>>)[row.type];
  if (!kind) return null;
  return { section: row.section, key: row.key, label: row.title!, help: row.description ?? undefined, kind, emptyFrom: row.empty_from ?? undefined, ...(kind === "number" ? { min: row.min ?? 0, integer: true } : {}) };
}

export function handlerGroups(): HandlerGroup[] {
  const groups = HANDLER_GROUPS.map((group) => ({ ...group, items: group.items.filter(({ only }) => !only || only.includes(osName)).map((item) => (item.section === "agents" && item.key === "default" ? { ...item, values: agentChoices() } : item)) }));
  const added = new Map<string, HandlerItem[]>();
  const after = new Map<string, HandlerItem[]>();
  const renamed = new Map<string, string>();
  for (const { plugin, row } of pluginConfigRows()) {
    const item = pluginItem(row);
    const title = row.group ?? plugin;
    const place = row.after ? after : added;
    if (item) place.set(title, [...(place.get(title) ?? []), item]);
    if (item && row.group_title) renamed.set(title, row.group_title);
  }
  for (const [title, items] of added) {
    const group = groups.find((known) => known.title === title);
    if (group) group.items.unshift(...items);
    else groups.push({ title, items });
  }
  for (const [title, items] of after) {
    const group = groups.find((known) => known.title === title);
    if (group) group.items.push(...items);
    else groups.push({ title, items });
  }
  return groups.map((group) => ({ ...group, title: renamed.get(group.title) ?? group.title }));
}
