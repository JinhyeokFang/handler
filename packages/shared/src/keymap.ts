import type { CommandKeybindConfig, HandlerConfig } from "./config.js";
import { osName } from "./os-name.js";

export interface Mods {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  cmd: boolean;
}

export interface Combo {
  key: string;
  mods: Mods;
}

export interface Binding {
  prefix: boolean;
  combo: Combo;
  label: string;
}

export type ActionName = string;

export interface ResolvedKeymap {
  prefixes: Combo[];
  prefixLabel: string;
  actions: Map<ActionName, Binding[]>;
  indexed: Map<ActionName, { binding: Binding; index: number }[]>;
  navigate: Map<ActionName, Binding[]>;
  commands: { bindings: Binding[]; command: CommandKeybindConfig; label: string }[];
  diagnostics: string[];
  taken: TakenKey[];
}

export interface TakenKey {
  field: string;
  label: string;
  by: string;
}

const NO_MODS: Mods = { ctrl: false, alt: false, shift: false, cmd: false };

const NAMED: Record<string, string> = {
  space: " ",
  " ": " ",
  enter: "enter",
  return: "enter",
  esc: "esc",
  escape: "esc",
  tab: "tab",
  backspace: "backspace",
  bs: "backspace",
  left: "left",
  right: "right",
  up: "up",
  down: "down",
  minus: "-",
  comma: ",",
  period: ".",
  slash: "/",
  backslash: "\\",
  quote: "'",
  double_quote: '"',
  "double-quote": '"',
  semicolon: ";",
  colon: ":",
  percent: "%",
  ampersand: "&",
  backtick: "`",
  plus: "+",
  delete: "delete",
  del: "delete",
  home: "home",
  end: "end",
  pageup: "pageup",
  pagedown: "pagedown",
};

function modifierToken(token: string): keyof Mods | null {
  switch (token.toLowerCase()) {
    case "ctrl":
    case "control":
      return "ctrl";
    case "shift":
      return "shift";
    case "alt":
    case "option":
    case "meta":
      return "alt";
    case "cmd":
    case "command":
    case "super":
      return "cmd";
    default:
      return null;
  }
}

function normalize(combo: Combo): Combo {
  if (combo.key === "tab" && combo.mods.shift) return { key: "backtab", mods: { ...combo.mods, shift: false } };
  if (combo.key === "backtab") return { key: "backtab", mods: { ...combo.mods, shift: false } };
  return combo;
}

export function parseCombo(raw: string): Combo | null {
  const s = raw.trim();
  if (s === "+") return { key: "+", mods: { ...NO_MODS } };
  if (s.endsWith("++")) {
    const mods = parseModifierList(s.slice(0, -2));
    return mods ? { key: "+", mods } : null;
  }
  const mods: Mods = { ...NO_MODS };
  let key: string | null = null;
  for (const part of s.split("+")) {
    const t = part.trim();
    if (!t) return null;
    const m = modifierToken(t);
    if (m) {
      mods[m] = true;
    } else if (key !== null) {
      return null;
    } else {
      key = t;
    }
  }
  if (key === null) return null;
  const lower = key.toLowerCase();
  let code: string;
  if (NAMED[lower] !== undefined) code = NAMED[lower]!;
  else if ([...key].length === 1) {
    if (/^[A-Z]$/.test(key)) {
      mods.shift = true;
      code = key.toLowerCase();
    } else code = key;
  } else if (/^f\d{1,2}$/.test(lower)) code = lower;
  else return null;
  return normalize({ key: code, mods });
}

function parseModifierList(s: string): Mods | null {
  const mods: Mods = { ...NO_MODS };
  const parts = s.split("+");
  if (parts.length === 0) return null;
  for (const part of parts) {
    const m = modifierToken(part.trim());
    if (!m) return null;
    mods[m] = true;
  }
  return mods.ctrl || mods.alt || mods.shift || mods.cmd ? mods : null;
}

export function formatCombo(combo: Combo): string {
  const parts: string[] = [];
  if (combo.mods.ctrl) parts.push("ctrl");
  if (combo.mods.alt) parts.push("alt");
  if (combo.mods.shift && combo.key !== "backtab") parts.push("shift");
  if (combo.mods.cmd) parts.push("cmd");
  const key = combo.key === " " ? "space" : combo.key === "backtab" ? "shift+tab" : combo.key;
  parts.push(key);
  return parts.join("+");
}

