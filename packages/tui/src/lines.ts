import type { Grid } from "./grid.js";
import { onBackground } from "./style.js";
import { clusters, textWidth } from "./width.js";

export interface Span {
  text: string;
  style: number;
}

export type Line = Span[];

export function lineWidth(line: Line): number {
  return line.reduce((sum, { text }) => sum + textWidth(text), 0);
}

export function tidy(text: string): string {
  return text.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-_])/g, "").replace(/\t/g, "    ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
}

export function wrap(line: Line, width: number, indent = 0): Line[] {
  const room = Math.max(2, width);
  const out: Line[] = [];
  let row: Line = [];
  let used = 0;
  let word: Line = [];
  let wordWidth = 0;
  const add = (to: Line, text: string, style: number) => {
    const last = to.at(-1);
    if (last && last.style === style) last.text += text;
    else to.push({ text, style });
  };
  const next = () => {
    out.push(row);
    row = indent > 0 && indent < room - 4 ? [{ text: " ".repeat(indent), style: 0 }] : [];
    used = row.length > 0 ? indent : 0;
  };
  const settle = () => {
    if (wordWidth === 0) return;
    if (used > 0 && used + wordWidth > room && wordWidth <= room - indent) next();
    for (const { text, style } of word) {
      for (const cluster of clusters(text)) {
        if (used + cluster.width > room) next();
        add(row, cluster.text, style);
        used += cluster.width;
      }
    }
    word = [];
    wordWidth = 0;
  };
  for (const { text, style } of line) {
    for (const cluster of clusters(text)) {
      if (cluster.text === " ") {
        settle();
        if (used >= room) next();
        else {
          add(row, " ", style);
          used += 1;
        }
        continue;
      }
      add(word, cluster.text, style);
      wordWidth += cluster.width;
      if (cluster.width === 2 && !/[\uac00-\ud7a3]/.test(cluster.text)) settle();
    }
  }
  settle();
  out.push(row);
  return out;
}

export function wrapText(text: string, width: number, style: number, indent = 0): Line[] {
  return text.split("\n").flatMap((each) => wrap([{ text: tidy(each), style }], width, indent));
}

export function drawLine(grid: Grid, x: number, y: number, line: Line, width: number, bg: number | null = null): number {
  let at = x;
  for (const { text, style } of line) {
    if (at >= x + width) break;
    at = grid.put(at, y, text, bg === null ? style : onBackground(style, bg), x + width - at);
  }
  return at;
}
