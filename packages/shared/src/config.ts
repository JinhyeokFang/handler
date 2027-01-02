import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { readEnv } from "./env.js";
import { resolveKeymap } from "./keymap.js";
import { currentConfig, herdrConfigSection } from "./herdr-names.js";
import { osName } from "./os-name.js";
import { configDir, worktreeHome } from "./paths.js";

export type BindingValue = string | string[];
export type ToastDelivery = "off" | "handler" | "terminal" | "system";
export type ToastCorner = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";
export type SoundAgentSetting = "default" | "on" | "off";
export type OptionAsAlt = "off" | "on" | "left" | "right";

export interface CommandKeybindConfig {
  key: BindingValue;
  type: "shell" | "pane" | "popup" | "plugin_action";
  command: string;
  description: string | null;
  width: number | string | null;
  height: number | string | null;
}

export type TabBarRightEntry =
  | { type: "zoom" }
  | { type: "hostname" }
  | { type: "datetime"; format: string }
  | { type: "text"; text: string }
  | { type: "command"; command: string; interval_seconds: number; timeout_seconds: number };

export type ThemeColors = Partial<Record<ThemeToken, string>>;

export const THEME_TOKENS = [
  "accent",
  "panel_bg",
  "sidebar_bg",
  "active_row_bg",
  "selection_bg",
  "surface0",
  "surface1",
  "surface_dim",
  "overlay0",
  "overlay1",
  "text",
  "subtext0",
  "mauve",
  "green",
  "yellow",
  "red",
  "blue",
  "teal",
  "peach",
] as const;
export type ThemeToken = (typeof THEME_TOKENS)[number];

export const SOUND_AGENTS = [
  "pi",
  "claude",
  "codex",
  "gemini",
  "cursor",
  "devin",
  "agy",
  "cline",
  "open_code",
  "github_copilot",
  "kimi",
  "kiro",
  "droid",
  "amp",
  "grok",
  "hermes",
  "kilo",
  "qodercli",
  "qwen",
  "letta",
  "maki",
  "muse",
] as const;

export const NEW_AGENT_PERMISSION_MODES = ["auto", "default", "acceptEdits", "plan", "dontAsk", "bypassPermissions", "inherit"] as const;
export type NewAgentPermissionMode = (typeof NEW_AGENT_PERMISSION_MODES)[number];

export interface HandlerConfig {
  onboarding: boolean | null;
  theme: {
    name: string | null;
    auto_switch: boolean;
    dark_name: string | null;
    light_name: string | null;
    custom: (ThemeColors & { light?: ThemeColors; dark?: ThemeColors }) | null;
    use: string[];
    night: string[] | null;
    night_from: string;
    night_until: string;
  };
  terminal: {
    default_shell: string;
    shell_mode: "auto" | "login" | "non_login";
    new_cwd: string;
    kitty_graphics: boolean | null;
    shared_memory_images: boolean;
    option_as_alt: OptionAsAlt;
  };
  agents: { default: string };
  session: { resume_agents_on_restore: boolean; continue_interrupted_on_restore: boolean; continue_team_after_limit: boolean; limit_continue_gap_seconds: number; keep_agents_alive: boolean; startup_per_agent_delay_ms: number; new_agent_permission_mode: NewAgentPermissionMode; todo_tools: boolean; remote_control: boolean; summarize_workspaces: boolean };
  server: { allow_unelevated_clients: boolean; headless_cols: number; headless_rows: number };
  update: { channel: "stable" | "preview"; version_check: boolean; manifest_check: boolean; manifest_catalog: string; releases: string };
  keys: Record<string, unknown> & { command: CommandKeybindConfig[]; indexed: { tabs: string; workspaces: string; agents: string } };
  ui: {
    language: string;
    sidebar_width: number;
    sidebar_min_width: number;
    sidebar_max_width: number;
    sidebar_start_collapsed: boolean;
    sidebar_collapsed_mode: "compact" | "hidden";
    mobile_width_threshold: number;
    mouse_capture: boolean;
    copy_on_select: boolean;
    host_cursor: "auto" | "native" | "drawn";
    right_click_passthrough_modifier: string;
    redraw_on_focus_gained: boolean;
    mouse_scroll_lines: number;
    confirm_close: boolean;
    prompt_new_tab_name: boolean;
    prompt_new_workspace_name: boolean;
    pane_borders: "auto" | "always" | "off";
    pane_outer_borders: boolean;
    pane_scrollbars: boolean;
    pane_gaps: boolean;
    show_agent_labels_on_pane_borders: boolean;
    hide_tab_bar_when_single_tab: boolean;
    tab_bar_position: "top" | "bottom";
    tab_bar_right: TabBarRightEntry[];
    tab_bar_right_separator: string;
    window_title: string;
    agent_panel_sort: "spaces" | "priority";
    agent_helpers: "show" | "folded";
    status_indicators: "dots" | "symbols";
    font_size: number;
    font_family: string;
    font_weight: string;
    font_weight_bold: string;
    line_height: number;
    letter_spacing: number;
    font_ligatures: boolean;
    dim_inactive_panes: boolean;
    new_pane_kind: "ask" | "terminal" | "agent" | "claude";
    sidebar: {
      agents: { show: boolean; row_gap: number; rows: SidebarToken[][]; rows_by_agent: Record<string, SidebarToken[][]> };
      spaces: { row_gap: number; rows: SidebarToken[][] };
    };
    accent: string;
    toast: {
      delivery: ToastDelivery;
      delay_seconds: number;
      child_finished: boolean;
      handler: { position: ToastCorner };
      clipboard: { enabled: boolean; position: ToastCorner };
    };
    sound: {
      enabled: boolean;
      path: string | null;
      done_path: string | null;
      request_path: string | null;
      agents: Record<string, SoundAgentSetting>;
    };
  };
  worktrees: { directory: string };
  advanced: { scrollback_limit_bytes: number };
  experimental: {
    allow_nested: boolean;
    kitty_graphics: boolean | null;
    pane_history: boolean;
    reveal_hidden_cursor_for_cjk_ime: boolean;
    cjk_ime_agents: string[];
    cjk_ime_cursor_shape: "block" | "steady_block" | "underline" | "steady_underline" | "bar" | "steady_bar";
    switch_ascii_input_source_in_prefix: boolean;
  };
  remote: { manage_ssh_config: boolean };
  user: { name: string };
  links: { ticket_pattern: string; ticket_url: string; pull_url: string };
  folders: { screenshots: string; rules: string[] };
  plugins: Record<string, Record<string, unknown>>;
}

