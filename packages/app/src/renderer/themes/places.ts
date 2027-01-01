export interface PartPlace {
  at: string;
  on?: string;
  hover?: string;
}

export const PARTS: Record<string, PartPlace> = {
  sidebar: { at: "#sidebar" },
  menu_item: { at: ".sidebar-dashboard, .st-nav-item", on: ".sidebar-dashboard.active, .st-nav-item.active" },
  menu_search: { at: ".sidebar-search" },
  team: { at: ".workspace-item, .agent-item, .collapsed-row", on: ".workspace-item.focused, .workspace-item.selected, .agent-item.focused, .collapsed-row.focused, .collapsed-row.selected" },
  tabs: { at: "#tabs" },
  tab: { at: ".tab-item, .side-tab, .dash-tab, .ag-question-tab", on: ".tab-item.focused, .side-tab.on, .dash-tab.active, .ag-question-tab.selected" },
  pane: { at: "#panes .pane, .peek-frame" },
  pane_title: { at: ".pane-title, .side-bar, .plugin-page-head, .dash-header" },
  terminal: { at: ".pane-terminal" },
  button: {
    at: ".dialog-button, .dash-button:not(.danger), .st-button:not(.danger), .hx-button, .pl-button, .plugin-button, .sched-button, .ag-manage-button, .ag-todos-button, .ag-edit-buttons button, .ag-exited button, .ag-limit button, .ag-queued-now, .ag-block-copy, .ag-viewer-open, .ag-viewer-close, .clone-place, .tab-scroll, .tab-part, .mobile-button, .browser-chrome, .dash-need-reply, .ag-to-bottom, .terminal-bottom",
  },
  button_main: {
    at: ".dialog-button.primary, .dash-button.primary, .st-button.primary, .hx-button.hx-primary, .pl-button.primary, .sched-button.primary, .ag-manage-button.primary, .ag-edit-buttons .ag-edit-send, .ag-question-next, .ag-to-bottom.fresh, .terminal-bottom.fresh",
  },
  button_danger: { at: ".dash-button.danger, .st-button.danger, .ag-force" },
  icon_button: { at: ".icon-button, .ag-attach, .ag-todos-icon, .ag-msg-actions button", on: ".tab-side.on" },
  input: { at: ".text-field:not(.overlay-search .text-field), .st-input, .st-select, .st-textarea, .st-search, .hx-search, .hx-textarea, .dash-search, .overlay-search, .ag-other-input, .ag-todos-input, .ag-edit-input, .browser-address, .live-area, .live-fields" },
  switch: { at: ".st-switch", on: ".st-switch.on" },
  switch_knob: { at: ".st-switch-knob" },
  badge: { at: ".sidebar-dashboard-count, .section-count, .tab-badge, .st-badge, .goto-current, .search-badge, .ag-todos-badge, .hx-chip, .team-number, .tab-status-item" },
  key: { at: "kbd:not(.st-keycap kbd), .ag-key, .hx-key, .st-keycap, .launcher-key" },
  bubble_me: { at: ".ag-user, .ag-queued" },
  bubble_ai: { at: '[data-part="chat.message"].ag-text' },
  chat_note: { at: ".ag-day, .ag-incoming, .ag-meta, .ag-interrupted, .ag-sent, .ag-activity:not(:empty, :has(.ag-todos-live))" },
  time: { at: ".ag-text > .ag-time, .ag-user > .ag-time" },
  tool: { at: '[data-part="chat.message"]:is(.ag-tool, .ag-thinking, .ag-local)' },
  code: { at: ".ag-md pre, .ag-diff, .hx-markdown pre, .st-pre, .st-diff, .dash-file-body pre, .sched-log, .ag-dialog-command, .ag-plan-body" },
  inline_code: { at: ".ag-md code:not(pre code), .hx-markdown code:not(pre code)" },
  composer: { at: ".ag-composer" },
  send: { at: ".ag-send" },
  chat_header: { at: ".ag-footer" },
  todo: { at: ".ag-todos, .ag-todos-live, .side-tasks .tk-plan" },
  notice: { at: ".ag-system, .st-note, .pl-notice, .hx-edit-notice" },
  page: { at: ".dash-page" },
  settings: { at: ".st-main" },
  settings_menu: { at: ".st-nav" },
  settings_item: { at: ".st-nav-item", on: ".st-nav-item.active" },
  footer: { at: ".st-bottom, .overlay-footer, .search-footer, .hx-footer, .pl-footer" },
  card: { at: ".st-card, .hx-card, .dash-needs .dash-card, .dash-team, .task-folders, .clone-quote, .say-list, .st-empty" },
  waiting: { at: ".dash-needs .dash-card" },
  row: {
    at: ".dash-row, .st-row, .hx-row, .search-row, .search-line, .launcher-row, .goto-row, .help-row, .sched-row, .pl-row, .task-folder, .menu-row, .ag-sent-row, .search-chip, .dash-segment, .st-seg-item, .ag-completion-row",
    on: ".dash-row.selected, .hx-row.hx-selected, .search-row.selected, .launcher-row.selected, .goto-row.selected, .pl-row.selected, .task-folder.selected, .ag-sent-row.selected, .search-chip.active, .dash-segment.active, .st-seg-item.on, .ag-completion-row.selected",
  },
  menu: { at: ".launcher, .menu, .ag-completion, .ag-select-menu, .ag-footer-more, .ag-sent-list, .live-links" },
  dialog: { at: ".dialog, .overlay-panel, .popup-frame, .sched-panel, .ag-viewer, .hx-overlay-box, .ag-dialog" },
  search: { at: ".search-panel" },
  toast: { at: ".toast, .ag-toast, #diagnostic, #modebar" },
  bar: { at: ".hx-bar-track, .ag-meter" },
  bar_fill: { at: ".hx-bar-fill, .ag-meter-fill" },
  table: { at: ".hx-table, .ag-md table, .hx-markdown table" },
};

export const PLACES: Record<string, string> = {
  sidebar: "#sidebar",
  tabs: "#tabs",
  chat: ".ag-transcript",
  dashboard: "#dash-view",
  settings: "#set-view",
  search: ".search-panel",
  side: ".side-root",
  start: "#panes:not(:has(.pane))",
};

export const HEADINGS = "h1, h2, h3, .dialog-title, .overlay-title, .ag-dialog-title, .toast-title, .clone-title, .launcher-title";
export const TITLES = ".dialog-title, .overlay-title, .ag-dialog-title, .dash-heading, .clone-title, .launcher-title";
export const NOTE_BOXES = ".ag-day, .ag-incoming, .ag-meta, .ag-interrupted, .ag-activity:not(:empty, :has(.ag-todos-live))";
