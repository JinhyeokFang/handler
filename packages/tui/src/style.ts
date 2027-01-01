export const DEFAULT = -1;
const TRUE = 0x1000000;

export const BOLD = 1;
export const DIM = 2;
export const ITALIC = 4;
export const UNDERLINE = 8;
export const INVERSE = 16;
export const STRIKE = 32;
export const BLINK = 64;
export const HIDDEN = 128;

const CODES: [number, number][] = [
  [BOLD, 1],
  [DIM, 2],
  [ITALIC, 3],
  [UNDERLINE, 4],
  [BLINK, 5],
  [INVERSE, 7],
  [HIDDEN, 8],
  [STRIKE, 9],
];

export type Color = number;
export type Depth = "true" | "256" | "16";

export interface Look {
  fg: Color;
  bg: Color;
  attrs: number;
}

const table: Look[] = [{ fg: DEFAULT, bg: DEFAULT, attrs: 0 }];
const known = new Map<string, number>([["-1,-1,0", 0]]);
const written = new Map<string, string>();

export function style(fg: Color = DEFAULT, bg: Color = DEFAULT, attrs = 0): number {
  const key = `${fg},${bg},${attrs}`;
  const old = known.get(key);
  if (old !== undefined) return old;
  table.push({ fg, bg, attrs });
  known.set(key, table.length - 1);
  return table.length - 1;
}

export function lookOf(id: number): Look {
  return table[id]!;
}

export function withLook(id: number, change: Partial<Look>): number {
  const look = { ...table[id]!, ...change };
  return style(look.fg, look.bg, look.attrs);
}

export function addAttrs(id: number, attrs: number): number {
  const look = table[id]!;
  return style(look.fg, look.bg, look.attrs | attrs);
}

export function onBackground(id: number, bg: Color): number {
  const look = table[id]!;
  return look.bg === DEFAULT ? style(look.fg, bg, look.attrs) : id;
}

export function rgb(hex: string): Color {
  return TRUE + Number.parseInt(hex.slice(1), 16);
}

export function trueColor(value: number): Color {
  return TRUE + value;
}

const CUBE = [0, 95, 135, 175, 215, 255];
const BASIC = [0x000000, 0xcd3131, 0x0dbc79, 0xe5e510, 0x2472c8, 0xbc3fbc, 0x11a8cd, 0xe5e5e5, 0x666666, 0xf14c4c, 0x23d18b, 0xf5f543, 0x3b8eea, 0xd670d6, 0x29b8db, 0xffffff];

function parts(value: number): [number, number, number] {
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function apart(a: number, b: number): number {
  const [x, y] = [parts(a), parts(b)];
  return (x[0] - y[0]) ** 2 + (x[1] - y[1]) ** 2 + (x[2] - y[2]) ** 2;
}

function nearestStep(value: number): number {
  return CUBE.reduce((best, step, index) => (Math.abs(step - value) < Math.abs(CUBE[best]! - value) ? index : best), 0);
}

export function to256(value: number): number {
  const [r, g, b] = parts(value).map(nearestStep) as [number, number, number];
  const cube = (CUBE[r]! << 16) | (CUBE[g]! << 8) | CUBE[b]!;
  const mean = parts(value).reduce((sum, part) => sum + part, 0) / 3;
  const gray = Math.max(0, Math.min(23, Math.round((mean - 8) / 10)));
  const level = 8 + gray * 10;
  return apart(value, (level << 16) | (level << 8) | level) < apart(value, cube) ? 232 + gray : 16 + 36 * r + 6 * g + b;
}

function valueOf256(index: number): number {
  if (index < 16) return BASIC[index]!;
  if (index >= 232) {
    const level = 8 + (index - 232) * 10;
    return (level << 16) | (level << 8) | level;
  }
  const at = index - 16;
  return (CUBE[Math.floor(at / 36)]! << 16) | (CUBE[Math.floor(at / 6) % 6]! << 8) | CUBE[at % 6]!;
}

function to16(value: number): number {
  return BASIC.reduce((best, each, index) => (apart(each, value) < apart(BASIC[best]!, value) ? index : best), 0);
}

function colorCode(color: Color, front: boolean, depth: Depth): string {
  if (color === DEFAULT) return "";
  const lead = front ? 38 : 48;
  if (depth === "true" && color >= TRUE) return `${lead};2;${parts(color - TRUE).join(";")}`;
  const index = color >= TRUE ? (depth === "16" ? to16(color - TRUE) : to256(color - TRUE)) : depth === "16" && color > 15 ? to16(valueOf256(color)) : color;
  if (index < 8) return String((front ? 30 : 40) + index);
  if (index < 16) return String((front ? 90 : 100) + index - 8);
  return `${lead};5;${index}`;
}

export function sgr(id: number, depth: Depth): string {
  const key = `${depth}${id}`;
  const old = written.get(key);
  if (old !== undefined) return old;
  const { fg, bg, attrs } = table[id]!;
  const codes = [...CODES.filter(([bit]) => attrs & bit).map(([, code]) => String(code)), colorCode(fg, true, depth), colorCode(bg, false, depth)].filter(Boolean);
  const text = `\x1b[0${codes.length > 0 ? `;${codes.join(";")}` : ""}m`;
  written.set(key, text);
  return text;
}

export function colorDepth(env: NodeJS.ProcessEnv): Depth {
  const term = env.TERM ?? "";
  if (/truecolor|24bit/i.test(env.COLORTERM ?? "") || /direct|kitty|ghostty|alacritty|wezterm|foot/.test(term)) return "true";
  return /256|xterm|screen|tmux/.test(term) ? "256" : "16";
}
