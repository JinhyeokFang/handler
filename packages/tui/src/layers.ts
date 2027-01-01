import { tr } from "@handler/shared/i18n";
import { inside, type Grid, type Rect } from "./grid.js";
import { latinOf, type KeyPress, type MousePress } from "./input.js";
import { wrapText } from "./lines.js";
import { Editor } from "./talk/editor.js";
import type { Theme } from "./theme.js";
import { cut, textWidth } from "./width.js";

export interface Row {
  label: string;
  detail?: string;
  mark?: { text: string; style(theme: Theme): number };
  current?: boolean;
  run(): void;
}

export interface Layer {
  draw(grid: Grid, area: Rect, theme: Theme): void;
  key(press: KeyPress): void;
  mouse(mouse: MousePress): void;
  paste?(text: string): void;
}

export function frame(grid: Grid, area: Rect, width: number, height: number, title: string, theme: Theme, full: boolean): Rect {
  const box = full ? area : { x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.max(0, Math.floor((area.height - height) / 3)), width, height };
  const bg = theme.color("panel_bg");
  grid.fill(box, theme.on("text", bg));
  const edge = theme.on("accent", bg);
  const line = "─".repeat(Math.max(0, box.width - 2));
  grid.put(box.x, box.y, `╭${line}╮`, edge);
  grid.put(box.x, box.y + box.height - 1, `╰${line}╯`, edge);
  for (let y = box.y + 1; y < box.y + box.height - 1; y += 1) {
    grid.put(box.x, y, "│", edge);
    grid.put(box.x + box.width - 1, y, "│", edge);
  }
  grid.put(box.x + 2, box.y, ` ${cut(title, Math.max(1, box.width - 10))} `, theme.on("text", bg, 1));
  grid.put(box.x + box.width - 5, box.y, " ✕ ", theme.on("overlay1", bg));
  return box;
}

export class ListLayer implements Layer {
  private readonly search = new Editor();
  private index: number;
  private first = 0;
  private places: { rect: Rect; index: number }[] = [];
  private box: Rect = { x: 0, y: 0, width: 0, height: 0 };

  constructor(
    private readonly title: string,
    public rows: Row[],
    private readonly close: () => void,
    private readonly filter = rows.length > 9,
  ) {
    this.index = Math.max(0, rows.findIndex(({ current }) => current));
  }

  private get shown(): Row[] {
    const words = this.search.text.normalize("NFC").toLowerCase().split(/\s+/).filter(Boolean);
    return this.rows.filter(({ label, detail }) => words.every((word) => `${label} ${detail ?? ""}`.toLowerCase().includes(word)));
  }

  draw(grid: Grid, area: Rect, theme: Theme): void {
    const narrow = area.width < 64;
    const rows = this.shown;
    const tall = narrow ? 2 : 1;
    const heights = rows.map(({ detail }) => (detail && narrow ? tall : 1));
    const wanted = Math.max(28, textWidth(this.title) + 8, ...rows.map(({ label, detail }) => textWidth(label) + (detail ? textWidth(detail) + 3 : 0) + 8));
    const width = narrow ? area.width : Math.min(area.width - 4, 90, wanted);
    const total = heights.reduce((sum, each) => sum + each, 0) + 2 + (this.filter ? 1 : 0);
    const height = Math.min(area.height - (narrow ? 0 : 2), Math.max(4, total));
    const box = frame(grid, area, width, height, this.title, theme, narrow && total >= area.height);
    this.box = box;
    const bg = theme.color("panel_bg");
    let y = box.y + 1;
    const bottom = box.y + box.height - 1;
    if (this.filter) {
      grid.put(box.x + 2, y, "⌕", theme.on("overlay1", bg));
      const end = grid.put(box.x + 4, y, this.search.text || tr("window.find"), this.search.text ? theme.on("text", bg) : theme.on("overlay0", bg), box.width - 6);
      grid.cursor = { x: this.search.text ? Math.min(end, box.x + box.width - 2) : box.x + 4, y, shape: 6 };
      y += 1;
    } else grid.cursor = null;
    this.index = Math.max(0, Math.min(rows.length - 1, this.index));
    const room = bottom - y;
    if (this.index < this.first) this.first = this.index;
    while (heights.slice(this.first, this.index + 1).reduce((sum, each) => sum + each, 0) > room && this.first < this.index) this.first += 1;
    this.places = [];
    if (rows.length === 0) grid.put(box.x + 2, y, tr("window.no_results"), theme.on("overlay1", bg));
    for (let index = this.first; index < rows.length && y + heights[index]! <= bottom; index += 1) {
      const row = rows[index]!;
      const chosen = index === this.index;
      const look = chosen ? theme.chosen() : theme.on("text", bg);
      const rect = { x: box.x + 1, y, width: box.width - 2, height: heights[index]! };
      grid.fill(rect, look);
      const number = !this.filter && index < 9 ? `${index + 1} ` : "  ";
      let x = grid.put(rect.x + 1, y, row.current ? "● " : number, chosen ? look : theme.on(row.current ? "accent" : "overlay1", bg));
      if (row.mark) x = grid.put(x, y, `${row.mark.text} `, chosen ? look : row.mark.style(theme));
      x = grid.put(x, y, cut(row.label.replace(/\s+/g, " "), rect.x + rect.width - x - 1), look);
      if (row.detail) {
        const detail = row.detail.replace(/\s+/g, " ");
        if (heights[index] === 2) grid.put(rect.x + 4, y + 1, cut(detail, rect.width - 5), chosen ? look : theme.on("overlay1", bg));
        else if (x + 4 < rect.x + rect.width) grid.put(x + 2, y, cut(detail, rect.x + rect.width - x - 3), chosen ? look : theme.on("overlay1", bg));
      }
      this.places.push({ rect, index });
      y += heights[index]!;
    }
  }

