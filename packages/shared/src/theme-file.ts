import { parse } from "smol-toml";
import { tr } from "./i18n.js";

export type ThemeBase = "dark" | "light";
export type ThemeTable = Record<string, unknown>;

export interface ThemeFace {
  family: string;
  url: string;
  weight: string;
  style: string;
}

export interface ThemeLayer {
  image: string | null;
  color: string | null;
  size: string | null;
  repeat: string | null;
  position: string | null;
  opacity: number | null;
  move: "left" | "right" | "up" | "down" | null;
  tile: number | null;
  seconds: number | null;
  steps: number | null;
}

export interface ThemePart {
  image?: string;
  hover?: string;
  on?: string;
  slice?: string;
  width?: string;
  outset?: string;
  repeat?: string;
  fill?: string;
  hover_fill?: string;
  on_fill?: string;
  text?: string;
  text_soft?: string;
  on_text?: string;
  line?: string;
  border?: string;
  round?: string;
  shadow?: string;
  height?: string;
  padding?: string;
  margin?: string;
  font?: string;
  size?: string;
  weight?: string;
}

export interface ThemeSprite {
  image: string;
  frames: number;
  seconds: number;
  size: string | null;
  tint: boolean;
}

export interface ThemeCursor {
  image: string;
  x: number;
  y: number;
}

export interface ThemeStage {
  height?: number;
  ground?: number;
  image?: string;
  tile?: string;
  color?: string;
  walk_seconds?: number;
  actors?: Record<string, ThemeSprite>;
}

export interface ThemeTerminal {
  background?: string;
  text?: string;
  cursor?: string;
  selection?: string;
  colors?: string[];
  font?: string;
  size?: number;
  line_height?: number;
}

export interface ThemeLook {
  base: ThemeBase | null;
  colors: Record<string, string>;
  tokens: Record<string, string>;
  fonts: { text?: string; mono?: string; heading?: string; size?: number; faces: ThemeFace[] };
  shape: { round?: number; space?: number; height?: number; line?: number; shadow?: string; flat?: boolean };
  terminal: ThemeTerminal;
  syntax: Record<string, string>;
  backgrounds: Record<string, ThemeLayer[]>;
  parts: Record<string, ThemePart>;
  icons: Record<string, ThemeSprite>;
  status: Record<string, ThemeSprite>;
  cursors: Record<string, ThemeCursor>;
  sounds: Record<string, string>;
  volume: number | null;
  scrollbar: Record<string, string>;
  title_bar: { height?: number; symbols?: string };
  motion: { speed?: number; appear?: string; press?: string; spin_steps?: number };
  stage: ThemeStage;
  texts: Record<string, Record<string, string>>;
  pixelated: boolean | null;
  css: string[];
}

export interface ThemeProblem {
  line: number | null;
  text: string;
}

export interface ThemeEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  own: boolean;
  folder: string;
  path: string;
  extends: string[];
  look: ThemeLook;
  problems: ThemeProblem[];
}

export const THEME_FILE = "theme.toml";

export const COLOR_VARS: Record<string, string> = {
  background: "--hd-bg",
  pane: "--hd-bg-pane",
  panel: "--hd-bg-elevated",
  control: "--hd-bg-control",
  sidebar: "--hd-sidebar-tint",
  text: "--hd-text",
  text_soft: "--hd-text-secondary",
  text_faint: "--hd-text-tertiary",
  line: "--hd-separator",
  line_soft: "--hd-line-soft",
  accent: "--hd-accent",
  on_accent: "--hd-accent-text",
  selection: "--hd-selection",
  hover: "--hd-hover",
  row: "--hd-row-active",
  row_selected: "--hd-row-selected",
  red: "--hd-red",
  orange: "--hd-orange",
  yellow: "--hd-yellow",
  green: "--hd-green",
  teal: "--hd-teal",
  blue: "--hd-blue",
  purple: "--hd-purple",
  warning: "--hd-warning",
  on_strong: "--hd-on-strong",
  found: "--hd-found",
  found_now: "--hd-found-now",
  on_found: "--hd-on-found",
  knob: "--hd-knob",
  mode_resize: "--hd-mode-resize",
  heading: "--hd-heading",
};