const MOD_SIGNS = { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘" } as const;

const OTHER_MODS = { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: osName === "windows" ? "Win" : "Super" } as const;

const MOD_WORDS = { ctrl: ["ctrl", "control"], alt: ["alt", "option"], shift: ["shift"], cmd: ["cmd", "command", ...(osName === "macos" ? [] : ["super", "win"])] } as const;

const MOD_ORDER = ["ctrl", "alt", "shift", "cmd"] as const;

const KEY_SIGNS: Record<string, string> = {
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  backspace: "⌫",
  delete: "⌦",
  enter: "Enter",
  esc: "Esc",
  tab: "Tab",
  space: "Space",
  home: "Home",
  end: "End",
  pageup: "Page Up",
  pagedown: "Page Down",
  "1..9": "1~9",
};

const OTHER_KEYS: Record<string, string> = { backspace: "Backspace", delete: "Delete" };

const TYPED_SIGNS: Record<string, string> = { "⌃": "ctrl", "⌥": "alt", "⇧": "shift", "⌘": "cmd", "↑": "up", "↓": "down", "←": "left", "→": "right", "⌫": "backspace", "⌦": "delete" };

interface KeyParts {
  prefix: boolean;
  mods: (typeof MOD_ORDER)[number][];
  key: string;
}

function keyParts(label: string): KeyParts | null {
  const prefix = label.startsWith("prefix+");
  const body = prefix ? label.slice("prefix+".length) : label;
  const ranged = /(^|\+)1\.\.9$/.test(body);
  const combo = parseCombo(ranged ? body.replace(/1\.\.9$/, "1") : body);
  if (!combo) return null;
  const back = combo.key === "backtab";
  return { prefix, mods: MOD_ORDER.filter((mod) => combo.mods[mod] || (mod === "shift" && back)), key: ranged ? "1..9" : back ? "tab" : combo.key === " " ? "space" : combo.key };
}

function repeatedMods(label: string): KeyParts["mods"] | null {
  const mods = label.split(" ").map(modifierToken);
  return mods.every((mod) => mod !== null) ? mods : null;
}

function otherKeyText(label: string): string {
  const repeated = repeatedMods(label);
  if (repeated) return repeated.map((mod) => OTHER_MODS[mod]).join(" ");
  const parts = keyParts(label);
  if (!parts) return label;
  return `${parts.prefix ? "prefix " : ""}${[...parts.mods.map((mod) => OTHER_MODS[mod]), OTHER_KEYS[parts.key] ?? KEY_SIGNS[parts.key] ?? parts.key.toUpperCase()].join("+")}`;
}

function oneKeyText(label: string): string {
  if (osName !== "macos") return otherKeyText(label);
  const repeated = repeatedMods(label);
  if (repeated) return repeated.map((mod) => MOD_SIGNS[mod]).join(" ");
  const parts = keyParts(label);
  if (!parts) return label;
  return `${parts.prefix ? "prefix " : ""}${parts.mods.map((mod) => MOD_SIGNS[mod]).join("")}${KEY_SIGNS[parts.key] ?? parts.key.toUpperCase()}`;
}

export function keyText(labels: string): string {
  return labels.split(" / ").map(oneKeyText).join(" / ");
}

function keyWords(label: string): string[] {
  const parts = keyParts(label);
  const mods = parts?.mods ?? repeatedMods(label);
  if (!mods) return label.toLowerCase().split(/[+\s]+/);
  const words = [...(parts?.prefix ? ["prefix"] : []), ...mods.flatMap((mod) => MOD_WORDS[mod])];
  if (!parts) return words;
  if (parts.key === "1..9") return [...words, "1..9", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
  return [...words, parts.key, ...Object.keys(NAMED).filter((name) => name !== " " && NAMED[name] === parts.key)];
}

export function keyMatches(labels: string, query: string): boolean {
  const typed = query
    .trim()
    .toLowerCase()
    .replace(/1[~-]9/g, "1..9")
    .replace(/[⌃⌥⇧⌘↑↓←→⌫⌦]/g, (sign) => `+${TYPED_SIGNS[sign]}+`);
  const tokens = typed.split(/[+\s]+/).filter(Boolean);
  if (tokens.length === 0) return typed !== "" && labels.includes(typed);
  return labels.split(" / ").some((label) => {
    const words = keyWords(label);
    return tokens.every((token) => words.some((word) => (token.length === 1 ? word === token : word.startsWith(token))));
  });
}

export function comboId(combo: Combo): string {
  const n = normalize(combo);
  return `${n.mods.ctrl ? "C" : ""}${n.mods.alt ? "A" : ""}${n.mods.shift ? "S" : ""}${n.mods.cmd ? "M" : ""}:${n.key}`;
}

function parseBindingString(raw: string): Binding[] | null {
  const trimmed = raw.trim();
  const prefix = trimmed.startsWith("prefix+");
  const body = prefix ? trimmed.slice("prefix+".length) : trimmed;
  if (body.split("+").some((p) => p.trim() === "1..9")) {
    const mods: Mods = { ...NO_MODS };
    let ranges = 0;
    for (const part of body.split("+")) {
      const t = part.trim();
      if (t === "1..9") ranges++;
      else {
        const m = modifierToken(t);
        if (!m) return null;
        mods[m] = true;
      }
    }
    if (ranges !== 1) return null;
    return [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => {
      const combo = { key: String(n), mods: { ...mods } };
      return { prefix, combo, label: prefix ? `prefix+${formatCombo(combo)}` : formatCombo(combo) };
    });
  }
  const combo = parseCombo(body);
  if (!combo) return null;
  return [{ prefix, combo, label: prefix ? `prefix+${formatCombo(combo)}` : formatCombo(combo) }];
}

function values(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  return [];
}

function isUnmodifiedPrintable(combo: Combo): boolean {
  const m = combo.mods;
  return !m.ctrl && !m.alt && !m.cmd && [...combo.key].length === 1;
}

export const ACTION_FIELDS = [
  "help",
  "settings",
  "new_workspace",
  "new_worktree",
  "open_worktree",
  "remove_worktree",
  "rename_workspace",
  "close_workspace",
  "workspace_picker",
  "goto",
  "dashboard",
  "detach",
  "reload_config",
  "open_notification_target",
  "previous_workspace",
  "next_workspace",
  "previous_agent",
  "next_agent",
  "next_waiting",
  "focus_agent",
  "new_tab",
  "rename_tab",
  "previous_tab",
  "next_tab",
  "move_tab_previous",
  "move_tab_next",
  "switch_tab",
  "switch_workspace",
  "close_tab",
  "reopen_tab",
  "rename_pane",
  "edit_scrollback",
  "clear_pane",
  "copy_mode",
  "focus_pane_left",
  "focus_pane_down",
  "focus_pane_up",
  "focus_pane_right",
  "swap_pane_left",
  "swap_pane_down",
  "swap_pane_up",
  "swap_pane_right",
  "last_pane",
  "cycle_pane_next",
  "cycle_pane_previous",
  "split_vertical",
  "split_horizontal",
  "close_pane",
  "clone_session",
  "clone_session_right",
  "clone_session_down",
  "clone_session_tab",
  "zoom",
  "resize_mode",
  "resize_pane_left",
  "resize_pane_down",
  "resize_pane_up",
  "resize_pane_right",
  "toggle_sidebar",
  "toggle_side",
  "side_files",
  "side_folder",
  "side_changes",
  "side_console",
  "side_tasks",
  "side_next_view",
  "side_previous_view",
] as const;

const INDEXED_FIELDS = new Set(["focus_agent", "switch_tab", "switch_workspace"]);
const NAVIGATE_FIELDS = [
  "navigate_workspace_up",
  "navigate_workspace_down",
  "navigate_pane_left",
  "navigate_pane_down",
  "navigate_pane_up",
  "navigate_pane_right",
] as const;
const LEGACY_INDEXED: Record<string, "tabs" | "workspaces" | "agents"> = { switch_tab: "tabs", switch_workspace: "workspaces", focus_agent: "agents" };

type Source = "user" | "default";

interface Registry {
  prefixIds: Set<string>;
  prefixSource: Source;
  direct: Map<string, { field: string; source: Source }>;
  prefixed: Map<string, { field: string; source: Source }>;
  taken: TakenKey[];
}

function newRegistry(prefixes: Combo[], prefixSource: Source): Registry {
  const registry: Registry = { prefixIds: new Set(prefixes.map(comboId)), prefixSource, direct: new Map(), prefixed: new Map(), taken: [] };
  for (const p of prefixes) registry.direct.set(comboId(p), { field: "keys.prefix", source: prefixSource });
  return registry;
}

function reject(field: string, binding: Binding, registry: Registry, diagnostics: string[], source: Source): boolean {
  if (binding.prefix && registry.prefixIds.has(comboId(binding.combo))) {
    if (source === "default" && registry.prefixSource === "user") return true;
    diagnostics.push(`reserved keybinding: ${field} = "${binding.label}" uses keys.prefix as the prefix-mode key; pressing the prefix twice sends a literal prefix key, so this binding is disabled`);
    return true;
  }
  const table = binding.prefix ? registry.prefixed : registry.direct;
  const first = table.get(comboId(binding.combo));
  if (first) {
    if (source === "default" && first.source === "user") {
      registry.taken.push({ field, label: binding.label, by: first.field });
      return true;
    }
    diagnostics.push(`${binding.label}: kept ${first.field}, disabled ${field}`);
    return true;
  }
  if (!binding.prefix && isUnmodifiedPrintable(binding.combo)) {
    diagnostics.push(`unsafe direct keybinding: ${field} = "${binding.label}" would intercept typing; use "prefix+${binding.label}" to require the prefix; disabling binding`);
    return true;
  }
  return false;
}

function register(binding: Binding, field: string, registry: Registry, source: Source): void {
  (binding.prefix ? registry.prefixed : registry.direct).set(comboId(binding.combo), { field, source });
}

export interface SuggestedKey {
  key: string | string[];
  action: string;
  title: string;
  fromUser?: boolean;
}

export function resolveKeymap(config: HandlerConfig, userFields: string[], defaults: Record<string, unknown>, suggested: SuggestedKey[] = []): ResolvedKeymap {
  const keys = config.keys as Record<string, unknown>;
  const diagnostics: string[] = [];
  const prefixes: Combo[] = [];
  for (const raw of values(keys.prefix)) {
    const combo = parseCombo(raw);
    if (!combo) diagnostics.push(`invalid keybinding: keys.prefix = "${raw}"; ignoring prefix`);
    else if (!prefixes.some((p) => comboId(p) === comboId(combo))) prefixes.push(combo);
  }
  if (prefixes.length === 0) {
    diagnostics.push("invalid keybinding: keys.prefix; using fallback ctrl+b");
    prefixes.push({ key: "b", mods: { ...NO_MODS, ctrl: true } });
  }
  const prefixSource: Source = userFields.includes("prefix") ? "user" : "default";
  const registry = newRegistry(prefixes, prefixSource);
  const navRegistry = newRegistry(prefixes, prefixSource);
  for (const reserved of ["esc", "enter", "tab", "backtab", "left", "right", "1", "2", "3", "4", "5", "6", "7", "8", "9"]) {
    navRegistry.direct.set(comboId({ key: reserved, mods: { ...NO_MODS } }), { field: "navigate reserved keys", source: "default" });
  }
  const actions = new Map<string, Binding[]>();
  const indexed = new Map<string, { binding: Binding; index: number }[]>();
  const navigate = new Map<string, Binding[]>();
  const commands: ResolvedKeymap["commands"] = [];

  const sourceOf = (field: string): Source => (userFields.includes(field) ? "user" : "default");
  const configured = (field: string, source: Source): unknown => (source === "user" ? keys[field] : defaults[field]);

  const suggest = ({ key, action, title }: SuggestedKey, source: Source) => {
    const field = `plugin action ${action}`;
    const bindings: Binding[] = [];
    for (const raw of values(key)) {
      const parsed = raw.trim() ? parseBindingString(raw) : [];
      if (source === "user" && raw.trim() && parsed?.length !== 1) diagnostics.push(`invalid keybinding: ${field} = "${raw}"; disabling binding`);
      if (parsed?.length !== 1 || reject(field, parsed[0]!, registry, source === "user" ? diagnostics : [], source)) continue;
      register(parsed[0]!, field, registry, source);
      bindings.push(parsed[0]!);
    }
    if (bindings.length > 0) commands.push({ bindings, command: { key, type: "plugin_action", command: action, description: title, width: null, height: null }, label: bindings[0]!.label });
  };

  for (const source of ["user", "default"] as Source[]) {
    for (const field of NAVIGATE_FIELDS) {
      if (sourceOf(field) !== source) continue;
      const out: Binding[] = [];
      for (const raw of values(configured(field, source))) {
        if (!raw.trim()) continue;
        const parsed = parseBindingString(raw);
        if (!parsed || parsed.length !== 1) {
          diagnostics.push(`invalid keybinding: keys.${field} = "${raw}"; disabling binding`);
          continue;
        }
        const binding = parsed[0]!;
        if (binding.prefix) {
          diagnostics.push(`navigate keybinding must not include prefix: keys.${field} = "${binding.label}"; disabling binding`);
          continue;
        }
        if (binding.combo.key === "esc") {
          diagnostics.push(`navigate keybinding cannot use esc: keys.${field} = "${binding.label}"; disabling binding`);
          continue;
        }
        const first = navRegistry.direct.get(comboId(binding.combo));
        if (first) {
          if (!(source === "default" && first.source === "user")) diagnostics.push(`${binding.label}: kept ${first.field}, disabled keys.${field}`);
          continue;
        }
        register(binding, `keys.${field}`, navRegistry, source);
        out.push(binding);
      }
      navigate.set(field, out);
    }
    for (const field of ACTION_FIELDS) {
      if (sourceOf(field) !== source) continue;
      const legacyKey = LEGACY_INDEXED[field];
      if (source === "default" && legacyKey && config.keys.indexed[legacyKey].trim() !== "") continue;
      const isIndexed = INDEXED_FIELDS.has(field);
      const plain: Binding[] = [];
      const idx: { binding: Binding; index: number }[] = [];
      for (const raw of values(configured(field, source))) {
        if (!raw.trim()) continue;
        const parsed = parseBindingString(raw);
        if (!parsed) {
          diagnostics.push(`invalid keybinding: keys.${field} = "${raw}"; disabling binding`);
          continue;
        }
        if (parsed.length > 1 && !isIndexed) {
          diagnostics.push(`range keybinding is only valid for indexed actions: keys.${field} = "${raw}"; disabling binding`);
          continue;
        }
        for (const binding of parsed) {
          if (isIndexed && !/^[1-9]$/.test(binding.combo.key)) {
            diagnostics.push(`indexed keybinding must use 1..9: keys.${field} = "${binding.label}"; disabling binding`);
            continue;
          }
          if (reject(`keys.${field}`, binding, registry, diagnostics, source)) continue;
          register(binding, `keys.${field}`, registry, source);
          if (isIndexed) idx.push({ binding, index: Number(binding.combo.key) });
          else plain.push(binding);
        }
      }
      if (isIndexed) indexed.set(field, idx);
      else actions.set(field, plain);
    }
    if (sourceOf("indexed") === source) {
      for (const [field, legacy] of Object.entries(LEGACY_INDEXED)) {
        const label = config.keys.indexed[legacy].trim();
        if (!label) continue;
        const mods = parseModifierList(label);
        if (!mods) {
          diagnostics.push(`invalid indexed keybinding: keys.indexed.${legacy} = "${label}"; disabling binding`);
          continue;
        }
        const list = indexed.get(field) ?? [];
        for (let n = 1; n <= 9; n++) {
          const binding: Binding = { prefix: false, combo: { key: String(n), mods: { ...mods } }, label: `${label}+${n}` };
          if (reject(`keys.indexed.${legacy}`, binding, registry, diagnostics, source)) continue;
          register(binding, `keys.indexed.${legacy}`, registry, source);
          list.push({ binding, index: n });
        }
        indexed.set(field, list);
      }
    }
    if (source === "user") {
      config.keys.command.forEach((command, index) => {
        if (!command.command.trim()) {
          diagnostics.push(`empty custom command: keys.command[${index}].command; disabling custom command`);
          return;
        }
        const bindings: Binding[] = [];
        for (const raw of values(command.key)) {
          if (!raw.trim()) continue;
          const parsed = parseBindingString(raw);
          if (!parsed || parsed.length !== 1) {
            diagnostics.push(`invalid keybinding: keys.command[${index}].key = "${raw}"; disabling binding`);
            continue;
          }
          const binding = parsed[0]!;
          if (reject(`keys.command[${index}].key`, binding, registry, diagnostics, "user")) continue;
          register(binding, `keys.command[${index}].key`, registry, "user");
          bindings.push(binding);
        }
        if (bindings.length === 0) return;
        if (command.type !== "popup" && (command.width !== null || command.height !== null)) {
          diagnostics.push(`popup size on non-popup custom command: keys.command[${index}]; ignoring width and height`);
        }
        commands.push({ bindings, command, label: bindings[0]!.label });
      });
    }
    for (const entry of suggested) if ((entry.fromUser ? "user" : "default") === source) suggest(entry, source);
  }
  const prefixLabel = formatCombo(prefixes[0]!);
  return { prefixes, prefixLabel, actions, indexed, navigate, commands, diagnostics, taken: registry.taken };
}
