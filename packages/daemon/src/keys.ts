import { ApiFailure } from "./state.js";

interface Mods {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

const NAMED_CHARS: Record<string, string> = {
  space: " ",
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
};

const CURSOR_KEYS: Record<string, string> = { up: "A", down: "B", right: "C", left: "D", home: "H", end: "F" };
const TILDE_KEYS: Record<string, number> = { insert: 2, delete: 3, pageup: 5, pagedown: 6 };
const FUNCTION_KEYS: Record<number, string> = {
  1: "\x1bOP",
  2: "\x1bOQ",
  3: "\x1bOR",
  4: "\x1bOS",
  5: "\x1b[15~",
  6: "\x1b[17~",
  7: "\x1b[18~",
  8: "\x1b[19~",
  9: "\x1b[20~",
  10: "\x1b[21~",
  11: "\x1b[23~",
  12: "\x1b[24~",
};

function modifierParam(mods: Mods): number {
  return 1 + (mods.shift ? 1 : 0) + (mods.alt ? 2 : 0) + (mods.ctrl ? 4 : 0);
}

function encodeChar(ch: string, mods: Mods): string {
  let out = mods.shift && ch.length === 1 ? ch.toUpperCase() : ch;
  if (mods.ctrl) {
    const code = ch.toLowerCase().charCodeAt(0);
    if (code >= 97 && code <= 122) out = String.fromCharCode(code - 96);
    else if (ch === " " || ch === "@") out = "\x00";
    else if (ch === "[") out = "\x1b";
    else if (ch === "\\") out = "\x1c";
    else if (ch === "]") out = "\x1d";
    else if (ch === "^") out = "\x1e";
    else if (ch === "_" || ch === "-") out = "\x1f";
  }
  return mods.alt ? `\x1b${out}` : out;
}

export function encodeKey(spec: string): string {
  const trimmed = spec.trim();
  const normalized = trimmed === "C-c" || trimmed === "c-c" ? "ctrl+c" : trimmed === "+" ? "plus" : trimmed;
  const parts = normalized.endsWith("++") ? [...normalized.slice(0, -2).split("+"), "plus"] : normalized.split("+");
  const mods: Mods = { ctrl: false, alt: false, shift: false };
  let key: string | null = null;
  for (const raw of parts) {
    const part = raw.trim();
    if (part.length === 0) throw new ApiFailure("invalid_key", `unsupported key ${spec}`);
    const lower = part.toLowerCase();
    if (lower === "ctrl" || lower === "control") mods.ctrl = true;
    else if (lower === "alt" || lower === "option" || lower === "meta") mods.alt = true;
    else if (lower === "shift") mods.shift = true;
    else if (key !== null) throw new ApiFailure("invalid_key", `unsupported key ${spec}`);
    else key = part;
  }
  if (key === null) throw new ApiFailure("invalid_key", `unsupported key ${spec}`);
  const lower = key.toLowerCase();
  const param = modifierParam(mods);

  if (lower === "enter" || lower === "return") return mods.alt ? "\x1b\r" : "\r";
  if (lower === "esc" || lower === "escape") return "\x1b";
  if (lower === "tab") return mods.shift ? "\x1b[Z" : "\t";
  if (lower === "backspace" || lower === "bs") return mods.alt ? "\x1b\x7f" : mods.ctrl ? "\x08" : "\x7f";
  const cursor = CURSOR_KEYS[lower];
  if (cursor) return param > 1 ? `\x1b[1;${param}${cursor}` : `\x1b[${cursor}`;
  const tilde = TILDE_KEYS[lower];
  if (tilde) return param > 1 ? `\x1b[${tilde};${param}~` : `\x1b[${tilde}~`;
  const named = NAMED_CHARS[lower];
  if (named !== undefined) return encodeChar(named, mods);
  if ([...key].length === 1) {
    if (/[A-Z]/.test(key)) mods.shift = true;
    return encodeChar(key.toLowerCase() === key ? key : key.toLowerCase(), mods);
  }
  if (/^f\d{1,2}$/.test(lower)) {
    const fn = FUNCTION_KEYS[Number(lower.slice(1))];
    if (fn) return fn;
  }
  throw new ApiFailure("invalid_key", `unsupported key ${spec}`);
}

export function keysToText(keys: unknown): string {
  if (!Array.isArray(keys)) throw new ApiFailure("invalid_params", "keys must be an array");
  return keys.map((key) => encodeKey(String(key))).join("");
}