const KEYS_WITHOUT_COMMAND: Record<string, BindingValue> = {
  next_waiting: "ctrl+shift+j",
  switch_workspace: "alt+1..9",
  reopen_tab: "ctrl+shift+t",
  clone_session: "prefix+shift+c",
  side_next_view: "ctrl+shift+]",
  side_previous_view: "ctrl+shift+[",
};

export const DEFAULT_KEYS: Record<string, BindingValue> = {
  prefix: "ctrl+b",
  help: "prefix+?",
  settings: "prefix+s",
  new_workspace: "prefix+shift+n",
  new_worktree: "prefix+shift+g",
  open_worktree: "",
  remove_worktree: "",
  rename_workspace: "prefix+shift+w",
  close_workspace: "prefix+shift+d",
  workspace_picker: "prefix+w",
  goto: "prefix+g",
  dashboard: "prefix+0",
  navigate_workspace_up: "up",
  navigate_workspace_down: "down",
  navigate_pane_left: "h",
  navigate_pane_down: "j",
  navigate_pane_up: "k",
  navigate_pane_right: "l",
  detach: "prefix+q",
  reload_config: "prefix+shift+r",
  open_notification_target: "prefix+o",
  previous_workspace: "",
  next_workspace: "",
  previous_agent: "",
  next_agent: "",
  next_waiting: "cmd+shift+j",
  focus_agent: "",
  remote_image_paste: "ctrl+v",
  new_tab: "prefix+c",
  rename_tab: "prefix+shift+t",
  previous_tab: "prefix+p",
  next_tab: "prefix+n",
  move_tab_previous: "",
  move_tab_next: "",
  switch_tab: "prefix+1..9",
  switch_workspace: "cmd+1..9",
  close_tab: "prefix+shift+x",
  reopen_tab: "cmd+shift+t",
  rename_pane: "prefix+shift+p",
  edit_scrollback: "prefix+e",
  clear_pane: "",
  copy_mode: "prefix+[",
  focus_pane_left: "prefix+h",
  focus_pane_down: "prefix+j",
  focus_pane_up: "prefix+k",
  focus_pane_right: "prefix+l",
  swap_pane_left: "prefix+shift+h",
  swap_pane_down: "prefix+shift+j",
  swap_pane_up: "prefix+shift+k",
  swap_pane_right: "prefix+shift+l",
  cycle_pane_next: "prefix+tab",
  cycle_pane_previous: "prefix+shift+tab",
  last_pane: "",
  split_vertical: "prefix+v",
  split_horizontal: "prefix+minus",
  close_pane: "prefix+x",
  clone_session: ["prefix+shift+c", "cmd+shift+c"],
  clone_session_right: "",
  clone_session_down: "",
  clone_session_tab: "",
  zoom: "prefix+z",
  resize_mode: "prefix+r",
  resize_pane_left: "",
  resize_pane_down: "",
  resize_pane_up: "",
  resize_pane_right: "",
  toggle_sidebar: "prefix+b",
  toggle_side: "prefix+y",
  side_files: "ctrl+1",
  side_folder: "ctrl+2",
  side_changes: "ctrl+3",
  side_console: "ctrl+4",
  side_tasks: "ctrl+5",
  side_next_view: "cmd+shift+]",
  side_previous_view: "cmd+shift+[",
  ...(osName === "macos" ? {} : KEYS_WITHOUT_COMMAND),
};

export function defaultConfig(): HandlerConfig {
  return {
    onboarding: null,
    theme: { name: null, auto_switch: false, dark_name: null, light_name: null, custom: null, use: [], night: null, night_from: "19:00", night_until: "07:00" },
    terminal: { default_shell: "", shell_mode: "auto", new_cwd: "follow", kitty_graphics: null, shared_memory_images: false, option_as_alt: "off" },
    agents: { default: "claude" },
    session: { resume_agents_on_restore: true, continue_interrupted_on_restore: true, continue_team_after_limit: false, limit_continue_gap_seconds: 60, keep_agents_alive: false, startup_per_agent_delay_ms: 100, new_agent_permission_mode: "inherit", todo_tools: true, remote_control: false, summarize_workspaces: false },
    server: { allow_unelevated_clients: false, headless_cols: 120, headless_rows: 40 },
    update: { channel: "stable", version_check: true, manifest_check: true, manifest_catalog: "", releases: "" },
    keys: { ...structuredClone(DEFAULT_KEYS), command: [], indexed: { tabs: "", workspaces: "", agents: "" } },
    ui: {
      language: "auto",
      sidebar_width: 26,
      sidebar_min_width: 18,
      sidebar_max_width: 36,
      sidebar_start_collapsed: false,
      sidebar_collapsed_mode: "compact",
      mobile_width_threshold: 64,
      mouse_capture: true,
      copy_on_select: true,
      host_cursor: "auto",
      right_click_passthrough_modifier: "",
      redraw_on_focus_gained: true,
      mouse_scroll_lines: 3,
      confirm_close: true,
      prompt_new_tab_name: true,
      prompt_new_workspace_name: false,
      pane_borders: "auto",
      pane_outer_borders: true,
      pane_scrollbars: true,
      pane_gaps: true,
      show_agent_labels_on_pane_borders: false,
      hide_tab_bar_when_single_tab: false,
      tab_bar_position: "top",
      tab_bar_right: [],
      tab_bar_right_separator: " ",
      window_title: "{hostname}: {workspace}",
      agent_panel_sort: "spaces",
      agent_helpers: "show",
      status_indicators: "dots",
      font_size: 15,
      font_family: "",
      font_weight: "normal",
      font_weight_bold: "bold",
      line_height: 1,
      letter_spacing: 0,
      font_ligatures: true,
      dim_inactive_panes: true,
      new_pane_kind: "ask",
      sidebar: {
        agents: { show: true, row_gap: 0, rows: [["state_icon", "machine", "workspace", "tab"], ["agent"]], rows_by_agent: {} },
        spaces: { row_gap: 0, rows: [["state_icon", "workspace"], ["branch", "git_status"]] },
      },
      accent: "cyan",
      toast: {
        delivery: "off",
        delay_seconds: 1,
        child_finished: false,
        handler: { position: "bottom-right" },
        clipboard: { enabled: true, position: "bottom-center" },
      },
      sound: {
        enabled: true,
        path: null,
        done_path: null,
        request_path: null,
        agents: Object.fromEntries(SOUND_AGENTS.map((agent) => [agent, agent === "droid" ? "off" : "default"])) as Record<string, SoundAgentSetting>,
      },
    },
    worktrees: { directory: worktreeHome() },
    advanced: { scrollback_limit_bytes: 10_000_000 },
    experimental: {
      allow_nested: false,
      kitty_graphics: null,
      pane_history: false,
      reveal_hidden_cursor_for_cjk_ime: false,
      cjk_ime_agents: [],
      cjk_ime_cursor_shape: "steady_block",
      switch_ascii_input_source_in_prefix: false,
    },
    remote: { manage_ssh_config: true },
    user: { name: "" },
    links: { ticket_pattern: "", ticket_url: "", pull_url: "" },
    folders: { screenshots: "", rules: [] },
    plugins: {},
  };
}

