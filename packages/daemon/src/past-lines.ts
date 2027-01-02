import { deflateRawSync, inflateRawSync } from "node:zlib";
import headless from "@xterm/headless";
import serialize from "@xterm/addon-serialize";

const { Terminal } = headless;
const { SerializeAddon } = serialize;

type Screen = InstanceType<typeof Terminal>;
type Serializer = InstanceType<typeof SerializeAddon>;
type SerializeOptions = Pick<NonNullable<Parameters<Serializer["serialize"]>[0]>, "excludeModes" | "excludeAltBuffer">;

export interface ScreenView {
  screen: Screen;
  serializer: Serializer;
}

interface Piece {
  cols: number;
  widths: Uint32Array;
  text: Buffer;
}

const PIECE_LINES = 1000;
const PACK_AFTER_MS = 2_000;
const PACK_NEXT_MS = 20;
const VIEW_KEPT_MS = 30_000;
const BREAK = "\x1b[0m\r\n";
const FORCED_WRAP = /(-+)\x1b\[1D\x1b\[1X\x1b\[A\x1b\[\d+C\x1b\[(\d+)X\x1b\[\d+D\x1b\[B/g;

export class PastLines {
  private readonly serializer = new SerializeAddon();
  private readonly following = new SerializeAddon();
  private pieces: Piece[] = [];
  private timer: NodeJS.Timeout | null = null;
  private view: (ScreenView & { revision: number }) | null = null;
  private viewTimer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    private readonly screen: Screen,
    private readonly keptLines: number,
    private readonly limit: (cols: number) => number,
  ) {
    screen.loadAddon(this.serializer);
    this.following.activate(Object.create(screen, { rows: { value: 0 } }) as Parameters<Serializer["activate"]>[0]);
    for (const prefix of ["", "?"]) {
      screen.parser.registerCsiHandler({ ...(prefix ? { prefix } : {}), final: "J" }, (params) => {
        if (params[0] === 3 && screen.buffer.active.type === "normal") this.clear();
        return false;
      });
    }
    screen.parser.registerEscHandler({ final: "c" }, () => {
      this.clear();
      return false;
    });
  }

  get rows(): number {
    return this.screen.buffer.active.type === "normal" ? this.pieces.reduce((sum, piece) => sum + this.rowsOf(piece), 0) : 0;
  }

  get empty(): boolean {
    return this.pieces.length === 0;
  }

  private rowsOf({ widths }: Piece): number {
    return widths.reduce((sum, width) => sum + Math.max(1, Math.ceil(width / this.screen.cols)), 0);
  }

  note(): void {
    if (this.closed || this.timer || this.screen.buffer.normal.baseY < this.keptLines + PIECE_LINES) return;
    this.packAfter(PACK_AFTER_MS);
  }

  private packAfter(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.pack()) this.packAfter(PACK_NEXT_MS);
    }, ms);
    this.timer.unref();
  }

  fit(): void {
    const limit = this.limit(this.screen.cols);
    let rows = this.screen.buffer.normal.baseY + this.pieces.reduce((sum, piece) => sum + this.rowsOf(piece), 0);
    while (this.pieces.length > 0 && rows - this.rowsOf(this.pieces[0]!) >= limit) rows -= this.rowsOf(this.pieces.shift()!);
  }

  pack(): boolean {
    this.fit();
    const { buffer, rows } = this.screen;
    const { scrollTop, scrollBottom } = (this.screen as unknown as { _core: { buffer: { scrollTop: number; scrollBottom: number } } })._core.buffer;
    if (buffer.active.type !== "normal" || scrollTop !== 0 || scrollBottom !== rows - 1) return false;
    const wrapped = (row: number) => buffer.normal.getLine(row)?.isWrapped === true;
    let last = buffer.normal.length - 1;
    while (last > 0 && buffer.normal.getLine(last)!.translateToString(true) === "") last -= 1;
    for (let kept = 0; last > 0; last--) if (!wrapped(last) && ++kept >= this.keptLines + rows) break;
    if (last < PIECE_LINES) return false;
    let end = PIECE_LINES;
    while (end > 0 && wrapped(end)) end -= 1;
    if (end === 0) for (end = PIECE_LINES; wrapped(end); ) end += 1;
    const range = { start: 0, end: end - 1 };
    const text = (this.empty ? this.serializer : this.following).serialize({ range, excludeModes: true, excludeAltBuffer: true });
    this.pieces.push({ cols: this.screen.cols, widths: this.widths(end), text: deflateRawSync(text, { level: 1 }) });
    this.screen.options.scrollback = buffer.normal.baseY - end;
    this.screen.options.scrollback = this.limit(this.screen.cols);
    return true;
  }

  private widths(end: number): Uint32Array {
    const buffer = this.screen.buffer.normal;
    const cell = buffer.getNullCell();
    const widths: number[] = [];
    for (let row = 0; row < end; row++) {
      const line = buffer.getLine(row)!;
      let width = line.length;
      while (width > 0 && line.getCell(width - 1, cell)!.getChars() === "" && cell.getWidth() !== 0) width -= 1;
      if (line.isWrapped && widths.length > 0) widths[widths.length - 1]! += width;
      else widths.push(width);
      if (buffer.getLine(row + 1)?.isWrapped) widths[widths.length - 1]! += line.length - width;
    }
    return Uint32Array.from(widths);
  }

  serialize(options: SerializeOptions = {}): string {
    this.fit();
    const scrollback = this.limit(this.screen.cols);
    if (this.empty) return this.serializer.serialize({ scrollback, ...options });
    const plain = { excludeModes: true, excludeAltBuffer: true };
    const past = this.pieces.map(({ cols, text }) => {
      const ansi = inflateRawSync(text).toString("utf8");
      return cols === this.screen.cols ? ansi : ansi.replace(FORCED_WRAP, (_all, dashes: string, empty: string) => `${dashes.slice(Number(empty) + 1)}\r\n`);
    });
    const added = this.serializer.serialize({ scrollback: 0, ...options }).slice(this.serializer.serialize({ scrollback: 0, ...plain }).length);
    return [...past, this.following.serialize({ scrollback, ...plain })].join(BREAK) + added;
  }

  latest(rows: number): string {
    return this.serializer.serialize({ scrollback: Math.min(rows, this.screen.buffer.normal.baseY) });
  }

  recent(): ScreenView {
    return { screen: this.screen, serializer: this.serializer };
  }

  whole(revision: number): ScreenView {
    if (this.empty || this.screen.buffer.active.type !== "normal") return this.recent();
    const { cols, rows } = this.screen;
    if (this.view?.revision !== revision || this.view.screen.cols !== cols || this.view.screen.rows !== rows) {
      this.dropView();
      const screen = new Terminal({ cols, rows, scrollback: this.limit(cols), allowProposedApi: true, logLevel: "off" });
      const serializer = new SerializeAddon();
      screen.loadAddon(serializer);
      (screen as unknown as { _core: { writeSync(data: string): void } })._core.writeSync(this.serialize());
      this.view = { screen, serializer, revision };
    }
    if (this.viewTimer) this.viewTimer.refresh();
    else this.viewTimer = setTimeout(() => this.dropView(), VIEW_KEPT_MS).unref();
    return this.view;
  }

  private dropView(): void {
    this.view?.screen.dispose();
    this.view = null;
  }

  clear(): void {
    this.pieces = [];
    this.dropView();
  }

  dispose(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.viewTimer) clearTimeout(this.viewTimer);
    this.dropView();
  }
}