  private run(index: number): void {
    const row = this.shown[index];
    if (!row) return;
    this.close();
    row.run();
  }

  key(press: KeyPress): void {
    const { key, mods, text } = press;
    const count = Math.max(1, this.shown.length);
    if (key === "esc" || (mods.ctrl && key === "c") || (key === "backspace" && !this.search.text)) this.close();
    else if (key === "enter") this.run(this.index);
    else if (key === "down" || (mods.ctrl && key === "n") || (key === "tab" && !mods.shift)) this.index = (this.index + 1) % count;
    else if (key === "up" || (mods.ctrl && key === "p") || key === "tab") this.index = (this.index + count - 1) % count;
    else if (key === "pagedown") this.index = Math.min(count - 1, this.index + 8);
    else if (key === "pageup") this.index = Math.max(0, this.index - 8);
    else if (!this.filter && /^[1-9]$/.test(text)) this.run(Number(text) - 1);
    else if (this.filter && this.search.key(press)) this.index = 0;
  }

  paste(text: string): void {
    if (this.filter) this.search.insert(text.replaceAll("\n", " "));
  }

  mouse({ action, direction, x, y }: MousePress): void {
    if (action === "wheel") {
      this.index = Math.max(0, Math.min(this.shown.length - 1, this.index + (direction === "up" ? -2 : 2)));
      return;
    }
    if (action !== "up") return;
    const hit = this.places.find(({ rect }) => inside(rect, x, y));
    if (hit) this.run(hit.index);
    else if (!inside(this.box, x, y) || (y === this.box.y && x >= this.box.x + this.box.width - 6)) this.close();
  }
}

export class PromptLayer implements Layer {
  private readonly editor = new Editor();
  private box: Rect = { x: 0, y: 0, width: 0, height: 0 };

  constructor(
    private readonly title: string,
    value: string,
    private readonly done: (text: string) => void,
    private readonly close: () => void,
  ) {
    this.editor.set(value);
  }

  draw(grid: Grid, area: Rect, theme: Theme): void {
    const width = Math.min(area.width, 60);
    this.box = frame(grid, area, width, 3, this.title, theme, false);
    const { rows, row, col } = this.editor.rows(width - 4);
    grid.put(this.box.x + 2, this.box.y + 1, rows[row]!.text, theme.on("text", theme.color("panel_bg")));
    grid.cursor = { x: this.box.x + 2 + col, y: this.box.y + 1, shape: 6 };
  }

  key(press: KeyPress): void {
    if (press.key === "esc" || (press.mods.ctrl && press.key === "c")) this.close();
    else if (press.key === "enter") {
      this.close();
      this.done(this.editor.text);
    } else this.editor.key(press);
  }

  paste(text: string): void {
    this.editor.insert(text.replaceAll("\n", " "));
  }

  mouse({ action, x, y }: MousePress): void {
    if (action === "up" && (!inside(this.box, x, y) || (y === this.box.y && x >= this.box.x + this.box.width - 6))) this.close();
  }
}

export class ConfirmLayer implements Layer {
  private places: { rect: Rect; yes: boolean }[] = [];
  private yes = true;

  constructor(
    private readonly title: string,
    private readonly body: string,
    private readonly done: () => void,
    private readonly close: () => void,
    private readonly label = tr("window.close"),
  ) {}

  draw(grid: Grid, area: Rect, theme: Theme): void {
    const width = Math.min(area.width, 56);
    const bg = theme.color("panel_bg");
    const lines = wrapText(this.body, width - 4, theme.on("text", bg)).slice(0, area.height - 5);
    const box = frame(grid, area, width, lines.length + 4, this.title, theme, false);
    lines.forEach((line, index) => grid.put(box.x + 2, box.y + 1 + index, line.map(({ text }) => text).join(""), theme.on("text", bg)));
    let x = box.x + 2;
    this.places = [];
    for (const [yes, label] of [
      [true, this.label],
      [false, tr("window.cancel")],
    ] as const) {
      const text = ` ${label} `;
      grid.put(x, box.y + box.height - 2, text, this.yes === yes ? theme.filled : theme.on("text", theme.color("surface0")));
      this.places.push({ rect: { x, y: box.y + box.height - 2, width: textWidth(text), height: 1 }, yes });
      x += textWidth(text) + 2;
    }
    grid.cursor = null;
  }

  private finish(yes: boolean): void {
    this.close();
    if (yes) this.done();
  }

  key({ key, text }: KeyPress): void {
    const typed = latinOf(text) ?? text;
    if (key === "esc" || typed === "n") this.finish(false);
    else if (typed === "y") this.finish(true);
    else if (key === "enter") this.finish(this.yes);
    else if (["left", "right", "tab", "up", "down"].includes(key)) this.yes = !this.yes;
  }

  mouse({ action, x, y }: MousePress): void {
    const hit = action === "up" ? this.places.find(({ rect }) => inside(rect, x, y)) : undefined;
    if (hit) this.finish(hit.yes);
  }
}