export const PLUGIN_CONFIG_KEY_TYPES = ["text", "pattern", "texts", "text_table", "bool", "int"] as const;

export interface PluginConfigKey {
  section: string;
  key: string;
  type: (typeof PLUGIN_CONFIG_KEY_TYPES)[number] | "binding";
  default: unknown;
  pattern: string | null;
  min: number | null;
  title: string | null;
  description: string | null;
  group: string | null;
  folder: boolean;
  empty_from?: string | null;
  group_title?: string | null;
  after?: boolean;
}

export interface LoadedConfig {
  config: HandlerConfig;
  diagnostics: string[];
  path: string;
}

export function configPath(): string {
  return readEnv("CONFIG_PATH") || join(configDir(), "config.toml");
}

type Table = Record<string, unknown>;

class SectionError extends Error {}

const KNOWN_SECTIONS = ["onboarding", "theme", "terminal", "session", "agents", "server", "update", "keys", "ui", "worktrees", "advanced", "experimental", "remote", "user", "links", "folders"];

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function expectBool(path: string, value: unknown): boolean {
  if (typeof value !== "boolean") throw new SectionError(`${path}: invalid type: expected a boolean`);
  return value;
}

function expectInt(path: string, value: unknown, min = 0): number {
  if (typeof value !== "number" && typeof value !== "bigint") throw new SectionError(`${path}: invalid type: expected an integer`);
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw new SectionError(`${path}: invalid value: ${n}`);
  return n;
}

function expectString(path: string, value: unknown): string {
  if (typeof value !== "string") throw new SectionError(`${path}: invalid type: expected a string`);
  return value;
}

function expectStrings(path: string, value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new SectionError(`${path}: invalid type: expected a list of strings`);
  return (value as string[]).map((item) => item.trim()).filter(Boolean);
}

function expectStringTable(path: string, value: unknown): Record<string, string> {
  if (!isTable(value)) throw new SectionError(`${path}: invalid type: expected a table`);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expectString(`${path}.${key}`, item)]));
}

function expectPattern(path: string, value: unknown): string {
  const pattern = expectString(path, value).trim();
  try {
    new RegExp(pattern, "g");
  } catch (error) {
    throw new SectionError(`${path}: ${(error as Error).message}`);
  }
  return pattern;
}

function expectEnum<T extends string>(path: string, value: unknown, allowed: readonly T[]): T {
  const s = expectString(path, value);
  if (!allowed.includes(s as T)) throw new SectionError(`${path}: unknown variant \`${s}\`, expected one of ${allowed.map((a) => `\`${a}\``).join(", ")}`);
  return s as T;
}

function expectBinding(path: string, value: unknown): BindingValue {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value as string[];
  throw new SectionError(`${path}: invalid type: expected a string or an array of strings`);
}

export type SidebarTokenRule = { equals?: string; contains?: string; starts_with?: string; gt?: number; lt?: number; ignore_case?: boolean; fg?: string; bold?: boolean; dim?: boolean; hide?: boolean };
export type SidebarToken = string | { token: string; fg?: string; bold?: boolean; dim?: boolean; rules?: SidebarTokenRule[] };

const AGENT_TOKENS = ["state_icon", "state_text", "machine", "workspace", "tab", "pane", "agent", "terminal_title", "terminal_title_stripped"];
const SPACE_TOKENS = ["state_icon", "state_text", "workspace", "branch", "git_status"];
const RULE_CONDITIONS = ["equals", "contains", "starts_with", "gt", "lt"] as const;
const MAX_ROW_PARTS = 16;

function expectTokenStyle(path: string, value: Table): void {
  if (value.fg !== undefined && !(typeof value.fg === "string" && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.fg))) throw new SectionError(`${path}: sidebar token colors must be #RGB or #RRGGBB`);
  for (const key of ["bold", "dim"]) if (value[key] !== undefined) expectBool(`${path}.${key}`, value[key]);
}

function expectTokenRule(path: string, value: unknown): void {
  if (!isTable(value)) throw new SectionError(`${path}: invalid type: expected a table`);
  const unknown = Object.keys(value).find((key) => ![...RULE_CONDITIONS, "ignore_case", "fg", "bold", "dim", "hide"].includes(key));
  if (unknown) throw new SectionError(`${path}: unknown field \`${unknown}\``);
  const given = RULE_CONDITIONS.filter((key) => value[key] !== undefined);
  if (given.length !== 1) throw new SectionError(`${path}: sidebar rule requires exactly one of equals, contains, starts_with, gt, lt`);
  const numeric = given[0] === "gt" || given[0] === "lt";
  if (typeof value[given[0]!] !== (numeric ? "number" : "string")) throw new SectionError(`${path}.${given[0]}: invalid type: expected a ${numeric ? "number" : "string"}`);
  if (numeric && !Number.isFinite(value[given[0]!])) throw new SectionError(`${path}: sidebar numeric rule threshold must be finite`);
  if (numeric && value.ignore_case !== undefined) throw new SectionError(`${path}: ignore_case applies only to sidebar text conditions`);
  for (const key of ["ignore_case", "hide"]) if (value[key] !== undefined) expectBool(`${path}.${key}`, value[key]);
  expectTokenStyle(path, value);
}

function expectRows(path: string, value: unknown, names: string[]): SidebarToken[][] {
  if (!Array.isArray(value) || !value.every(Array.isArray)) throw new SectionError(`${path}: invalid type: expected a list of token rows`);
  if (value.length > MAX_ROW_PARTS) throw new SectionError(`${path}: sidebar layouts may contain at most ${MAX_ROW_PARTS} rows`);
  for (const row of value) {
    if (row.length > MAX_ROW_PARTS) throw new SectionError(`${path}: sidebar rows may contain at most ${MAX_ROW_PARTS} tokens`);
    for (const token of row as unknown[]) {
      const name = typeof token === "string" ? token : isTable(token) ? token.token : null;
      if (typeof name !== "string") throw new SectionError(`${path}: invalid type: expected a list of token rows`);
      if (!names.includes(name) && !/^\$[A-Za-z0-9_-]{1,32}$/.test(name)) throw new SectionError(`${path}: unknown sidebar token \`${name}\``);
      if (!isTable(token)) continue;
      expectTokenStyle(path, token);
      const rules = token.rules ?? [];
      if (!Array.isArray(rules)) throw new SectionError(`${path}.rules: invalid type: expected a list`);
      if (rules.length > MAX_ROW_PARTS) throw new SectionError(`${path}: sidebar tokens may contain at most ${MAX_ROW_PARTS} rules`);
      if (rules.length > 0 && (name === "state_icon" || name === "git_status")) throw new SectionError(`${path}: sidebar rules require a text-valued token`);
      for (const rule of rules) expectTokenRule(`${path}.rules`, rule);
    }
  }
  return value as SidebarToken[][];
}

