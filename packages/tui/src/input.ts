import { StringDecoder } from "node:string_decoder";
import type { Combo, Mods } from "@handler/shared/keymap";

export interface KeyPress {
  type: "key";
  key: string;
  mods: Mods;
  text: string;
}

export interface MousePress {
  type: "mouse";
  action: "down" | "up" | "drag" | "move" | "wheel";
  button: "left" | "middle" | "right" | "none";
  direction: "up" | "down" | null;
  x: number;
  y: number;
  mods: Mods;
}

export type Input = KeyPress | MousePress | { type: "paste"; text: string } | { type: "focus"; on: boolean } | { type: "answer"; kind: "ready" | "kitty" } | { type: "answer"; kind: "graphics"; id: number; said: string } | { type: "answer"; kind: "cell" | "screen"; width: number; height: number };

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const LETTER_KEYS: Record<string, string> = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end", P: "f1", Q: "f2", R: "f3", S: "f4" };
const TILDE_KEYS: Record<number, string> = { 1: "home", 2: "insert", 3: "delete", 4: "end", 5: "pageup", 6: "pagedown", 7: "home", 8: "end", 11: "f1", 12: "f2", 13: "f3", 14: "f4", 15: "f5", 17: "f6", 18: "f7", 19: "f8", 20: "f9", 21: "f10", 23: "f11", 24: "f12" };
const CODE_KEYS: Record<number, string> = { 8: "backspace", 9: "tab", 13: "enter", 27: "esc", 127: "backspace", 57414: "enter" };
const JAMO = "\u3141\u3160\u314a\u3147\u3137\u3139\u314e\u3157\u3151\u3153\u314f\u3163\u3161\u315c\u3150\u3154\u3142\u3131\u3134\u3145\u3155\u314d\u3148\u314c\u315b\u314b";
const SHIFTED_JAMO: Record<string, string> = { "\u3143": "q", "\u3149": "w", "\u3138": "e", "\u3132": "r", "\u3146": "t", "\u3152": "o", "\u3156": "p" };

export const NO_MODS: Mods = { ctrl: false, alt: false, shift: false, cmd: false };

function modsOf(param: number): Mods {
  const bits = Math.max(0, param - 1);
  return { shift: (bits & 1) !== 0, alt: (bits & 2) !== 0, ctrl: (bits & 4) !== 0, cmd: (bits & 8) !== 0 };
}

export function press(key: string, mods: Partial<Mods> = {}, text = ""): KeyPress {
  return { type: "key", key, mods: { ...NO_MODS, ...mods }, text };
}

export function held(char: string, mods: Partial<Mods>): KeyPress {
  return charPress(char, mods);
}

function charPress(typed: string, mods: Partial<Mods> = {}): KeyPress {
  const char = mods.ctrl || mods.alt || mods.cmd ? (latinOf(typed) ?? typed) : typed;
  const upper = /^\p{Lu}$/u.test(char);
  const all = { ...NO_MODS, ...mods, shift: upper || (mods.shift ?? false) };
  const free = !all.ctrl && !all.alt && !all.cmd;
  return { type: "key", key: upper ? char.toLowerCase() : char, mods: all, text: free ? (all.shift && !upper && /^[a-z]$/.test(char) ? char.toUpperCase() : char) : "" };
}

function controlPress(char: string): KeyPress {
  const code = char.charCodeAt(0);
  if (code === 0x0d) return press("enter");
  if (code === 0x09) return press("tab");
  if (code === 0x1b) return press("esc");
  if (code === 0x7f || code === 0x08) return press("backspace", { ctrl: code === 0x08 });
  if (code === 0) return press(" ", { ctrl: true });
  if (code < 0x1b) return press(String.fromCharCode(code + 96), { ctrl: true });
  return press({ 0x1c: "\\", 0x1d: "]", 0x1e: "^" }[code] ?? "_", { ctrl: true });
}

export function latinOf(char: string): string | null {
  const index = JAMO.indexOf(char);
  return char && index >= 0 ? String.fromCharCode(97 + index) : (SHIFTED_JAMO[char] ?? null);
}

export function combosOf({ key, mods }: KeyPress): Combo[] {
  if (key === "tab" && mods.shift) return [{ key: "backtab", mods: { ...mods, shift: false } }];
  const latin = latinOf(key);
  if (latin) return [{ key: latin, mods: { ...mods, shift: mods.shift || key in SHIFTED_JAMO } }];
  const letter = /^[a-z]$/.test(key) || key.length > 1;
  return [{ key, mods: letter ? mods : { ...mods, shift: false } }];
}

