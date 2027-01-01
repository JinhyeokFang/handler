import headless from "@xterm/headless";
import type { IBufferCell, IMarker, Terminal as HeadlessTerminal } from "@xterm/headless";
import unicode11 from "@xterm/addon-unicode11";
import { scrollbackLines } from "@handler/shared";
import { findAll, moveWord, paragraphRow, selectionText, cellsOf, isBlank, type TextPoint, type TextRange, type TextScreen, type WordMotion } from "@handler/shared/copy-text";
import { AFTER_IMAGE, moveAfterImage } from "@handler/shared/kitty-animation";
import type { Grid, Rect } from "../grid.js";
import { BLINK, BOLD, DEFAULT, DIM, HIDDEN, INVERSE, ITALIC, STRIKE, style, trueColor, UNDERLINE, withLook } from "../style.js";
import { PaneImages, type Drawing } from "./images.js";
import type { Scrolled } from "./layout.js";
import { clusterWidth } from "../width.js";
import { urlAround } from "../urls.js";

const PLACEHOLDER = "\u{10EEEE}";
const NO_DRAWING: Drawing = { draws: () => false, cell: () => ({ width: 10, height: 20 }) };
const ENCODINGS = new Set([1005, 1006, 1015, 1016]);

export interface CopyState {
  cursor: TextPoint;
  anchor: TextPoint | null;
  lines: boolean;
  query: string;
  forward: boolean;
  typing: string | null;
  matches: TextRange[];
  current: number | null;
}

export interface TerminalColors {
  selection: number;
  match: number;
  current: number;
}

function cellStyle(cell: IBufferCell): number {
  const color = (value: number, isRgb: boolean, isPalette: boolean) => (isRgb ? trueColor(value) : isPalette ? value : DEFAULT);
  const fg = color(cell.getFgColor(), !!cell.isFgRGB(), !!cell.isFgPalette());
  const bg = color(cell.getBgColor(), !!cell.isBgRGB(), !!cell.isBgPalette());
  const attrs =
    (cell.isBold() ? BOLD : 0) | (cell.isDim() ? DIM : 0) | (cell.isItalic() ? ITALIC : 0) | (cell.isUnderline() ? UNDERLINE : 0) | (cell.isInverse() ? INVERSE : 0) | (cell.isStrikethrough() ? STRIKE : 0) | (cell.isBlink() ? BLINK : 0) | (cell.isInvisible() ? HIDDEN : 0);
  return style(fg, bg, attrs);
}

export class PaneScreen {
  readonly term: HeadlessTerminal;
  copy: CopyState | null = null;
  ready = false;
  selection: { from: TextPoint; to: TextPoint } | null = null;
  private encoding: number | null = null;
  private up = 0;
  private held: IMarker | undefined;
  private kept: number | null = null;
  private readonly images: PaneImages;