function assign<T extends Table>(target: T, table: Table, path: string, readers: { [K in keyof T]?: (p: string, v: unknown) => T[K] }, unknown: string[]): void {
  for (const [key, value] of Object.entries(table)) {
    const reader = readers[key as keyof T];
    if (!reader) {
      unknown.push(`${path}.${key}`);
      continue;
    }
    target[key as keyof T] = reader(`${path}.${key}`, value);
  }
}

function themeColors(path: string, value: unknown, allowModes: boolean): ThemeColors & { light?: ThemeColors; dark?: ThemeColors } {
  if (!isTable(value)) throw new SectionError(`${path}: invalid type: expected a table`);
  const out: ThemeColors & { light?: ThemeColors; dark?: ThemeColors } = {};
  for (const [key, v] of Object.entries(value)) {
    if (allowModes && (key === "light" || key === "dark")) {
      out[key] = themeColors(`${path}.${key}`, v, false);
      continue;
    }
    if (!(THEME_TOKENS as readonly string[]).includes(key)) throw new SectionError(`${path}: unknown field \`${key}\``);
    out[key as ThemeToken] = expectString(`${path}.${key}`, v);
  }
  return out;
}

function themeIds(path: string, value: unknown): string[] {
  const ids = typeof value === "string" ? [value] : value;
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || id === "")) throw new SectionError(`${path}: invalid type: expected a list of theme names`);
  return ids as string[];
}

function clockTime(path: string, value: unknown): string {
  const text = expectString(path, value);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) throw new SectionError(`${path}: expected a time such as 19:00`);
  return text;
}

function readTheme(table: Table, current: HandlerConfig["theme"], unknown: string[]): HandlerConfig["theme"] {
  const out = { ...current, custom: current.custom };
  assign(out as unknown as Table, table, "theme", {
    name: expectString,
    auto_switch: expectBool,
    dark_name: expectString,
    light_name: expectString,
    custom: (p: string, v: unknown) => themeColors(p, v, true),
    use: themeIds,
    night: themeIds,
    night_from: clockTime,
    night_until: clockTime,
  }, unknown);
  return out;
}

function readTerminal(table: Table, current: HandlerConfig["terminal"], unknown: string[]): HandlerConfig["terminal"] {
  const out = { ...current };
  assign(out as unknown as Table, table, "terminal", {
    default_shell: expectString,
    shell_mode: (p: string, v: unknown) => expectEnum(p, v, ["auto", "login", "non_login"] as const),
    new_cwd: expectString,
    kitty_graphics: expectBool,
    shared_memory_images: expectBool,
    option_as_alt: (p: string, v: unknown) => expectEnum(p, v, ["off", "on", "left", "right"] as const),
  }, unknown);
  return out;
}

function readAgents(table: Table, current: HandlerConfig["agents"], unknown: string[]): HandlerConfig["agents"] {
  const out = { ...current };
  assign(out as unknown as Table, table, "agents", { default: (p: string, v: unknown) => expectString(p, v).trim() || current.default }, unknown);
  return out;
}

function readSession(table: Table, current: HandlerConfig["session"], unknown: string[]): HandlerConfig["session"] {
  const out = { ...current };
  assign(out as unknown as Table, table, "session", { resume_agents_on_restore: expectBool, continue_interrupted_on_restore: expectBool, continue_team_after_limit: expectBool, limit_continue_gap_seconds: expectInt, keep_agents_alive: expectBool, startup_per_agent_delay_ms: expectInt, new_agent_permission_mode: (p: string, v: unknown) => expectEnum(p, v, NEW_AGENT_PERMISSION_MODES), todo_tools: expectBool, remote_control: expectBool, summarize_workspaces: expectBool }, unknown);
  return out;
}

function readServer(table: Table, current: HandlerConfig["server"], unknown: string[]): HandlerConfig["server"] {
  const out = { ...current };
  assign(out as unknown as Table, table, "server", {
    allow_unelevated_clients: expectBool,
    headless_cols: (p: string, v: unknown) => expectInt(p, v, 1),
    headless_rows: (p: string, v: unknown) => expectInt(p, v, 1),
  }, unknown);
  return out;
}

function readUpdate(table: Table, current: HandlerConfig["update"], unknown: string[]): HandlerConfig["update"] {
  const out = { ...current };
  assign(out as unknown as Table, table, "update", {
    channel: (p: string, v: unknown) => expectEnum(p, v, ["stable", "preview"] as const),
    version_check: expectBool,
    manifest_check: expectBool,
    manifest_catalog: expectString,
    releases: expectString,
  }, unknown);
  return out;
}

function readCommand(path: string, value: unknown): CommandKeybindConfig {
  if (!isTable(value)) throw new SectionError(`${path}: invalid type: expected a table`);
  const size = (p: string, v: unknown) => {
    if (typeof v === "number" || typeof v === "bigint") return expectInt(p, v, 1);
    const s = expectString(p, v);
    if (!/^\d+%$/.test(s.trim())) throw new SectionError(`${p}: invalid value: ${s}`);
    return s.trim();
  };
  const out: CommandKeybindConfig = { key: "", type: "shell", command: "", description: null, width: null, height: null };
  for (const [key, v] of Object.entries(value)) {
    const p = `${path}.${key}`;
    if (key === "key") out.key = expectBinding(p, v);
    else if (key === "type" || key === "action") out.type = expectEnum(p, v, ["shell", "pane", "popup", "plugin_action"] as const);
    else if (key === "command") out.command = expectString(p, v);
    else if (key === "description") out.description = expectString(p, v);
    else if (key === "width") out.width = size(p, v);
    else if (key === "height") out.height = size(p, v);
    else throw new SectionError(`${p}: unknown field \`${key}\``);
  }
  return out;
}

