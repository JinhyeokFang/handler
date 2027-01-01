import type { HandlerConfig } from "@handler/shared";
import { resolvePalette } from "@handler/shared/palettes";
import type { Palette } from "@handler/shared/palettes";
import { BOLD, DEFAULT, DIM, rgb, style, type Color } from "./style.js";

const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "darkgray", "lightred", "lightgreen", "lightyellow", "lightblue", "lightmagenta", "lightcyan"];
const ALIASES: Record<string, string> = { purple: "magenta", gray: "white", grey: "white", darkgrey: "darkgray" };

function colorOf(value: string | null): Color {
  if (value === null) return DEFAULT;
  if (!value.startsWith("ansi:")) return rgb(value);
  const name = value.slice(5);
  return Math.max(0, NAMES.indexOf(ALIASES[name] ?? name));
}

export class Theme {
  private colors: Record<keyof Palette, Color>;

  constructor(config: HandlerConfig) {
    const { palette } = resolvePalette(config);
    this.colors = Object.fromEntries(Object.entries(palette).map(([token, value]) => [token, colorOf(value)])) as Record<keyof Palette, Color>;
  }

  color(token: keyof Palette): Color {
    return this.colors[token];
  }

  on(token: keyof Palette, bg: Color = DEFAULT, attrs = 0): number {
    return style(this.colors[token], bg, attrs);
  }

  get text(): number {
    return this.on("text");
  }

  get soft(): number {
    return this.on("subtext0");
  }

  get faint(): number {
    return this.on("overlay1");
  }

  get accent(): number {
    return this.on("accent");
  }

  get strong(): number {
    return this.on("text", DEFAULT, BOLD);
  }

  get dim(): number {
    return this.on("overlay0", DEFAULT, DIM);
  }

  chosen(token: keyof Palette = "text"): number {
    const bg = this.colors.selection_bg;
    return bg === DEFAULT ? style(DEFAULT, this.colors.surface1, BOLD) : style(this.colors[token], bg, BOLD);
  }

  get filled(): number {
    return style(this.colors.panel_bg === DEFAULT ? 0 : this.colors.panel_bg, this.colors.accent, BOLD);
  }
}