export class InputReader {
  private readonly decoder = new StringDecoder("utf8");
  private held = "";
  private pasting: string[] | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly emit: (input: Input) => void,
    private readonly waitMs = 60,
  ) {}

  push(chunk: Buffer | string): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.held += typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    this.read();
    if (this.held && !this.pasting) this.timer = setTimeout(() => this.release(), this.waitMs);
  }

  release(): void {
    this.timer = null;
    while (this.held && !this.pasting) {
      const [first, second] = this.held;
      if (first === "\x1b" && second !== undefined && second !== "\x1b") {
        this.held = this.held.slice(2);
        this.emit(second < " " ? { ...controlPress(second), mods: { ...controlPress(second).mods, alt: true } } : charPress(second, { alt: true }));
      } else {
        this.held = this.held.slice(first!.length);
        this.emit(first! < " " || first === "\x7f" ? controlPress(first!) : charPress(first!));
      }
      this.read();
    }
  }

  private read(): void {
    while (this.held) {
      if (this.pasting) {
        const end = this.held.indexOf(PASTE_END);
        if (end < 0) {
          const keep = Math.max(0, this.held.length - PASTE_END.length + 1);
          this.pasting.push(this.held.slice(0, keep));
          this.held = this.held.slice(keep);
          return;
        }
        const text = this.pasting.join("") + this.held.slice(0, end);
        this.pasting = null;
        this.held = this.held.slice(end + PASTE_END.length);
        this.emit({ type: "paste", text: text.replace(/\r\n?/g, "\n") });
        continue;
      }
      if (this.held[0] !== "\x1b") {
        const [char] = this.held;
        this.held = this.held.slice(char!.length);
        this.emit(char! < " " || char === "\x7f" ? controlPress(char!) : charPress(char!));
        continue;
      }
      if (this.held.length === 1) return;
      if (this.held.startsWith(PASTE_START)) {
        this.pasting = [];
        this.held = this.held.slice(PASTE_START.length);
        continue;
      }
      const taken = this.sequence();
      if (taken === 0) return;
      this.held = this.held.slice(taken);
    }
  }

  private sequence(): number {
    const { held } = this;
    const lead = held[1]!;
    if (lead === "[") {
      const legacy = /^\x1b\[M([\s\S]{3})/.exec(held);
      if (legacy) {
        const [button, x, y] = [...legacy[1]!].map((char) => char.charCodeAt(0) - 32) as [number, number, number];
        this.mouse(button, x, y, (button & 3) === 3 && button < 64);
        return legacy[0].length;
      }
      if (held.startsWith("\x1b[M")) return 0;
      const match = /^\x1b\[([\x30-\x3f]*)([\x20-\x2f]*)([\x40-\x7e])/.exec(held);
      if (!match) return /^\x1b\[[\x20-\x3f]*$/.test(held) ? 0 : 2;
      this.csi(match[1]!, match[3]!);
      return match[0].length;
    }
    if (lead === "O") {
      if (held.length < 3) return 0;
      const key = LETTER_KEYS[held[2]!];
      if (key) this.emit(press(key));
      else if (held[2] === "M") this.emit(press("enter"));
      return 3;
    }
    if (lead === "]" || lead === "P" || lead === "_") {
      const match = /^\x1b[\]P_][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(held);
      const graphics = match && /^\x1b_G([^;]*);([^\x1b]*)/.exec(match[0]);
      if (graphics) this.emit({ type: "answer", kind: "graphics", id: Number(/(?:^|,)i=(\d+)/.exec(graphics[1]!)?.[1] ?? 0), said: graphics[2]! });
      if (match) return match[0].length;
      return held.length < 4096 && /^\x1b[\]P_][^\x07\x1b]{2,}/.test(held) ? 0 : held.length < 4 ? 0 : 2;
    }
    if (lead === "\x1b") {
      this.emit(press("esc"));
      return 1;
    }
    const [char] = held.slice(1);
    const key = char! < " " || char === "\x7f" ? controlPress(char!) : charPress(char!, { alt: true });
    this.emit({ ...key, mods: { ...key.mods, alt: true } });
    return 1 + char!.length;
  }

  private csi(body: string, final: string): void {
    if (body[0] === "<" && (final === "M" || final === "m")) {
      const [button = 0, x = 1, y = 1] = body.slice(1).split(";").map(Number);
      return this.mouse(button, x, y, final === "m");
    }
    if (body[0] === "?") {
      if (final === "u") this.emit({ type: "answer", kind: "kitty" });
      return;
    }
    if (final === "n") {
      if (body === "0") this.emit({ type: "answer", kind: "ready" });
      return;
    }
    if (final === "t") {
      const [kind, height = 0, width = 0] = body.split(";").map(Number);
      if ((kind === 4 || kind === 6) && width > 0 && height > 0) this.emit({ type: "answer", kind: kind === 6 ? "cell" : "screen", width, height });
      return;
    }
    if (final === "I" || final === "O") {
      if (body === "") this.emit({ type: "focus", on: final === "I" });
      return;
    }
    const fields = body.split(";").map((field) => field.split(":").map((part) => (part === "" ? NaN : Number(part))));
    const [code = NaN] = fields[0] ?? [];
    const [mod = 1, event = 1] = fields[1] ?? [];
    const mods = modsOf(Number.isNaN(mod) ? 1 : mod);
    if (event === 3) return;
    if (final === "Z") return this.emit(press("tab", { ...mods, shift: true }));
    if (final === "u") return this.coded(code, mods);
    if (final === "~") {
      if (code === 27 && fields[2]) return this.coded(fields[2][0]!, mods);
      const key = TILDE_KEYS[code];
      if (key) this.emit(press(key, mods));
      return;
    }
    const key = LETTER_KEYS[final];
    if (key) this.emit(press(key, mods));
  }

  private coded(code: number, mods: Mods): void {
    const key = CODE_KEYS[code];
    if (key) return this.emit(press(key, mods));
    if (Number.isNaN(code) || (code >= 57344 && code <= 63743)) return;
    this.emit(charPress(String.fromCodePoint(code), mods));
  }

  private mouse(code: number, x: number, y: number, up: boolean): void {
    const mods: Mods = { shift: (code & 4) !== 0, alt: (code & 8) !== 0, ctrl: (code & 16) !== 0, cmd: false };
    const button = (["left", "middle", "right", "none"] as const)[code & 3]!;
    const place = { x: x - 1, y: y - 1, mods };
    if (code & 64) return this.emit({ type: "mouse", action: "wheel", button: "none", direction: code & 1 ? "down" : "up", ...place });
    const action = up ? "up" : code & 32 ? (button === "none" ? "move" : "drag") : "down";
    this.emit({ type: "mouse", action, button, direction: null, ...place });
  }
}

const CURSOR: Record<string, string> = { up: "A", down: "B", right: "C", left: "D", home: "H", end: "F" };
const TILDE: Record<string, number> = { insert: 2, delete: 3, pageup: 5, pagedown: 6, f5: 15, f6: 17, f7: 18, f8: 19, f9: 20, f10: 21, f11: 23, f12: 24 };
const FUNCTION: Record<string, string> = { f1: "P", f2: "Q", f3: "R", f4: "S" };

export function bytesOf({ key, mods, text }: KeyPress, applicationCursor: boolean): string {
  const param = 1 + (mods.shift ? 1 : 0) + (mods.alt ? 2 : 0) + (mods.ctrl ? 4 : 0);
  const cursor = CURSOR[key];
  if (cursor) return param > 1 ? `\x1b[1;${param}${cursor}` : `\x1b${applicationCursor ? "O" : "["}${cursor}`;
  if (TILDE[key]) return param > 1 ? `\x1b[${TILDE[key]};${param}~` : `\x1b[${TILDE[key]}~`;
  if (FUNCTION[key]) return param > 1 ? `\x1b[1;${param}${FUNCTION[key]}` : `\x1bO${FUNCTION[key]}`;
  const lead = mods.alt ? "\x1b" : "";
  switch (key) {
    case "enter":
      return `${lead}\r`;
    case "tab":
      return mods.shift ? "\x1b[Z" : `${lead}\t`;
    case "esc":
      return "\x1b";
    case "backspace":
      return mods.ctrl ? "\x08" : `${lead}\x7f`;
  }
  if (mods.ctrl) {
    if (/^[a-z]$/.test(key)) return lead + String.fromCharCode(key.charCodeAt(0) - 96);
    const special: Record<string, string> = { " ": "\x00", "@": "\x00", "[": "\x1b", "\\": "\x1c", "]": "\x1d", "^": "\x1e", _: "\x1f", "-": "\x1f", "/": "\x1f" };
    return lead + (special[key] ?? key);
  }
  return lead + (text || (mods.shift ? key.toUpperCase() : key));
}