function readKeys(table: Table, current: HandlerConfig["keys"], unknown: string[]): HandlerConfig["keys"] {
  const out: HandlerConfig["keys"] = { ...current, command: [...current.command], indexed: { ...current.indexed } };
  const userFields: string[] = [];
  for (const [key, value] of Object.entries(table)) {
    if (key === "command") {
      if (!Array.isArray(value)) throw new SectionError("keys.command: invalid type: expected an array of tables");
      out.command = value.map((entry, index) => readCommand(`keys.command[${index}]`, entry));
    } else if (key === "indexed") {
      if (!isTable(value)) throw new SectionError("keys.indexed: invalid type: expected a table");
      const indexed = { tabs: "", workspaces: "", agents: "" };
      for (const [k, v] of Object.entries(value)) {
        if (!(k in indexed)) {
          unknown.push(`keys.indexed.${k}`);
          continue;
        }
        indexed[k as keyof typeof indexed] = expectString(`keys.indexed.${k}`, v);
      }
      out.indexed = indexed;
      userFields.push("indexed");
    } else if (key === "remote_image_paste") {
      out.remote_image_paste = expectString(`keys.${key}`, value);
      userFields.push(key);
    } else if (key === "fullscreen") {
      out.zoom = expectBinding("keys.fullscreen", value);
      userFields.push("zoom");
    } else if (key in DEFAULT_KEYS) {
      out[key] = expectBinding(`keys.${key}`, value);
      userFields.push(key);
    } else {
      unknown.push(`keys.${key}`);
    }
  }
  Object.defineProperty(out, "user_fields", { value: userFields, enumerable: false });
  return out;
}

export function userConfiguredKeyFields(keys: HandlerConfig["keys"]): string[] {
  return ((keys as unknown as { user_fields?: string[] }).user_fields ?? []).slice();
}

function readTabBarEntry(path: string, value: unknown): TabBarRightEntry {
  if (!isTable(value)) throw new SectionError(`${path}: invalid type: expected a table`);
  const type = expectEnum(`${path}.type`, value.type, ["zoom", "hostname", "datetime", "text", "command"] as const);
  const allowed: Record<string, string[]> = {
    zoom: ["type"],
    hostname: ["type"],
    datetime: ["type", "format"],
    text: ["type", "text"],
    command: ["type", "command", "interval_seconds", "timeout_seconds"],
  };
  for (const key of Object.keys(value)) {
    if (!allowed[type]?.includes(key)) throw new SectionError(`${path}: unknown field \`${key}\``);
  }
  if (type === "datetime") return { type, format: value.format === undefined ? "%H:%M" : expectString(`${path}.format`, value.format) };
  if (type === "text") return { type, text: expectString(`${path}.text`, value.text) };
  if (type === "command") {
    return {
      type,
      command: expectString(`${path}.command`, value.command),
      interval_seconds: value.interval_seconds === undefined ? 5 : expectInt(`${path}.interval_seconds`, value.interval_seconds),
      timeout_seconds: value.timeout_seconds === undefined ? 2 : expectInt(`${path}.timeout_seconds`, value.timeout_seconds),
    };
  }
  return { type };
}

function readSidebar(path: string, value: unknown, current: HandlerConfig["ui"]["sidebar"], unknown: string[]): HandlerConfig["ui"]["sidebar"] {
  if (!isTable(value)) throw new SectionError(`${path}: invalid type: expected a table`);
  const out = structuredClone(current);
  for (const [key, v] of Object.entries(value)) {
    if (key === "agents") {
      if (!isTable(v)) throw new SectionError(`${path}.agents: invalid type: expected a table`);
      for (const [k, x] of Object.entries(v)) {
        if (k === "show") out.agents.show = expectBool(`${path}.agents.show`, x);
        else if (k === "row_gap") out.agents.row_gap = expectInt(`${path}.agents.row_gap`, x);
        else if (k === "rows") out.agents.rows = expectRows(`${path}.agents.rows`, x, AGENT_TOKENS);
        else if (k === "rows_by_agent") {
          if (!isTable(x)) throw new SectionError(`${path}.agents.rows_by_agent: invalid type: expected a table`);
          out.agents.rows_by_agent = Object.fromEntries(Object.entries(x).map(([agent, rows]) => [agent, expectRows(`${path}.agents.rows_by_agent.${agent}`, rows, AGENT_TOKENS)]));
        } else unknown.push(`${path}.agents.${k}`);
      }
    } else if (key === "spaces") {
      if (!isTable(v)) throw new SectionError(`${path}.spaces: invalid type: expected a table`);
      for (const [k, x] of Object.entries(v)) {
        if (k === "row_gap") out.spaces.row_gap = expectInt(`${path}.spaces.row_gap`, x);
        else if (k === "rows") out.spaces.rows = expectRows(`${path}.spaces.rows`, x, SPACE_TOKENS);
        else unknown.push(`${path}.spaces.${k}`);
      }
    } else unknown.push(`${path}.${key}`);
  }
  return out;
}

const CORNERS = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"] as const;

