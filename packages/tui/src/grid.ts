import type { PicturePlace } from "./pictures/picture.js";
import { sgr, type Depth } from "./style.js";
import { clusters, cut, drawable, risky, textWidth } from "./width.js";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Cursor {
  x: number;
  y: number;
  shape: number;
}

export function inside(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}

export class Grid {
  readonly text: string[];
  readonly styles: Uint32Array;
  readonly pictures: PicturePlace[] = [];
  marks: Uint16Array | null = null;
  cursor: Cursor | null = null;

  constructor(
    readonly cols: number,
    readonly rows: number,
  ) {
    this.text = new Array<string>(cols * rows).fill(" ");
    this.styles = new Uint32Array(cols * rows);
  }

  set(x: number, y: number, text: string, width: number, style: number): void {
    if (x < 0 || y < 0 || y >= this.rows || x + width > this.cols) return;
    const at = y * this.cols + x;
    if (this.text[at] === "" && x > 0) this.text[at - 1] = " ";
    const after = at + width;
    if (x + width < this.cols && this.text[after] === "") this.text[after] = " ";
    this.text[at] = text;
    this.styles[at] = style;
    this.marks?.fill(0, at, at + width);
    if (width === 2) {
      this.text[at + 1] = "";
      this.styles[at + 1] = style;
    }
  }

  put(x: number, y: number, text: string, style: number, width = this.cols - x): number {
    let at = x;
    const end = Math.min(this.cols, x + width);
    for (const cluster of clusters(textWidth(text) > end - x ? cut(text, end - x) : text)) {
      if (at + cluster.width > end) break;
      this.set(at, y, drawable(cluster.text), cluster.width, style);
      at += cluster.width;
    }
    return at;
  }

  fill({ x, y, width, height }: Rect, style: number, char = " "): void {
    for (let row = Math.max(0, y); row < Math.min(this.rows, y + height); row += 1) for (let col = Math.max(0, x); col < Math.min(this.cols, x + width); col += 1) this.set(col, row, char, 1, style);
  }

  mark(place: PicturePlace, x: number, y: number): void {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
    if (this.pictures.at(-1) !== place) this.pictures.push(place);
    this.marks ??= new Uint16Array(this.cols * this.rows);
    this.marks[y * this.cols + x] = this.pictures.length;
  }

  picture(place: PicturePlace, clip: Rect): void {
    for (let y = Math.max(clip.y, place.y); y < Math.min(clip.y + clip.height, place.y + place.rows); y += 1) for (let x = Math.max(clip.x, place.x); x < Math.min(clip.x + clip.width, place.x + place.columns); x += 1) this.mark(place, x, y);
  }

  restyle({ x, y, width, height }: Rect, change: (style: number) => number): void {
    for (let row = Math.max(0, y); row < Math.min(this.rows, y + height); row += 1) {
      for (let col = Math.max(0, x); col < Math.min(this.cols, x + width); col += 1) {
        const at = row * this.cols + col;
        this.styles[at] = change(this.styles[at]!);
      }
    }
  }

  line(y: number): string {
    return this.text.slice(y * this.cols, (y + 1) * this.cols).join("");
  }
}

export function drawChanges(before: Grid | null, now: Grid, depth: Depth): string {
  const { cols, rows } = now;
  const fresh = !before || before.cols !== cols || before.rows !== rows;
  let out = "";
  let look = -1;
  let at = -1;
  const wear = (style: number) => {
    if (style === look) return;
    out += sgr(style, depth);
    look = style;
  };
  for (let y = 0; y < rows; y += 1) {
    const start = y * cols;
    let blankFrom = cols;
    const covered = now.marks?.subarray(start, start + cols).some((mark) => mark > 0);
    while (!covered && blankFrom > 0 && now.text[start + blankFrom - 1] === " " && now.styles[start + blankFrom - 1] === 0) blankFrom -= 1;
    const changed = (x: number) => (fresh ? now.text[start + x] !== " " || now.styles[start + x] !== 0 : now.text[start + x] !== before.text[start + x] || now.styles[start + x] !== before.styles[start + x]);
    for (let x = 0; x < cols; x += 1) {
      if (!changed(x)) continue;
      if (now.text[start + x] === "") x -= 1;
      if (at !== start + x) out += `\x1b[${y + 1};${x + 1}H`;
      if (x >= blankFrom) {
        wear(0);
        out += "\x1b[K";
        at = -1;
        break;
      }
      wear(now.styles[start + x]!);
      const text = now.text[start + x]!;
      out += text;
      const wide = x + 1 < cols && now.text[start + x + 1] === "";
      if (wide) x += 1;
      at = risky(text) || x + 1 >= cols ? -1 : start + x + 1;
    }
  }
  return out ? `${fresh ? "\x1b[0m\x1b[2J" : ""}${out}\x1b[0m` : fresh ? "\x1b[0m\x1b[2J" : "";
}