export const BACKGROUND_PLACES = ["window", "sidebar", "tabs", "chat", "dashboard", "settings", "search", "side", "start"] as const;

export const PART_NAMES = [
  "sidebar", "menu_item", "menu_search", "team", "tabs", "tab", "pane", "pane_title", "terminal",
  "button", "button_main", "button_danger", "icon_button", "input", "switch", "switch_knob", "badge", "key",
  "bubble_me", "bubble_ai", "chat_note", "time", "tool", "code", "inline_code", "composer", "send", "chat_header", "todo", "notice",
  "page", "settings", "settings_menu", "settings_item", "footer", "card", "waiting", "row", "menu", "dialog", "approval", "search", "toast", "bar", "bar_fill", "table",
] as const;

export const ICON_NAMES = [
  "agent", "bolt", "brain", "branch", "changes", "check", "chevron", "chevronDown", "chevronLeft", "chevronRight", "clip", "clock", "close",
  "closed", "code", "compress", "copy", "dashboard", "diff", "down", "edit", "error", "file", "folder", "globe", "image", "info", "latest", "ledger",
  "list", "more", "newTab", "next", "none", "open", "pencil", "pin", "plan", "plus", "prev", "pull", "question", "refresh", "reload", "remote",
  "reply", "ring", "search", "send", "settings", "shield", "side", "sidebar", "sliders", "space", "sparkle", "splitDown", "splitRight", "stop",
  "table", "tasks", "terminal", "toTab", "tool", "trash", "up", "warning", "x", "zoom",
] as const;

export const STATUS_NAMES = ["working", "done", "waiting", "limit", "idle", "unknown"] as const;
export const ACTOR_NAMES = ["working", "done", "waiting", "limit", "idle"] as const;
export const SOUND_NAMES = ["send", "done", "request"] as const;
export const CURSOR_NAMES = ["default", "pointer", "text", "grab", "grabbing", "zoom-in", "zoom-out", "col-resize", "row-resize"] as const;
export const SYNTAX_NAMES = ["text", "keyword", "title", "value", "string", "builtin", "comment", "tag", "section", "bullet", "added", "added_back", "removed", "removed_back"] as const;
export const APPEAR_NAMES = ["none", "fade", "pop", "slide"] as const;
const SCROLLBAR_NAMES = ["width", "thumb", "thumb_hover", "track", "round", "thumb_image", "track_image", "slice"];
const TERMINAL_COLORS = 16;
const TOP = ["id", "name", "version", "description", "base", "extends", "css", "pixelated", "colors", "tokens", "fonts", "shape", "terminal", "syntax", "backgrounds", "parts", "icons", "status", "cursors", "sounds", "scrollbar", "title_bar", "motion", "stage", "texts"];

const LOCKED_TEXTS = new Set([
  "agent.allow",
  "agent.allow_in_conversation",
  "agent.allow_this_answer",
  "agent.cancel",
  "agent.choose_sign_in",
  "agent.deny",
  "agent.deny_and_continue",
  "agent.deny_and_stop",
  "agent.dont_ask_again",
  "agent.more_permissions",
  "agent.no",
  "agent.plan_go",
  "agent.plan_keep",
  "agent.wants_to_connect",
  "agent.yes",
  "chat.all_commands_that_start_with",
  "chat.all_of",
  "chat.allow",
  "chat.allow_all_file_edits_in_this",
  "chat.allow_and_dont_ask_again_for",
  "chat.anything_to_add_sent_after_this",
  "chat.cancel",
  "chat.claude_code_can_read_edit_and",
  "chat.claudes_plan",
  "chat.continue",
  "chat.create",
  "chat.decline",
  "chat.deny_and_tell_claude_what_to",
  "chat.do_you_trust_this_folder",
  "chat.done",
  "chat.editing_all_files",
  "chat.exit",
  "chat.fallback_model",
  "chat.folder_it_runs_in",
  "chat.for_everyone_on_this_project",
  "chat.g_to_edit_the_plan",
  "chat.how_do_you_want_to_proceed",
  "chat.in_all_folders",
  "chat.in_this_folder",
  "chat.in_this_session",
  "chat.its_outside_the_working_folder",
  "chat.keep_refining_the_plan",
  "chat.let_claude_read",
  "chat.let_claude_read_this_url",
  "chat.make_this_edit_to",
  "chat.mcp_server",
  "chat.open_in_browser",
  "chat.path_that_needs_approval",
  "chat.press_tab_to_add_a_note",
  "chat.reading",
  "chat.reading_and_editing",
  "chat.run_this",
  "chat.start_accept_edits",
  "chat.start_ask_before_each_edit",
  "chat.start_clear_the_conversation_and_accept",
  "chat.start_with_this_plan",
  "chat.stop",
  "chat.submit",
  "chat.switch_to",
  "chat.tell_claude_what_to_do_instead",
  "chat.the_command",
  "chat.trust_and_start",
  "chat.what_is_allowed_where",
  "tui.answer_again",
  "tui.deny",
  "tui.deny_and_tell",
  "tui.more_choices",
  "tui.needs_number",
]);