function readUi(table: Table, current: HandlerConfig["ui"], unknown: string[]): HandlerConfig["ui"] {
  const out = structuredClone(current);
  for (const [key, value] of Object.entries(table)) {
    const p = `ui.${key}`;
    switch (key) {
      case "language": {
        const language = expectString(p, value).trim();
        if (!/^(auto|[A-Za-z]{2,3}(-[A-Za-z0-9]+)*)$/.test(language)) throw new SectionError(`${p}: invalid value \`${language}\``);
        out.language = language;
        break;
      }
      case "sidebar_width":
      case "sidebar_min_width":
      case "sidebar_max_width":
      case "mobile_width_threshold":
        out[key] = expectInt(p, value);
        break;
      case "mouse_scroll_lines":
        out.mouse_scroll_lines = expectInt(p, value, 1);
        break;
      case "sidebar_start_collapsed":
      case "mouse_capture":
      case "copy_on_select":
      case "redraw_on_focus_gained":
      case "confirm_close":
      case "prompt_new_tab_name":
      case "prompt_new_workspace_name":
      case "pane_outer_borders":
      case "pane_scrollbars":
      case "pane_gaps":
      case "show_agent_labels_on_pane_borders":
      case "hide_tab_bar_when_single_tab":
        out[key] = expectBool(p, value);
        break;
      case "sidebar_collapsed_mode":
        out.sidebar_collapsed_mode = expectEnum(p, value, ["compact", "hidden"] as const);
        break;
      case "host_cursor":
        out.host_cursor = expectEnum(p, value, ["auto", "native", "drawn"] as const);
        break;
      case "right_click_passthrough_modifier": {
        const s = expectString(p, value).trim().toLowerCase();
        const allowed = ["ctrl", "control", "alt", "option", "meta", "cmd", "command", "super"];
        if (s && !s.split("+").every((m) => allowed.includes(m) || m === "shift")) throw new SectionError(`${p}: invalid value \`${s}\``);
        if (s.split("+").includes("shift")) throw new SectionError(`${p}: shift cannot be used as the right-click passthrough modifier`);
        out.right_click_passthrough_modifier = s;
        break;
      }
      case "pane_borders":
        if (typeof value === "boolean") out.pane_borders = value ? "auto" : "off";
        else out.pane_borders = expectEnum(p, value, ["auto", "always", "off"] as const);
        break;
      case "tab_bar_position":
        out.tab_bar_position = expectEnum(p, value, ["top", "bottom"] as const);
        break;
      case "tab_bar_right":
        if (!Array.isArray(value)) throw new SectionError(`${p}: invalid type: expected an array`);
        out.tab_bar_right = value.map((entry, index) => readTabBarEntry(`${p}[${index}]`, entry));
        break;
      case "tab_bar_right_separator":
      case "window_title":
      case "accent":
        out[key] = expectString(p, value);
        break;
      case "agent_panel_sort":
        out.agent_panel_sort = expectEnum(p, value, ["spaces", "priority"] as const);
        break;
      case "agent_helpers":
        out.agent_helpers = expectEnum(p, value, ["show", "folded"] as const);
        break;
      case "agent_panel_scope":
      case "appearance":
        break;
      case "status_indicators":
        out.status_indicators = expectEnum(p, value, ["dots", "symbols"] as const);
        break;
      case "font_size": {
        const size = expectInt(p, value, 6);
        if (size > 72) throw new SectionError(`${p}: invalid value: ${size}`);
        out.font_size = size;
        break;
      }
      case "font_family":
        out.font_family = expectString(p, value).trim();
        break;
      case "font_weight":
      case "font_weight_bold": {
        const weight = typeof value === "number" ? String(value) : expectString(p, value).trim();
        if (!/^(normal|bold|[1-9]00)$/.test(weight)) throw new SectionError(`${p}: invalid value: ${weight}`);
        out[key] = weight;
        break;
      }
      case "line_height": {
        if (typeof value !== "number" || !Number.isFinite(value) || value < 1 || value > 3) throw new SectionError(`${p}: invalid value: ${String(value)}`);
        out.line_height = value;
        break;
      }
      case "new_pane_kind":
        out.new_pane_kind = expectEnum(p, value, ["ask", "terminal", "agent", "claude"] as const);
        break;
      case "font_ligatures":
        if (typeof value !== "boolean") throw new SectionError(`${p}: invalid type: expected a boolean`);
        out.font_ligatures = value;
        break;
      case "dim_inactive_panes":
        if (typeof value !== "boolean") throw new SectionError(`${p}: invalid type: expected a boolean`);
        out.dim_inactive_panes = value;
        break;
      case "letter_spacing": {
        if (typeof value !== "number" || !Number.isFinite(value) || value < -5 || value > 20) throw new SectionError(`${p}: invalid value: ${String(value)}`);
        out.letter_spacing = value;
        break;
      }
      case "sidebar":
        out.sidebar = readSidebar(p, value, out.sidebar, unknown);
        break;
      case "toast": {
        if (!isTable(value)) throw new SectionError(`${p}: invalid type: expected a table`);
        for (const [k, v] of Object.entries(value)) {
          if (k === "delivery") out.toast.delivery = expectEnum(`${p}.delivery`, v, ["off", "handler", "terminal", "system"] as const);
          else if (k === "delay_seconds") out.toast.delay_seconds = expectInt(`${p}.delay_seconds`, v);
          else if (k === "child_finished") out.toast.child_finished = expectBool(`${p}.child_finished`, v);
          else if (k === "handler" && isTable(v)) {
            for (const [hk, hv] of Object.entries(v)) {
              if (hk === "position") out.toast.handler.position = expectEnum(`${p}.handler.position`, hv, CORNERS);
              else unknown.push(`${p}.handler.${hk}`);
            }
          } else if (k === "clipboard" && isTable(v)) {
            for (const [ck, cv] of Object.entries(v)) {
              if (ck === "enabled") out.toast.clipboard.enabled = expectBool(`${p}.clipboard.enabled`, cv);
              else if (ck === "position") out.toast.clipboard.position = expectEnum(`${p}.clipboard.position`, cv, CORNERS);
              else unknown.push(`${p}.clipboard.${ck}`);
            }
          } else unknown.push(`${p}.${k}`);
        }
        break;
      }
      case "sound": {
        if (!isTable(value)) throw new SectionError(`${p}: invalid type: expected a table`);
        for (const [k, v] of Object.entries(value)) {
          if (k === "enabled") out.sound.enabled = expectBool(`${p}.enabled`, v);
          else if (k === "path" || k === "done_path" || k === "request_path") out.sound[k] = expectString(`${p}.${k}`, v);
          else if (k === "agents" && isTable(v)) {
            for (const [agent, setting] of Object.entries(v)) {
              if (!(SOUND_AGENTS as readonly string[]).includes(agent)) {
                unknown.push(`${p}.agents.${agent}`);
                continue;
              }
              out.sound.agents[agent] = expectEnum(`${p}.agents.${agent}`, setting, ["default", "on", "off"] as const);
            }
          } else unknown.push(`${p}.${k}`);
        }
        break;
      }
      default:
        unknown.push(p);
    }
  }
  return out;
}

function readSimple<T extends Table>(name: string, table: Table, current: T, readers: { [K in keyof T]?: (p: string, v: unknown) => T[K] }, unknown: string[]): T {
  const out = { ...current };
  assign(out, table, name, readers, unknown);
  return out;
}

export function tabBarRightDiagnostics(entries: TabBarRightEntry[]): string[] {
  const diagnostics: string[] = [];
  if (entries.length > 16) diagnostics.push("ui.tab_bar_right may contain at most 16 entries; ignoring extras");
  entries.slice(0, 16).forEach((entry, index) => {
    if (entry.type === "datetime" && entry.format === "") diagnostics.push(`ui.tab_bar_right[${index}] datetime format is empty; hiding entry`);
    if (entry.type === "command") {
      if (entry.command.trim() === "") diagnostics.push(`ui.tab_bar_right[${index}] command is empty; hiding entry`);
      if (entry.interval_seconds === 0) diagnostics.push(`ui.tab_bar_right[${index}] interval_seconds must be at least 1; hiding entry`);
      if (entry.interval_seconds > 31_536_000) diagnostics.push(`ui.tab_bar_right[${index}] interval_seconds may be at most 31536000; hiding entry`);
      if (entry.timeout_seconds === 0) diagnostics.push(`ui.tab_bar_right[${index}] timeout_seconds must be at least 1; hiding entry`);
      if (entry.timeout_seconds > 3_600) diagnostics.push(`ui.tab_bar_right[${index}] timeout_seconds may be at most 3600; hiding entry`);
    }
  });
  return diagnostics;
}

function given(table: Table, path: string): boolean {
  return path.split(".").reduce<unknown>((at, key) => (isTable(at) ? at[key] : undefined), table) !== undefined;
}

