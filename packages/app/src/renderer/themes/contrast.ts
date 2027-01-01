import type { ThemeLook, ThemeTerminal } from "@handler/shared/theme-file";

export type Rgb = [number, number, number, number];
export type Resolve = (color: string) => Rgb | null;

const ENOUGH = 4.5;
const FAINT = 3;

export function readColor(text: string): Rgb | null {
  const value = text.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(value)?.[1];
  if (hex && [3, 4, 6, 8].includes(hex.length)) {
    const full = hex.length < 5 ? [...hex].map((each) => each + each).join("") : hex;
    const part = (at: number) => parseInt(full.slice(at, at + 2), 16);
    return [part(0), part(2), part(4), full.length === 8 ? part(6) / 255 : 1];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(value);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4]) / (rgb[5] ? 100 : 1)];
  return value === "white" ? [255, 255, 255, 1] : value === "black" ? [0, 0, 0, 1] : value === "transparent" ? [0, 0, 0, 0] : null;
}

export function over(top: Rgb, under: Rgb): Rgb {
  const mix = (at: 0 | 1 | 2) => top[at] * top[3] + under[at] * (1 - top[3]);
  return [mix(0), mix(1), mix(2), 1];
}

function light([r, g, b]: Rgb): number {
  const part = (value: number) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
}

export function ratio(front: Rgb, back: Rgb): number {
  const a = light(over(front, back));
  const b = light(back);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function hexOf([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((value) => Math.round(Math.max(0, Math.min(255, value))).toString(16).padStart(2, "0")).join("")}`;
}

export function readableColor(front: Rgb, back: Rgb, wanted = ENOUGH): string {
  const start = over(front, back);
  const ends: Rgb[] = [[255, 255, 255, 1], [0, 0, 0, 1]];
  const target = ratio(ends[0]!, back) >= ratio(ends[1]!, back) ? ends[0]! : ends[1]!;
  for (let step = 0; step <= 20; step += 1) {
    const part = step / 20;
    const tried: Rgb = [start[0] + (target[0] - start[0]) * part, start[1] + (target[1] - start[1]) * part, start[2] + (target[2] - start[2]) * part, 1];
    const rounded = readColor(hexOf(tried))!;
    if (ratio(rounded, back) >= wanted) return hexOf(rounded);
  }
  return hexOf(target);
}

export interface HardToRead {
  key: string;
  section: string;
  on: string;
  ratio: number;
  wanted: number;
  color: string;
  better: string;
  value?: string[];
}

type Colors = Record<string, string>;

const PAIRS: { key: string; on: string; wanted: number }[] = [
  { key: "text", on: "background", wanted: ENOUGH },
  { key: "text", on: "panel", wanted: ENOUGH },
  { key: "text", on: "sidebar", wanted: ENOUGH },
  { key: "text_soft", on: "background", wanted: ENOUGH },
  { key: "text_soft", on: "panel", wanted: ENOUGH },
  { key: "text_faint", on: "background", wanted: FAINT },
  { key: "on_accent", on: "accent", wanted: ENOUGH },
  { key: "accent", on: "background", wanted: FAINT },
  { key: "red", on: "background", wanted: FAINT },
  { key: "green", on: "background", wanted: FAINT },
  { key: "on_found", on: "found_now", wanted: ENOUGH },
];

export function hardToRead(look: ThemeLook, colors: Colors, terminal: ThemeTerminal & { background: string; text: string; colors: string[] }, resolve: Resolve): HardToRead[] {
  const found: HardToRead[] = [];
  const base = resolve(colors.background!) ?? [0, 0, 0, 1];
  const solid = (color: string | undefined): Rgb | null => {
    const read = color === undefined ? null : resolve(color);
    return read && over(read, base);
  };
  const check = (section: string, key: string, on: string, front: string | undefined, back: Rgb | null, wanted: number) => {
    const read = front === undefined ? null : resolve(front);
    if (!read || !back) return;
    const now = ratio(read, back);
    if (now < wanted && !found.some((each) => each.section === section && each.key === key)) found.push({ section, key, on, ratio: now, wanted, color: front!, better: readableColor(read, back, wanted) });
  };
  for (const { key, on, wanted } of PAIRS) {
    const own = on === "sidebar" ? look.parts.sidebar?.text : undefined;
    check(own ? "parts.sidebar" : "colors", key, on, own ?? colors[key], solid(colors[on]), wanted);
  }
  for (const [name, part] of Object.entries(look.parts)) {
    const back = solid(part.fill);
    check(`parts.${name}`, "text", "fill", part.text ?? colors.text, back, ENOUGH);
    check(`parts.${name}`, "text_soft", "fill", part.text_soft, back, FAINT);
    check(`parts.${name}`, "on_text", "on_fill", part.on_text, solid(part.on_fill), ENOUGH);
  }
  const screen = solid(terminal.background)!;
  check("terminal", "text", "background", terminal.text, screen, ENOUGH);
  const nearBack = ratio([255, 255, 255, 1], screen) > ratio([0, 0, 0, 1], screen) ? [0, 8] : [7, 15];
  const faint = terminal.colors.flatMap((color, at) => {
    const read = nearBack.includes(at) ? null : resolve(color);
    return read && ratio(read, screen) < FAINT ? [{ at, color, ratio: ratio(read, screen), better: readableColor(read, screen, FAINT) }] : [];
  });
  const [worst] = [...faint].sort((a, b) => a.ratio - b.ratio);
  if (worst) found.push({ section: "terminal", key: "colors", on: "background", ratio: worst.ratio, wanted: FAINT, color: worst.color, better: worst.better, value: terminal.colors.map((color, at) => faint.find((each) => each.at === at)?.better ?? color) });
  return found;
}
