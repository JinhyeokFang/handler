import { osName } from "@handler/shared/os-name";
import { comboId, formatCombo, parseCombo, type Binding, type Combo, type Mods, type ResolvedKeymap } from "@handler/shared/keymap";

export { ACTION_FIELDS, formatCombo, keyMatches, keyText, parseCombo, resolveKeymap } from "@handler/shared/keymap";
export type { ActionName, Binding, Combo, Mods, ResolvedKeymap, SuggestedKey, TakenKey } from "@handler/shared/keymap";

const CODE_KEYS: Record<string, string> = {
  Enter: "enter",
  NumpadEnter: "enter",
  Escape: "esc",
  Tab: "tab",
  Backspace: "backspace",
  Delete: "delete",
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  Space: " ",
};

const CODE_PUNCT: Record<string, [string, string]> = {
  Minus: ["-", "_"],
  Equal: ["=", "+"],
  BracketLeft: ["[", "{"],
  BracketRight: ["]", "}"],
  Backslash: ["\\", "|"],
  Semicolon: [";", ":"],
  Quote: ["'", '"'],
  Comma: [",", "<"],
  Period: [".", ">"],
  Slash: ["/", "?"],
  Backquote: ["`", "~"],
  Digit1: ["1", "!"],
  Digit2: ["2", "@"],
  Digit3: ["3", "#"],
  Digit4: ["4", "$"],
  Digit5: ["5", "%"],
  Digit6: ["6", "^"],
  Digit7: ["7", "&"],
  Digit8: ["8", "*"],
  Digit9: ["9", "("],
  Digit0: ["0", ")"],
};

export function eventCombos(event: KeyboardEvent): Combo[] {
  const mods: Mods = { ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, cmd: event.metaKey };
  const named = CODE_KEYS[event.code];
  if (named) {
    if (named === "tab" && mods.shift) return [{ key: "backtab", mods: { ...mods, shift: false } }];
    return [{ key: named, mods }];
  }
  if (/^F\d{1,2}$/.test(event.code)) return [{ key: event.code.toLowerCase(), mods }];
  if (/^Key[A-Z]$/.test(event.code)) return [{ key: event.code.slice(3).toLowerCase(), mods }];
  const punct = CODE_PUNCT[event.code];
  if (punct) {
    const out: Combo[] = [{ key: punct[0], mods }];
    if (mods.shift) out.push({ key: punct[1], mods: { ...mods, shift: false } });
    return out;
  }
  if ([...event.key].length === 1) return [{ key: event.key.toLowerCase(), mods }];
  return [];
}

export function latinKey(event: Pick<KeyboardEvent, "key" | "code" | "shiftKey" | "altKey">): string | null {
  if (event.altKey || (event.key !== "Process" && ([...event.key].length !== 1 || event.key <= "~"))) return null;
  if (/^Key[A-Z]$/.test(event.code)) return event.shiftKey ? event.code.slice(3) : event.code.slice(3).toLowerCase();
  return CODE_PUNCT[event.code]?.[event.shiftKey ? 1 : 0] ?? null;
}

const typedKeys = new WeakMap<KeyboardEvent, string>();

export function readAsLatin(event: KeyboardEvent): void {
  const key = latinKey(event);
  if (key === null) return;
  typedKeys.set(event, event.key);
  Object.defineProperty(event, "key", { value: key });
}

export function typedKey(event: KeyboardEvent): string {
  return typedKeys.get(event) ?? event.key;
}

export function isModifierOnly(event: KeyboardEvent): boolean {
  return ["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "OS"].includes(event.key);
}

export function matches(binding: Binding, combos: Combo[], prefix: boolean): boolean {
  if (binding.prefix !== prefix) return false;
  const id = comboId(binding.combo);
  return combos.some((c) => comboId(c) === id);
}

export function matchesCombo(combo: Combo, combos: Combo[]): boolean {
  const id = comboId(combo);
  return combos.some((c) => comboId(c) === id);
}

export function prefixRhsLabel(bindings: Binding[] | undefined): string {
  const b = bindings?.find((x) => x.prefix);
  return b ? b.label.slice("prefix+".length) : "unset";
}

export function comboToBytes(combo: Combo): string {
  if (combo.mods.ctrl && /^[a-z]$/.test(combo.key)) return String.fromCharCode(combo.key.charCodeAt(0) - 96);
  if (combo.mods.ctrl && combo.key === " ") return "\x00";
  if (combo.key === "esc") return "\x1b";
  if (combo.key === "enter") return "\r";
  if (combo.key === "tab") return "\t";
  if ([...combo.key].length === 1) return combo.mods.shift ? combo.key.toUpperCase() : combo.key;
  return "";
}

export interface HostKey {
  combo: Combo;
  prefixed: Combo;
}

export const GHOSTTY_HOST_KEYS: { from: string; to: string }[] = [
  { from: "cmd+0", to: "0" },
  { from: "cmd+t", to: "c" },
  { from: "cmd+r", to: "r" },
  { from: "ctrl+tab", to: "n" },
  { from: "ctrl+shift+tab", to: "p" },
  { from: "cmd+e", to: "shift+f" },
  { from: "cmd+g", to: "ctrl+g" },
  { from: "cmd+i", to: "shift+i" },
  { from: "cmd+shift+e", to: "shift+v" },
  { from: "cmd+y", to: "y" },
  { from: "cmd+shift+y", to: "shift+y" },
  { from: "cmd+[", to: "shift+h" },
  { from: "cmd+]", to: "shift+l" },
  { from: "cmd+j", to: "t" },
  { from: "cmd+shift+f", to: "shift+m" },
  { from: "cmd+shift+g", to: "shift+z" },
  { from: "cmd+shift+u", to: "shift+u" },
  { from: "cmd+d", to: "d" },
  { from: "cmd+shift+a", to: "shift+a" },
  { from: "cmd+shift+d", to: "shift+c" },
  { from: "cmd+shift+b", to: "shift+b" },
];

const OTHER_HOST_KEYS: typeof GHOSTTY_HOST_KEYS = [
  { from: "alt+0", to: "0" },
  { from: "ctrl+tab", to: "n" },
  { from: "ctrl+shift+tab", to: "p" },
];

const HOST_KEYS: HostKey[] = (osName === "macos" ? GHOSTTY_HOST_KEYS : OTHER_HOST_KEYS).map(({ from, to }) => ({ combo: parseCombo(from)!, prefixed: parseCombo(to)! }));

export function hostKeys(): HostKey[] {
  return HOST_KEYS;
}

function allBindings(km: ResolvedKeymap): Binding[] {
  return [...[...km.actions.values()].flat(), ...[...km.indexed.values()].flat().map(({ binding }) => binding), ...km.commands.flatMap(({ bindings }) => bindings)];
}

export function workingLabels(km: ResolvedKeymap, bindings: Binding[]): string[] {
  const all = allBindings(km);
  const hosts = HOST_KEYS.filter(({ prefixed }) => all.some((binding) => matches(binding, [prefixed], true)));
  const direct = [
    ...hosts.filter(({ prefixed }) => bindings.some((binding) => matches(binding, [prefixed], true))).map(({ combo }) => formatCombo(combo)),
    ...bindings.filter((binding) => !binding.prefix && !hosts.some(({ combo }) => matchesCombo(combo, [binding.combo]))).map((binding) => binding.label),
  ];
  return [...new Set([...direct, ...bindings.filter((binding) => binding.prefix).map((binding) => binding.label)])];
}