function expectMatch(path: string, value: unknown, pattern: string | null): string {
  const text = expectString(path, value);
  if (pattern !== null && text !== "" && !new RegExp(pattern).test(text)) throw new SectionError(`${path}: \`${text}\` does not match ${pattern}`);
  return text;
}

export function pluginConfigValue(row: PluginConfigKey, value: unknown): unknown {
  const path = `${row.section}.${row.key}`;
  if (row.type === "text") return expectMatch(path, value, row.pattern);
  if (row.type === "pattern") return expectPattern(path, value);
  if (row.type === "texts") return expectStrings(path, value);
  if (row.type === "text_table") return expectStringTable(path, value);
  if (row.type === "bool") return expectBool(path, value);
  if (row.type === "int") return expectInt(path, value, row.min ?? 0);
  return expectBinding(path, value);
}

export function configSection(config: HandlerConfig, name: string): Record<string, unknown> {
  const own = (config as unknown as Table)[name];
  return { ...(isTable(own) ? own : {}), ...config.plugins[name] };
}

export function pluginConfigKeysPath(): string {
  return join(configDir(), "plugin-config-keys.json");
}

function readPluginConfigKeys(path = pluginConfigKeysPath()): PluginConfigKey[] {
  try {
    const rows = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return Array.isArray(rows) ? (rows as PluginConfigKey[]) : [];
  } catch {
    return [];
  }
}

function readPluginSections(table: Table, rows: PluginConfigKey[], current: HandlerConfig | null, unknown: string[], diagnostics: string[]): HandlerConfig["plugins"] {
  const out: HandlerConfig["plugins"] = {};
  for (const row of rows) {
    const { section, key } = row;
    const given = table[section];
    const values = (out[section] ??= {});
    values[key] = row.default;
    if (!isTable(given) || given[key] === undefined) continue;
    try {
      values[key] = pluginConfigValue(row, given[key]);
    } catch (error) {
      if (!(error instanceof SectionError)) throw error;
      const kept = current?.plugins[section]?.[key];
      if (kept !== undefined) values[key] = kept;
      diagnostics.push(`invalid ${section} config: ${error.message}; ${kept === undefined ? "using default" : "keeping current"} ${section}.${key}`);
    }
  }
  for (const [section, values] of Object.entries(out)) {
    if (KNOWN_SECTIONS.includes(section) || !isTable(table[section])) continue;
    unknown.push(...Object.keys(table[section]).filter((key) => !(key in values)).map((key) => `${section}.${key}`));
  }
  return out;
}

export function pluginDefaultsPath(): string {
  return join(configDir(), "plugin-defaults.json");
}

export function readPluginDefaults(path = pluginDefaultsPath()): Record<string, unknown> {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return isTable(value) ? value : {};
  } catch {
    return {};
  }
}

export function mergeConfigTables(under: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const merged = new Map(Object.entries(under));
  for (const [key, value] of Object.entries(over)) {
    const below = merged.get(key);
    merged.set(key, isTable(below) && isTable(value) ? mergeConfigTables(below, value) : value);
  }
  return Object.fromEntries(merged);
}

function tomlProblem(content: string, error: Error & { line?: number; column?: number }): string {
  const reason = error.message.split("\n")[0]!;
  if (!error.line || !error.column) return reason;
  const gutter = " ".repeat(String(error.line).length);
  return `TOML parse error at line ${error.line}, column ${error.column}\n${gutter} |\n${error.line} | ${content.split("\n")[error.line - 1] ?? ""}\n${gutter} | ${" ".repeat(error.column - 1)}^\n${reason}\n`;
}

export function pathFromConfig(path: string, folder = dirname(configPath())): string {
  if (isAbsolute(path)) return path;
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : join(folder, path);
}

function soundDiagnostics(sound: HandlerConfig["ui"]["sound"], folder: string): string[] {
  return (["path", "done_path", "request_path"] as const).flatMap((name) => {
    const path = sound[name];
    if (!path) return [];
    const real = pathFromConfig(path, folder);
    const info = statSync(real, { throwIfNoEntry: false });
    return info?.isFile() ? [] : [`${info ? "invalid" : "missing"} sound file: ui.sound.${name} = ${path} resolves to ${real}; using default sound`];
  });
}

export function keyDiagnostics(config: HandlerConfig): string[] {
  return resolveKeymap(config, userConfiguredKeyFields(config.keys), DEFAULT_KEYS as unknown as Record<string, unknown>).diagnostics;
}