export function isLockedText(key: string): boolean {
  return LOCKED_TEXTS.has(key);
}

export function emptyLook(): ThemeLook {
  return { base: null, colors: {}, tokens: {}, fonts: { faces: [] }, shape: {}, terminal: {}, syntax: {}, backgrounds: {}, parts: {}, icons: {}, status: {}, cursors: {}, sounds: {}, volume: null, scrollbar: {}, title_bar: {}, motion: {}, stage: {}, texts: {}, pixelated: null, css: [] };
}

function isTable(value: unknown): value is ThemeTable {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next.push(Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

export function nearest(name: string, known: readonly string[]): string | null {
  const [best] = known.map((each) => ({ each, far: distance(name, each) })).sort((a, b) => a.far - b.far);
  return best && best.far <= Math.max(1, Math.floor(name.length / 3)) ? best.each : null;
}

export function lineOf(text: string, path: string[]): number | null {
  const lines = text.split("\n");
  const key = path.at(-1)!;
  const escape = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let from = 0;
  for (let depth = path.length - 1; depth > 0; depth -= 1) {
    const head = new RegExp(`^\\s*\\[+\\s*${path.slice(0, depth).map((part) => `["']?${escape(part)}["']?`).join("\\s*\\.\\s*")}\\s*\\]`);
    const at = lines.findIndex((line) => head.test(line));
    if (at < 0) continue;
    from = at;
    break;
  }
  const row = new RegExp(`(^|[{,\\s.\\[])["']?${escape(key)}["']?\\s*(=|\\.|\\])`);
  const at = lines.findIndex((line, index) => index >= from && row.test(line));
  return at < 0 ? (from > 0 ? from + 1 : null) : at + 1;
}

const PLAIN_FAMILY = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|-apple-system|BlinkMacSystemFont)$/;

export function families(text: string): string {
  return text.split(",").map((each) => each.trim()).filter(Boolean).map((each) => (/^(["'])[^"']*\1$/.test(each) || PLAIN_FAMILY.test(each) ? each : JSON.stringify(each.replace(/["']/g, "")))).join(", ");
}

const UNSAFE = /[;{}<>\\\n\r\f]|\/\*|@import|\b(url|src|image|image-set|expression)\s*\(/i;
const RESERVED_FAMILY = /^(?:ui-[\w-]+|system-ui|-apple-system|blinkmacsystemfont|serif|sans-serif|monospace|cursive|fantasy|math|emoji|fangsong|inherit|initial|unset|revert|revert-layer|default)$/i;

export function isReservedFamily(name: string): boolean {
  return RESERVED_FAMILY.test(name.replace(/["']/g, "").trim());
}

const CLOSES: Record<string, string> = { "(": ")", "[": "]" };

export function isSoundValue(value: string): boolean {
  if (UNSAFE.test(value)) return false;
  const open: string[] = [];
  let quote = "";
  for (const each of value) {
    if (quote) quote = each === quote ? "" : quote;
    else if (each === '"' || each === "'") quote = each;
    else if (CLOSES[each]) open.push(CLOSES[each]!);
    else if ((each === ")" || each === "]") && open.pop() !== each) return false;
  }
  return quote === "" && open.length === 0;
}

export interface ParsedTheme {
  name: string | null;
  version: string;
  description: string;
  extends: string[];
  look: ThemeLook;
  problems: ThemeProblem[];
  broken: boolean;
}

export function parseTheme(text: string, urlOf: (file: string) => string, hasFile: (file: string) => boolean = () => true): ParsedTheme {
  const look = emptyLook();
  const problems: ThemeProblem[] = [];
  let raw: ThemeTable;
  try {
    raw = parse(text) as ThemeTable;
  } catch (error) {
    const line = (error as { line?: number }).line ?? null;
    return { name: null, version: "1.0.0", description: "", extends: [], look, problems: [{ line, text: (error as Error).message.split("\n")[0]! }], broken: true };
  }
  const tell = (path: string[], message: string) => void problems.push({ line: lineOf(text, path), text: `${path.join(".")}: ${message}` });
  const unknown = (path: string[], known: readonly string[]) => {
    const near = nearest(path.at(-1)!, known);
    tell(path, near ? tr("themes.problem_near", { name: near }) : tr("themes.problem_unknown"));
  };
  const table = (path: string[], value: unknown): ThemeTable => {
    if (value === undefined) return {};
    if (isTable(value)) return value;
    tell(path, tr("themes.problem_table"));
    return {};
  };
  const css = (path: string[], value: unknown): string | undefined => {
    if (typeof value === "number") return String(value);
    if (typeof value !== "string" || value.trim() === "") return void tell(path, tr("themes.problem_text"));
    if (!isSoundValue(value)) return void tell(path, tr("themes.problem_characters"));
    return value.trim();
  };
  const length = (path: string[], value: unknown): string | undefined => (typeof value === "number" ? `${value}px` : css(path, value)?.replace(/(?<![\w.%-])(\d+(?:\.\d+)?)(?![\w.%])/g, (whole) => (whole === "0" ? "0" : `${whole}px`)));
  const number = (path: string[], value: unknown, low: number, high: number): number | undefined => {
    if (typeof value !== "number" || !Number.isFinite(value)) return void tell(path, tr("themes.problem_number"));
    if (value < low || value > high) return void tell(path, tr("themes.problem_between", { low, high }));
    return value;
  };
  const oneOf = <T extends string>(path: string[], value: unknown, known: readonly T[]): T | undefined => {
    if (known.includes(value as T)) return value as T;
    return void tell(path, tr("themes.problem_one_of", { values: known.join(", ") }));
  };
  const file = (path: string[], value: unknown): string | undefined => {
    if (typeof value !== "string" || value.trim() === "") return void tell(path, tr("themes.problem_file_name"));
    const name = value.trim().replace(/^\.\//, "");
    if (/^[a-z][a-z0-9+.-]*:/i.test(name) || name.startsWith("/") || name.split(/[\\/]/).some((part) => part === ".." || part === "")) return void tell(path, tr("themes.problem_outside"));
    if (!hasFile(name)) return void tell(path, tr("themes.problem_no_file", { name }));
    return urlOf(name);
  };
  const named = (section: string, known: readonly string[], read: (path: string[], value: unknown, key: string) => void) => {
    for (const [key, value] of Object.entries(table([section], raw[section]))) {
      if (known.includes(key)) read([section, key], value, key);
      else unknown([section, key], known);
    }
  };
  const sprite = (path: string[], value: unknown): ThemeSprite | undefined => {
    const given = typeof value === "string" ? { image: value } : table(path, value);
    const keys = ["image", "frames", "seconds", "size", "tint"];
    for (const key of Object.keys(given)) if (!keys.includes(key)) unknown([...path, key], keys);
    const image = file(typeof value === "string" ? path : [...path, "image"], given.image);
    if (!image) return undefined;
    return {
      image,
      frames: given.frames === undefined ? 1 : Math.round(number([...path, "frames"], given.frames, 1, 64) ?? 1),
      seconds: given.seconds === undefined ? 0.8 : (number([...path, "seconds"], given.seconds, 0.05, 120) ?? 0.8),
      size: given.size === undefined ? null : (length([...path, "size"], given.size) ?? null),
      tint: given.tint === true,
    };
  };

  for (const key of Object.keys(raw)) if (!TOP.includes(key)) unknown([key], TOP);
  if (raw.base !== undefined) look.base = oneOf(["base"], raw.base, ["dark", "light"] as const) ?? null;
  if (raw.pixelated !== undefined) look.pixelated = raw.pixelated === true;

  named("colors", Object.keys(COLOR_VARS), (path, value, key) => {
    const color = css(path, value);
    if (color) look.colors[key] = color;
  });
  for (const [key, value] of Object.entries(table(["tokens"], raw.tokens))) {
    if (!/^[a-z0-9-]+$/.test(key)) tell(["tokens", key], tr("themes.problem_token"));
    else {
      const given = css(["tokens", key], value);
      if (given) look.tokens[`--${key}`] = given;
    }
  }
  named("fonts", ["text", "mono", "heading", "size", "files"], (path, value, key) => {
    if (key === "size") look.fonts.size = number(path, value, 0.5, 2);
    else if (key !== "files") {
      const given = css(path, value);
      if (given) look.fonts[key as "text" | "mono" | "heading"] = families(given);
    }
    else if (!Array.isArray(value)) tell(path, tr("themes.problem_list"));
    else
      for (const row of value) {
        const face = table(path, row);
        const url = file(path, face.file);
        const family = css(path, face.family);
        if (family && isReservedFamily(family)) tell(path, tr("themes.problem_font_name", { name: family }));
        else if (url && family) look.fonts.faces.push({ url, family, weight: face.weight === undefined ? "normal" : (css(path, face.weight) ?? "normal"), style: face.style === "italic" ? "italic" : "normal" });
      }
  });
  named("shape", ["round", "space", "height", "line", "shadow", "flat"], (path, value, key) => {
    if (key === "shadow") look.shape.shadow = css(path, value);
    else if (key === "flat") look.shape.flat = value === true;
    else look.shape[key as "round" | "space" | "height" | "line"] = number(path, value, 0, 4);
  });
  named("terminal", ["background", "text", "cursor", "selection", "colors", "font", "size", "line_height"], (path, value, key) => {
    if (key === "colors") {
      if (!Array.isArray(value) || value.length !== TERMINAL_COLORS || value.some((each) => typeof each !== "string" || !isSoundValue(each))) tell(path, tr("themes.problem_colors", { count: TERMINAL_COLORS }));
      else look.terminal.colors = value as string[];
    } else if (key === "size") look.terminal.size = number(path, value, 6, 72);
    else if (key === "line_height") look.terminal.line_height = number(path, value, 1, 3);
    else {
      const given = css(path, value);
      if (given) look.terminal[key as "background" | "text" | "cursor" | "selection" | "font"] = key === "font" ? families(given) : given;
    }
  });
  named("syntax", SYNTAX_NAMES, (path, value, key) => {
    const color = css(path, value);
    if (color) look.syntax[key] = color;
  });
  named("backgrounds", BACKGROUND_PLACES, (path, value, key) => {
    const rows = typeof value === "string" ? [{ image: value }] : Array.isArray(value) ? value : [value];
    const keys = ["image", "color", "size", "repeat", "position", "opacity", "move", "tile", "seconds", "steps"];
    look.backgrounds[key] = rows.flatMap((row) => {
      const given = table(path, row);
      for (const name of Object.keys(given)) if (!keys.includes(name)) unknown([...path, name], keys);
      const image = given.image === undefined ? null : (file([...path, "image"], given.image) ?? null);
      const color = given.color === undefined ? null : (css([...path, "color"], given.color) ?? null);
      if (!image && !color) return [];
      return [{
        image,
        color,
        size: given.size === undefined ? null : (length([...path, "size"], given.size) ?? null),
        repeat: given.repeat === undefined ? null : (css([...path, "repeat"], given.repeat) ?? null),
        position: given.position === undefined ? null : (length([...path, "position"], given.position) ?? null),
        opacity: given.opacity === undefined ? null : (number([...path, "opacity"], given.opacity, 0, 1) ?? null),
        move: given.move === undefined ? null : (oneOf([...path, "move"], given.move, ["left", "right", "up", "down"] as const) ?? null),
        tile: given.tile === undefined ? null : (number([...path, "tile"], given.tile, 1, 8192) ?? null),
        seconds: given.seconds === undefined ? null : (number([...path, "seconds"], given.seconds, 1, 3600) ?? null),
        steps: given.steps === undefined ? null : (number([...path, "steps"], given.steps, 1, 2000) ?? null),
      }];
    });
  });
  named("parts", PART_NAMES, (path, value, key) => {
    const given = table(path, value);
    const part: ThemePart = {};
    const images = ["image", "hover", "on"];
    const lengths = ["width", "outset", "border", "round", "height", "padding", "margin", "size"];
    const plain = ["slice", "repeat", "fill", "hover_fill", "on_fill", "text", "text_soft", "on_text", "line", "shadow", "font", "weight"];
    for (const [name, each] of Object.entries(given)) {
      const at = [...path, name];
      const read = images.includes(name) ? file(at, each) : lengths.includes(name) ? length(at, each) : plain.includes(name) ? css(at, each) : unknown(at, [...images, ...lengths, ...plain]);
      if (read) part[name as keyof ThemePart] = read;
    }
    look.parts[key] = part;
  });
  named("icons", ICON_NAMES, (path, value, key) => {
    const read = sprite(path, value);
    if (read) look.icons[key] = read;
  });
  named("status", STATUS_NAMES, (path, value, key) => {
    const read = sprite(path, value);
    if (read) look.status[key] = read;
  });
  named("cursors", CURSOR_NAMES, (path, value, key) => {
    const given = typeof value === "string" ? { image: value } : table(path, value);
    const image = file(path, given.image);
    if (image) look.cursors[key] = { image, x: given.x === undefined ? 0 : (number(path, given.x, 0, 127) ?? 0), y: given.y === undefined ? 0 : (number(path, given.y, 0, 127) ?? 0) };
  });
  named("sounds", [...SOUND_NAMES, "volume"], (path, value, key) => {
    if (key === "volume") look.volume = number(path, value, 0, 1) ?? null;
    else {
      const sound = file(path, value);
      if (sound) look.sounds[key] = sound;
    }
  });
  named("scrollbar", SCROLLBAR_NAMES, (path, value, key) => {
    const read = key.endsWith("_image") ? file(path, value) : key === "width" || key === "round" ? length(path, value) : css(path, value);
    if (read) look.scrollbar[key] = read;
  });
  named("title_bar", ["height", "symbols"], (path, value, key) => {
    if (key === "height") look.title_bar.height = number(path, value, 40, 120);
    else look.title_bar.symbols = css(path, value);
  });
  named("motion", ["speed", "appear", "press", "spin_steps"], (path, value, key) => {
    if (key === "speed") look.motion.speed = number(path, value, 0, 10);
    else if (key === "spin_steps") look.motion.spin_steps = number(path, value, 1, 60);
    else if (key === "appear") look.motion.appear = oneOf(path, value, APPEAR_NAMES);
    else look.motion.press = length(path, value);
  });
  named("stage", ["height", "ground", "image", "tile", "color", "walk_seconds", "actors"], (path, value, key) => {
    if (key === "height") look.stage.height = number(path, value, 16, 240);
    else if (key === "ground") look.stage.ground = number(path, value, 0, 240);
    else if (key === "walk_seconds") look.stage.walk_seconds = number(path, value, 1, 600);
    else if (key === "image") look.stage.image = file(path, value);
    else if (key === "tile") look.stage.tile = length(path, value);
    else if (key === "color") look.stage.color = css(path, value);
    else {
      look.stage.actors = {};
      for (const [name, each] of Object.entries(table(path, value))) {
        if (!(ACTOR_NAMES as readonly string[]).includes(name)) unknown([...path, name], ACTOR_NAMES);
        else {
          const actor = sprite([...path, name], each);
          if (actor) look.stage.actors[name] = actor;
        }
      }
    }
  });
  for (const [language, words] of Object.entries(table(["texts"], raw.texts))) {
    const kept: Record<string, string> = {};
    for (const [key, value] of Object.entries(table(["texts", language], words))) {
      if (typeof value !== "string") tell(["texts", language, key], tr("themes.problem_text"));
      else if (isLockedText(key)) tell(["texts", language, key], tr("themes.problem_approval_words"));
      else kept[key] = value;
    }
    look.texts[language] = kept;
  }
  for (const each of raw.css === undefined ? [] : Array.isArray(raw.css) ? raw.css : [raw.css]) {
    const url = file(["css"], each);
    if (url) look.css.push(url);
  }
  const words = (key: string, spare: string) => (typeof raw[key] === "string" && raw[key].trim() ? raw[key].trim() : spare);
  const parents = raw.extends === undefined ? [] : Array.isArray(raw.extends) ? raw.extends : [raw.extends];
  return { name: words("name", "") || null, version: words("version", "1.0.0"), description: words("description", ""), extends: parents.filter((each): each is string => typeof each === "string"), look: clean(look), problems, broken: false };
}

function clean<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clean) as T;
  if (!isTable(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, each]) => each !== undefined).map(([key, each]) => [key, clean(each)])) as T;
}

export function mergeLooks(under: ThemeLook, over: ThemeLook): ThemeLook {
  const parts: Record<string, ThemePart> = { ...under.parts };
  for (const [name, part] of Object.entries(over.parts)) parts[name] = { ...parts[name], ...part };
  const texts: Record<string, Record<string, string>> = { ...under.texts };
  for (const [language, words] of Object.entries(over.texts)) texts[language] = { ...texts[language], ...words };
  return {
    base: over.base ?? under.base,
    colors: { ...under.colors, ...over.colors },
    tokens: { ...under.tokens, ...over.tokens },
    fonts: { ...under.fonts, ...over.fonts, faces: [...under.fonts.faces, ...over.fonts.faces] },
    shape: { ...under.shape, ...over.shape },
    terminal: { ...under.terminal, ...over.terminal },
    syntax: { ...under.syntax, ...over.syntax },
    backgrounds: { ...under.backgrounds, ...over.backgrounds },
    parts,
    icons: { ...under.icons, ...over.icons },
    status: { ...under.status, ...over.status },
    cursors: { ...under.cursors, ...over.cursors },
    sounds: { ...under.sounds, ...over.sounds },
    volume: over.volume ?? under.volume,
    scrollbar: { ...under.scrollbar, ...over.scrollbar },
    title_bar: { ...under.title_bar, ...over.title_bar },
    motion: { ...under.motion, ...over.motion },
    stage: { ...under.stage, ...over.stage, ...(under.stage.actors || over.stage.actors ? { actors: { ...under.stage.actors, ...over.stage.actors } } : {}) },
    texts,
    pixelated: over.pixelated ?? under.pixelated,
    css: [...under.css, ...over.css],
  };
}

export function lookOf(ids: readonly string[], themes: readonly Pick<ThemeEntry, "id" | "extends" | "look">[]): ThemeLook | null {
  const found = new Map(themes.map((theme) => [theme.id, theme]));
  const used = new Set<string>();
  let look: ThemeLook | null = null;
  const add = (id: string) => {
    const theme = found.get(id);
    if (!theme || used.has(id)) return;
    used.add(id);
    theme.extends.forEach(add);
    look = mergeLooks(look ?? emptyLook(), theme.look);
  };
  ids.forEach(add);
  return look;
}

export function isNight(from: string, until: string, now: Date): boolean {
  const minutes = (clock: string) => {
    const [hours, rest] = clock.split(":").map(Number);
    return hours! * 60 + rest!;
  };
  const at = now.getHours() * 60 + now.getMinutes();
  const start = minutes(from);
  const end = minutes(until);
  return start <= end ? at >= start && at < end : at >= start || at < end;
}

export interface ThemeChoice {
  use: string[];
  night: string[] | null;
  night_from: string;
  night_until: string;
}

export function themesFor(choice: ThemeChoice, team: string[] | undefined, now: Date): string[] {
  if (team) return team;
  return choice.night && isNight(choice.night_from, choice.night_until, now) ? choice.night : choice.use;
}