  constructor(
    readonly paneId: string,
    cols: number,
    rows: number,
    private readonly scrollbackBytes: number,
    private readonly changed: () => void,
    clipboard: (text: string) => void,
    private readonly drawing: Drawing = NO_DRAWING,
    again: () => void = () => undefined,
  ) {
    this.term = new headless.Terminal({ cols, rows, scrollback: scrollbackLines(scrollbackBytes, cols), allowProposedApi: true });
    this.term.loadAddon(new unicode11.Unicode11Addon() as never);
    this.term.unicode.activeVersion = "11";
    for (const final of ["h", "l"] as const) {
      this.term.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
        for (const param of params) if (typeof param === "number" && ENCODINGS.has(param)) this.encoding = final === "h" ? param : this.encoding === param ? null : this.encoding;
        return false;
      });
    }
    this.images = new PaneImages(this.term, drawing, again);
    this.term.parser.registerCsiHandler(AFTER_IMAGE, (params) => moveAfterImage(this.term as never, params));
    this.term.parser.registerOscHandler(52, (payload) => {
      const [, data = ""] = payload.split(";");
      if (data && data !== "?") clipboard(Buffer.from(data, "base64").toString("utf8"));
      return true;
    });
  }

  get offset(): number {
    return this.up;
  }

  set offset(lines: number) {
    this.up = lines;
    this.held?.dispose();
    this.held = lines > 0 ? this.term.registerMarker(-lines - this.term.buffer.active.cursorY) : undefined;
  }

  private stay(): void {
    if (this.up === 0) return;
    const { baseY } = this.term.buffer.active;
    const top = this.kept ?? (this.held ? (this.held.isDisposed ? 0 : this.held.line) : baseY - this.up);
    this.kept = null;
    this.offset = Math.max(0, Math.min(baseY, baseY - top));
  }

  screen(data: string, cols: number, rows: number): void {
    this.fit(cols, rows);
    this.term.write("", () => (this.kept = this.up > 0 ? this.term.buffer.active.baseY - this.up : null));
    this.images.forgetRest();
    this.term.write("\x1bc", () => {
      this.images.clear();
      this.encoding = null;
      this.ready = true;
    });
    this.output(data);
  }

  output(data: string): void {
    this.images.write(data, () => {
      this.stay();
      this.changed();
    });
  }

  fit(cols: number, rows: number): void {
    if (cols === this.term.cols && rows === this.term.rows) return;
    this.term.options.scrollback = scrollbackLines(this.scrollbackBytes, cols);
    this.term.resize(cols, rows);
    this.stay();
  }

  get applicationCursor(): boolean {
    return this.term.modes.applicationCursorKeysMode;
  }

  get alternate(): boolean {
    return this.term.buffer.active.type === "alternate";
  }

  get tracksMouse(): boolean {
    return this.term.modes.mouseTrackingMode !== "none";
  }

  get tracksDrag(): boolean {
    return ["drag", "any"].includes(this.term.modes.mouseTrackingMode);
  }

  paste(text: string): string {
    const lines = text.replace(/\n/g, "\r");
    return this.term.modes.bracketedPasteMode ? `\x1b[200~${text.replaceAll("\x1b", "")}\x1b[201~` : lines;
  }

  mouse(code: number, x: number, y: number, up: boolean): string {
    if (this.encoding === 1006 || this.encoding === 1016) return `\x1b[<${code};${x + 1};${y + 1}${up ? "m" : "M"}`;
    const old = up ? (code & ~3) | 3 : code;
    if (this.encoding === 1015) return `\x1b[${old + 32};${x + 1};${y + 1}M`;
    return `\x1b[M${String.fromCharCode(old + 32, Math.min(127, x + 33), Math.min(127, y + 33))}`;
  }

  scroll(lines: number): boolean {
    const next = Math.max(0, Math.min(this.term.buffer.active.baseY, this.offset + lines));
    if (next === this.offset) return false;
    this.offset = next;
    return true;
  }

  scrolled(height: number): Scrolled {
    return { most: this.term.buffer.active.baseY, offset: this.offset, rows: Math.min(this.term.rows, height) };
  }

  private view(area: Rect): { top: number; left: number } {
    const { baseY, cursorX, cursorY } = this.term.buffer.active;
    const hidden = Math.max(0, this.term.rows - area.height);
    const low = this.offset > 0 ? hidden : Math.min(hidden, Math.max(0, cursorY - area.height + 1));
    const left = this.term.cols > area.width && this.offset === 0 && cursorX >= area.width ? Math.min(this.term.cols - area.width, cursorX - area.width + 1) : 0;
    return { top: baseY - this.offset + low, left };
  }

  pointAt(area: Rect, x: number, y: number): TextPoint {
    const { top, left } = this.view(area);
    return { row: Math.max(0, Math.min(this.term.buffer.active.length - 1, top + y - area.y)), col: Math.max(0, Math.min(this.term.cols - 1, left + x - area.x)) };
  }

  cellAt(area: Rect, x: number, y: number): { x: number; y: number } {
    const point = this.pointAt(area, x, y);
    return { x: point.col, y: Math.max(0, point.row - this.term.buffer.active.baseY) };
  }

  draw(grid: Grid, area: Rect, focused: boolean, colors: TerminalColors): void {
    const buffer = this.term.buffer.active;
    if (this.copy) this.reveal(area);
    const { top, left } = this.view(area);
    const cell = buffer.getNullCell();
    for (let y = 0; y < area.height; y += 1) {
      const line = buffer.getLine(top + y);
      if (!line) break;
      for (let x = 0; x < area.width; ) {
        if (!line.getCell(left + x, cell)) break;
        const width = cell.getWidth();
        const text = cell.getChars() || " ";
        if (width > 0 && x + width <= area.width) grid.set(area.x + x, area.y + y, text.charCodeAt(0) < 0x20 || text.startsWith(PLACEHOLDER) ? " " : text, clusterWidth(text) === 2 && width === 2 ? 2 : 1, cellStyle(cell));
        x += Math.max(1, width);
      }
    }
    if (this.drawing.draws()) this.images.draw(grid, area, top, left);
    const mark = (range: TextRange, bg: number) => {
      for (let row = Math.max(top, range.start.row); row <= Math.min(top + area.height - 1, range.end.row); row += 1) {
        const from = Math.max(left, row === range.start.row ? range.start.col : 0);
        const to = Math.min(left + area.width - 1, row === range.end.row ? range.end.col : this.term.cols - 1);
        if (to >= from) grid.restyle({ x: area.x + from - left, y: area.y + row - top, width: to - from + 1, height: 1 }, (id) => withLook(id, { bg }));
      }
    };
    if (this.copy) {
      for (const match of this.copy.matches) mark(match, colors.match);
      if (this.copy.current !== null) mark(this.copy.matches[this.copy.current]!, colors.current);
      const range = this.selected();
      if (range) mark(range, colors.selection);
      const { row, col } = this.copy.cursor;
      if (focused && row >= top && row < top + area.height && col >= left && col < left + area.width) grid.cursor = { x: area.x + col - left, y: area.y + row - top, shape: 2 };
      return;
    }
    if (this.selection) mark(ordered(this.selection.from, this.selection.to), colors.selection);
    if (!focused || this.offset > 0 || !this.ready) return;
    const core = (this.term as unknown as { _core: { coreService: { isCursorHidden: boolean; decPrivateModes: { cursorStyle?: string } } } })._core.coreService;
    if (core.isCursorHidden) return;
    const x = area.x + buffer.cursorX - left;
    const y = area.y + buffer.baseY + buffer.cursorY - top;
    if (y >= area.y && y < area.y + area.height) grid.cursor = { x: Math.min(x, area.x + area.width - 1), y, shape: { underline: 4, bar: 6 }[core.decPrivateModes.cursorStyle ?? ""] ?? 0 };
  }

  private get text(): TextScreen {
    return { cols: this.term.cols, buffer: this.term.buffer.active };
  }

  private reveal(area: Rect): void {
    const { baseY } = this.term.buffer.active;
    const { row } = this.copy!.cursor;
    const { top } = this.view(area);
    if (row < top) this.offset += top - row;
    else if (row >= top + area.height) this.offset -= row - (top + area.height - 1);
    this.offset = Math.max(0, Math.min(baseY, this.offset));
  }

  enterCopy(): void {
    const { baseY, cursorX, cursorY } = this.term.buffer.active;
    const row = this.offset > 0 ? baseY - this.offset + this.term.rows - 1 : baseY + cursorY;
    this.copy = { cursor: { row, col: Math.min(cursorX, this.term.cols - 1) }, anchor: null, lines: false, query: "", forward: true, typing: null, matches: [], current: null };
  }

  leaveCopy(): void {
    this.copy = null;
    this.offset = 0;
  }

  moveCopy(rows: number, cols: number): void {
    const { cursor } = this.copy!;
    const row = Math.max(0, Math.min(this.term.buffer.active.length - 1, cursor.row + rows));
    this.copy!.cursor = { row, col: Math.max(0, Math.min(this.term.cols - 1, cursor.col + cols)) };
  }

  copyTo(where: "start" | "end" | "first" | "top" | "bottom" | "paragraph-up" | "paragraph-down" | WordMotion): void {
    const copy = this.copy!;
    const { row, col } = copy.cursor;
    if (where === "top") copy.cursor = { row: 0, col: 0 };
    else if (where === "bottom") copy.cursor = { row: this.term.buffer.active.length - 1, col: 0 };
    else if (where === "start") copy.cursor = { row, col: 0 };
    else if (where === "end" || where === "first") {
      const filled = cellsOf(this.text, row)?.filter((cell) => !isBlank(cell.text)) ?? [];
      copy.cursor = { row, col: (where === "end" ? filled.at(-1) : filled[0])?.col ?? 0 };
    } else if (where === "paragraph-up" || where === "paragraph-down") copy.cursor = { row: paragraphRow(this.text, row, where === "paragraph-up" ? -1 : 1) ?? row, col };
    else copy.cursor = moveWord(this.text, copy.cursor, where) ?? copy.cursor;
  }

  search(query: string, forward: boolean): void {
    const copy = this.copy!;
    copy.query = query;
    copy.forward = forward;
    copy.matches = findAll(this.text, query);
    copy.current = null;
    this.nextMatch(1);
  }

  nextMatch(direction: 1 | -1): void {
    const copy = this.copy!;
    if (copy.matches.length === 0) return;
    const { row, col } = copy.cursor;
    const after = ({ start }: TextRange) => start.row > row || (start.row === row && start.col > col);
    const before = ({ start }: TextRange) => start.row < row || (start.row === row && start.col < col);
    const forward = copy.forward === (direction === 1);
    const found = forward ? copy.matches.findIndex(after) : copy.matches.findLastIndex(before);
    copy.current = found >= 0 ? found : forward ? 0 : copy.matches.length - 1;
    copy.cursor = copy.matches[copy.current]!.start;
  }

  private selected(): TextRange | null {
    const { anchor, cursor, lines } = this.copy!;
    if (!anchor) return null;
    const range = ordered(anchor, cursor);
    return lines ? { start: { row: range.start.row, col: 0 }, end: { row: range.end.row, col: this.term.cols - 1 } } : range;
  }

  copiedText(): string | null {
    const range = this.copy ? this.selected() : this.selection && ordered(this.selection.from, this.selection.to);
    return range && selectionText(this.text, range.start, range.end);
  }

  linkAt({ row, col }: TextPoint): string | null {
    const buffer = this.term.buffer.active;
    const links = (this.term as unknown as { _core?: { _oscLinkService?: { getLinkData(id: number): { uri: string } | undefined } } })._core?._oscLinkService;
    const own = buffer.getLine(row)?.getCell(col) as (IBufferCell & { hasExtendedAttrs?(): number; extended?: { urlId?: number } }) | undefined;
    const marked = own?.hasExtendedAttrs?.() && own.extended?.urlId ? links?.getLinkData(own.extended.urlId)?.uri : undefined;
    if (marked) return marked;
    let first = row;
    while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1;
    let text = "";
    let at = -1;
    for (let y = first; y === first || buffer.getLine(y)?.isWrapped; y += 1) {
      for (const cell of cellsOf(this.text, y) ?? []) {
        if (y === row && col >= cell.col && col <= cell.end) at = text.length;
        text += cell.text;
      }
    }
    return at < 0 ? null : urlAround(text, at);
  }

  selectWord({ row, col }: TextPoint): void {
    const cells = cellsOf(this.text, row) ?? [];
    const at = cells.findIndex((cell) => col >= cell.col && col <= cell.end);
    if (at < 0 || isBlank(cells[at]!.text)) return;
    let [from, to] = [at, at];
    const word = (index: number) => cells[index] !== undefined && !/[\s"'`()[\]{}<>|,;]/.test(cells[index]!.text);
    while (word(from - 1)) from -= 1;
    while (word(to + 1)) to += 1;
    this.selection = { from: { row, col: cells[from]!.col }, to: { row, col: cells[to]!.end } };
  }

  dispose(): void {
    this.images.clear();
    this.term.dispose();
  }
}

function ordered(a: TextPoint, b: TextPoint): TextRange {
  return a.row < b.row || (a.row === b.row && a.col <= b.col) ? { start: a, end: b } : { start: b, end: a };
}
