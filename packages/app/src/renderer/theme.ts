import type { HandlerConfig, ThemeColors, ThemeToken } from "@handler/shared";
import type { ThemeTerminal } from "@handler/shared/theme-file";

const THEME_TOKENS: readonly ThemeToken[] = [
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
];
import { setApprovalColor } from "./approval-colors.js";
import { ANSI_NAMES, resolvePalette, type Palette } from "./palettes.js";

export { canonicalThemeName, parseColor, resolvePalette } from "./palettes.js";

export const THEME_NAMES = [
  "catppuccin",
  "terminal",
  "tokyo-night",
  "dracula",
  "nord",
  "gruvbox",
  "one-dark",
  "solarized",
  "kanagawa",
  "rose-pine",
  "vesper",
];

export const HOST_TERMINAL = {
  background: "#1a1918",
  foreground: "#ffffff",
  fontFamily: "'D2KodingLigature Nerd Font Mono', 'D2Coding', Menlo, 'Cascadia Mono', Consolas, 'DejaVu Sans Mono', 'Noto Sans Mono', 'Malgun Gothic', 'Noto Sans Mono CJK KR', monospace",
  fontSize: 15,
  ansi: [
    "#1d1f21",
    "#cc6666",
    "#b5bd68",
    "#f0c674",
    "#81a2be",
    "#b294bb",
    "#8abeb7",
    "#c5c8c6",
    "#666666",
    "#d54e53",
    "#b9ca4a",
    "#e7c547",
    "#7aa6da",
    "#c397d8",
    "#70c0b1",
    "#eaeaea",
  ],
};

const USER_TOKEN_VARS: [keyof Palette, string[]][] = [
  ["panel_bg", ["--hd-bg-elevated"]],
  ["sidebar_bg", ["--hd-sidebar-tint"]],
  ["active_row_bg", ["--hd-row-active"]],
  ["selection_bg", ["--hd-row-selected"]],
  ["surface0", ["--hd-bg-control"]],
  ["surface1", ["--hd-hover"]],
  ["surface_dim", ["--hd-scroll-track"]],
  ["overlay0", ["--hd-separator"]],
  ["overlay1", ["--hd-scroll-thumb"]],
  ["text", ["--hd-text"]],
  ["subtext0", ["--hd-text-secondary"]],
  ["mauve", ["--hd-mode-resize"]],
];

export function userThemeTokens(config: HandlerConfig): Set<string> {
  const { light: _light, dark, ...base } = config.theme.custom ?? {};
  return new Set(Object.entries({ ...base, ...dark }).flatMap(([key, value]) => (value ? [key] : [])));
}

const HANDLER_ACCENT = "#ffc23d";

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
}

function isGray(hex: string): boolean {
  const rgb = channels(hex);
  return Math.max(...rgb) - Math.min(...rgb) < 16;
}

export function readableOn(hex: string): string {
  const [r, g, b] = channels(hex).map((value) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.32 ? "#1c1c1e" : "#ffffff";
}

export function applyPalette(palette: Palette, options: { useTheme: boolean; systemAccent: string; userTokens?: Set<string> }): void {
  const root = document.documentElement.style;
  const set = (name: string, value: string | null) => {
    if (value === null) root.removeProperty(name);
    else root.setProperty(name, value);
    setApprovalColor(name, value);
  };
  const color = (token: keyof Palette) => {
    const value = palette[token];
    if (value === null) return null;
    if (value.startsWith("ansi:")) return HOST_TERMINAL.ansi[ANSI_NAMES[value.slice(5)] ?? 6]!;
    return value;
  };
  const system = isGray(options.systemAccent) ? HANDLER_ACCENT : options.systemAccent;
  const accent = options.useTheme ? (color("accent") ?? system) : system;
  set("--hd-accent", accent);
  set("--hd-accent-text", readableOn(accent));
  for (const [token, name] of [
    ["red", "--hd-red"],
    ["yellow", "--hd-yellow"],
    ["green", "--hd-green"],
    ["teal", "--hd-teal"],
    ["blue", "--hd-blue"],
    ["peach", "--hd-orange"],
  ] as const) {
    set(name, options.useTheme ? color(token) : null);
  }
  for (const [token, names] of USER_TOKEN_VARS) {
    const value = options.userTokens?.has(token) ? color(token) : null;
    for (const name of names) set(name, value);
  }
}

export function themeColors(config: HandlerConfig, name: string | null, systemAccent: string): string[] {
  const { palette } = resolvePalette({ ...config, theme: { ...config.theme, name } });
  const own = getComputedStyle(document.documentElement);
  const root = document.documentElement.style;
  return (["accent", "green", "yellow", "red", "blue"] as const).map((token) => {
    const value = name === null ? null : palette[token];
    if (value?.startsWith("ansi:")) return HOST_TERMINAL.ansi[ANSI_NAMES[value.slice(5)] ?? 6]!;
    if (value) return value;
    if (token === "accent") return isGray(systemAccent) ? HANDLER_ACCENT : systemAccent;
    const kept = root.getPropertyValue(`--hd-${token}`);
    root.removeProperty(`--hd-${token}`);
    const plain = own.getPropertyValue(`--hd-${token}`).trim();
    if (kept) root.setProperty(`--hd-${token}`, kept);
    return plain;
  });
}

let terminalLook: ThemeTerminal = {};
let terminalAnsi: string[] | null = null;

export const FOUND = { all: "#6b5417", now: "#c98500" };
const PLAIN_FOUND = { ...FOUND };

export function setTerminalColors(look: ThemeTerminal | null, ansi: string[] | null, found: [string, string] | null): void {
  Object.assign(FOUND, found ? { all: found[0], now: found[1] } : PLAIN_FOUND);
  terminalLook = look ?? {};
  terminalAnsi = ansi;
}

export function terminalTheme(): Record<string, string> {
  const a = terminalAnsi ?? HOST_TERMINAL.ansi;
  const background = terminalLook.background ?? HOST_TERMINAL.background;
  const foreground = terminalLook.text ?? HOST_TERMINAL.foreground;
  return {
    background,
    foreground,
    cursor: terminalLook.cursor ?? foreground,
    cursorAccent: background,
    selectionBackground: terminalLook.selection ?? "#ffffff40",
    black: a[0]!,
    red: a[1]!,
    green: a[2]!,
    yellow: a[3]!,
    blue: a[4]!,
    magenta: a[5]!,
    cyan: a[6]!,
    white: a[7]!,
    brightBlack: a[8]!,
    brightRed: a[9]!,
    brightGreen: a[10]!,
    brightYellow: a[11]!,
    brightBlue: a[12]!,
    brightMagenta: a[13]!,
    brightCyan: a[14]!,
    brightWhite: a[15]!,
  };
}
