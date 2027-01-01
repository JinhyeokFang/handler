import type { IBufferCell } from "@xterm/xterm";

const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"];
const STEPS = [0, 95, 135, 175, 215, 255];

const hex = (value: number) => `#${value.toString(16).padStart(6, "0")}`;

export function paletteColor(index: number, theme: Record<string, string>): string {
  if (index < 16) return theme[NAMES[index]!] ?? "#888888";
  if (index > 231) return hex((8 + (index - 232) * 10) * 0x010101);
  const at = index - 16;
  return hex((STEPS[Math.floor(at / 36)]! << 16) | (STEPS[Math.floor(at / 6) % 6]! << 8) | STEPS[at % 6]!);
}

type Cell = Pick<IBufferCell, "isFgDefault" | "isFgRGB" | "getFgColor" | "isBgDefault" | "isBgRGB" | "getBgColor" | "isInverse" | "isBold">;

export function cellColors(cell: Cell, theme: Record<string, string>): { fg: string; bg: string | null } {
  const plainFg = theme.foreground ?? "#ffffff";
  const plainBg = theme.background ?? "#000000";
  const bright = cell.isBold() && !cell.isFgRGB() && cell.getFgColor() < 8 ? 8 : 0;
  const fg = cell.isFgDefault() ? plainFg : cell.isFgRGB() ? hex(cell.getFgColor()) : paletteColor(cell.getFgColor() + bright, theme);
  const bg = cell.isBgDefault() ? null : cell.isBgRGB() ? hex(cell.getBgColor()) : paletteColor(cell.getBgColor(), theme);
  return cell.isInverse() ? { fg: bg ?? plainBg, bg: fg } : { fg, bg };
}