export function parseConfigText(content: string, current: HandlerConfig | null, defaults: Record<string, unknown> = {}, pluginKeys: PluginConfigKey[] = readPluginConfigKeys()): { config: HandlerConfig; diagnostics: string[] } | { error: string } {
  let table: Table;
  let own: Table;
  try {
    own = currentConfig(parseToml(content) as Table);
    table = mergeConfigTables(currentConfig(defaults), own);
  } catch (error) {
    return { error: `config parse error: ${tomlProblem(content, error as Error)}` };
  }
  const base = defaultConfig();
  const config = defaultConfig();
  const diagnostics: string[] = [];
  const unknown: string[] = [];
  for (const [key, value] of Object.entries(table)) {
    if (KNOWN_SECTIONS.includes(key) || !(key in own) || pluginKeys.some(({ section }) => section === key)) continue;
    if (isTable(value)) diagnostics.push(key === "toast" ? `unknown config section [${key}]; did you mean [ui.toast]? ignoring section` : `unknown config section [${key}]; ignoring section`);
    else if (Array.isArray(value) && value.length > 0 && value.every(isTable)) diagnostics.push(`unknown config section [[${key}]]; ignoring section`);
    else unknown.push(key);
  }
  if (table.onboarding !== undefined) {
    if (typeof table.onboarding === "boolean") config.onboarding = table.onboarding;
    else diagnostics.push("invalid onboarding setting: expected a boolean; keeping current onboarding state");
  }
  const sections: [keyof HandlerConfig, (t: Table) => unknown][] = [
    ["theme", (t) => readTheme(t, base.theme, unknown)],
    ["keys", (t) => readKeys(t, base.keys, unknown)],
    ["terminal", (t) => readTerminal(t, base.terminal, unknown)],
    ["agents", (t) => readAgents(t, base.agents, unknown)],
    ["session", (t) => readSession(t, base.session, unknown)],
    ["server", (t) => readServer(t, base.server, unknown)],
    ["update", (t) => readUpdate(t, base.update, unknown)],
    ["ui", (t) => readUi(t, base.ui, unknown)],
    ["worktrees", (t) => readSimple("worktrees", t, base.worktrees, { directory: expectString }, unknown)],
    ["advanced", (t) => readSimple("advanced", t, base.advanced, { scrollback_limit_bytes: (p, v) => expectInt(p, v, 1) }, unknown)],
    [
      "experimental",
      (t) =>
        readSimple("experimental", t, base.experimental, {
          allow_nested: expectBool,
          kitty_graphics: expectBool,
          pane_history: expectBool,
          reveal_hidden_cursor_for_cjk_ime: expectBool,
          cjk_ime_agents: expectStrings,
          cjk_ime_cursor_shape: (p, v) => expectEnum(p, v, ["block", "steady_block", "underline", "steady_underline", "bar", "steady_bar"] as const),
          switch_ascii_input_source_in_prefix: expectBool,
        }, unknown),
    ],
    ["remote", (t) => readSimple("remote", t, base.remote, { manage_ssh_config: expectBool }, unknown)],
    ["user", (t) => readSimple("user", t, base.user, { name: expectString }, unknown)],
    ["links", (t) => readSimple("links", t, base.links, { ticket_pattern: expectPattern, ticket_url: expectString, pull_url: expectString }, unknown)],
    ["folders", (t) => readSimple("folders", t, base.folders, { screenshots: expectString, rules: expectStrings }, unknown)],
  ];
  for (const [name, read] of sections) {
    const value = table[name];
    if (value === undefined) continue;
    try {
      if (!isTable(value)) throw new SectionError(`${name}: invalid type: expected a table`);
      (config as unknown as Table)[name] = read(value);
    } catch (error) {
      if (!(error instanceof SectionError)) throw error;
      if (current) {
        (config as unknown as Table)[name] = structuredClone((current as unknown as Table)[name]);
        diagnostics.push(`invalid ${name === "keys" ? "keybinding" : name} config: ${error.message}; keeping current ${name} settings`);
      } else {
        if (content && defaults[name] !== undefined) {
          const under = parseConfigText("", null, { [name]: defaults[name] });
          if (!("error" in under)) (config as unknown as Table)[name] = under.config[name];
        }
        diagnostics.push(`invalid ${name === "keys" ? "keybinding" : name} config: ${error.message}; using default ${name} settings`);
      }
    }
  }
  config.plugins = readPluginSections(table, pluginKeys, current, unknown, diagnostics);
  for (const path of unknown) {
    if (pluginKeys.some(({ section, key }) => path === `${section}.${key}`) || (content && !given(own, path))) continue;
    diagnostics.push(`unknown config key ${path}; ignoring key`);
  }
  diagnostics.push(...tabBarRightDiagnostics(config.ui.tab_bar_right));
  return { config, diagnostics };
}

export function loadConfig(current: HandlerConfig | null = null, path = configPath()): LoadedConfig {
  const defaults = readPluginDefaults();
  const fallback = () => {
    const parsed = parseConfigText("", null, defaults);
    return "error" in parsed ? defaultConfig() : parsed.config;
  };
  if (!existsSync(path)) return { config: fallback(), diagnostics: [], path };
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    const message = (error as Error).message;
    return current
      ? { config: current, diagnostics: [`config read error: ${message}; keeping current config`], path }
      : { config: fallback(), diagnostics: [`config read error: ${message}; using defaults`], path };
  }
  const parsed = parseConfigText(content, current, defaults);
  if ("error" in parsed) {
    return current
      ? { config: current, diagnostics: [`${parsed.error}; keeping current config`], path }
      : { config: fallback(), diagnostics: [`${parsed.error}; using defaults`], path };
  }
  return { config: parsed.config, diagnostics: [...parsed.diagnostics, ...soundDiagnostics(parsed.config.ui.sound, dirname(path))], path };
}

export function tomlValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(", ")}]`;
  if (isTable(value)) return `{ ${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)} = ${tomlValue(item)}`).join(", ")} }`;
  throw new Error(`unsupported config value ${String(value)}`);
}

const SECTION_HEADER = /^\s*\[{1,2}\s*[A-Za-z0-9_-][^[\],]*\]{1,2}\s*(#.*)?$/;

export function setConfigText(text: string, section: string | null, key: string, value: unknown): string {
  const oldSection = herdrConfigSection(section);
  const content = oldSection ? setConfigText(text, oldSection, key, null) : text;
  const lines = content.split("\n");
  const keyPattern = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=`);
  let sectionStart = section === null ? 0 : -1;
  if (section !== null) {
    sectionStart = lines.findIndex((l) => l.trim().replace(/\s*#.*$/, "") === `[${section}]`);
  }
  if (sectionStart < 0) {
    if (value === null) return content;
    const tail = lines.length > 0 && lines[lines.length - 1] === "" ? "" : "\n";
    return `${content}${tail}${content ? "\n" : ""}[${section}]\n${key} = ${tomlValue(value)}\n`;
  }
  let end = lines.length;
  for (let i = section === null ? 0 : sectionStart + 1; i < lines.length; i++) {
    if (SECTION_HEADER.test(lines[i] ?? "")) {
      end = i;
      break;
    }
  }
  for (let i = section === null ? 0 : sectionStart + 1; i < end; i++) {
    if (keyPattern.test(lines[i] ?? "")) {
      const last = valueEnd(lines, i);
      if (value === null) lines.splice(i, last - i + 1);
      else {
        const comment = last === i ? trailingComment(lines[i] ?? "") : "";
        lines.splice(i, last - i + 1, `${key} = ${tomlValue(value)}${comment}`);
      }
      return lines.join("\n");
    }
  }
  if (value === null) return content;
  let insertAt = end;
  while (insertAt > sectionStart + 1 && (lines[insertAt - 1] ?? "").trim() === "") insertAt--;
  lines.splice(insertAt, 0, `${key} = ${tomlValue(value)}`);
  return lines.join("\n");
}

function valueEnd(lines: string[], start: number): number {
  for (let i = start; i < lines.length; i++) {
    try {
      parseToml(lines.slice(start, i + 1).join("\n"));
      return i;
    } catch {
      continue;
    }
  }
  return start;
}

function trailingComment(line: string): string {
  for (const match of line.matchAll(/\s+#/g)) {
    try {
      parseToml(line.slice(0, match.index));
      return line.slice(match.index);
    } catch {
      continue;
    }
  }
  return "";
}

export function writeConfigValue(section: string | null, key: string, value: unknown, path = configPath()): void {
  writeConfigText(setConfigText(existsSync(path) ? readFileSync(path, "utf8") : "", section, key, value), path);
}

export function writeConfigText(content: string, path = configPath()): void {
  const target = existsSync(path) ? realpathSync(path) : path;
  atomicWrite(target, content);
}

function atomicWrite(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, content);
  renameSync(temp, path);
}
