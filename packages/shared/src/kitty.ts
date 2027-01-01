const START = "\x1b_G";
const END = "\x1b\\";
const COMMAND_END = /[\x18\x1a\x1b\x80-\uffff]/;
const SHOWN_AFTER_COMMAND = /[^\x18\x1a\x1b\x9c]/;
const HELD_MAX_CHARS = 65 * 1024 * 1024;
const MAX_PLACEMENTS = 4096;
const PNG_HEAD_CHARS = 32;
const PNG = 100;
export const MAX_SIDE = 10_000;
export const IMAGE_MAX_BYTES = 64 * 1024 * 1024;
const CONTROL_PAIR = /^([A-Za-z])=(-?[0-9]{1,10}|[A-Za-z])$/;
const PLACEHOLDER = "\u{10EEEE}";
const POSITION_MARKS =
  "305 30d-30e 310 312 33d-33f 346 34a-34c 350-352 357 35b 363-36f 483-487 592-595 597-599 59c-5a1 5a8-5a9 5ab-5ac 5af 5c4 610-617 657-65b 65d-65e 6d6-6dc 6df-6e2 6e4 6e7-6e8 6eb-6ec 730 732-733 735-736 73a 73d 73f-741 743 745 747 749-74a 7eb-7f1 7f3 816-819 81b-823 825-827 829-82d 951 953-954 f82-f83 f86-f87 135d-135f 17dd 193a 1a17 1a75-1a7c 1b6b 1b6d-1b73 1cd0-1cd2 1cda-1cdb 1ce0 1dc0-1dc1 1dc3-1dc9 1dcb-1dcc 1dd1-1de6 1dfe 20d0-20d1 20d4-20d7 20db-20dc 20e1 20e7 20e9 20f0 2cef-2cf1 2de0-2dff a66f a67c-a67d a6f0-a6f1 a8e0-a8f1 aab0 aab2-aab3 aab7-aab8 aabe-aabf aac1 fe20-fe26 10a0f 10a38 1d185-1d189 1d1aa-1d1ad 1d242-1d244";
const positions = new Map(
  POSITION_MARKS.split(" ")
    .flatMap((run) => {
      const [first, last = first] = run.split("-").map((code) => Number.parseInt(code, 16)) as [number, number?];
      return Array.from({ length: last - first + 1 }, (_, step) => first + step);
    })
    .map((code, index) => [String.fromCodePoint(code), index]),
);

export interface GraphicsCommand {
  control: Record<string, string>;
  payload: string;
  cut?: true;
}

export type StreamPart = string | GraphicsCommand;

function partialStart(text: string): number {
  for (let size = Math.min(START.length - 1, text.length); size > 0; size -= 1) if (text.endsWith(START.slice(0, size))) return text.length - size;
  return -1;
}

export function parseCommand(body: string): GraphicsCommand {
  const at = body.indexOf(";");
  const control: Record<string, string> = {};
  for (const pair of (at < 0 ? body : body.slice(0, at)).split(",")) {
    const [, key, value] = CONTROL_PAIR.exec(pair) ?? [];
    if (key && value) control[key] = value;
  }
  return { control, payload: at < 0 ? "" : body.slice(at + 1) };
}

export function commandText(control: Record<string, string | number | undefined>, payload = ""): string {
  const pairs = Object.entries(control).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${value}`);
  return `${START}${pairs.join(",")}${payload ? `;${payload}` : ""}${END}`;
}

export class GraphicsReader {
  private held: string[] = [];
  private heldChars = 0;
  private inside = false;
  private escaped = false;
  private tooLong = false;

  read(data: string): StreamPart[] {
    const parts: StreamPart[] = [];
    let rest = this.inside ? data : this.takeHeld() + data;
    while (rest.length > 0) {
      if (this.escaped) {
        this.escaped = false;
        if (rest.startsWith("\\") && !this.tooLong) {
          parts.push(parseCommand(this.takeHeld()));
          this.inside = false;
        } else parts.push(this.drop());
        rest = rest.startsWith("\\") ? rest.slice(1) : `\x1b${rest}`;
        continue;
      }
      if (this.inside) {
        const end = rest.search(COMMAND_END);
        this.hold(end < 0 ? rest : rest.slice(0, end));
        if (end < 0) break;
        this.escaped = rest[end] === "\x1b";
        if (!this.escaped) parts.push(this.drop());
        rest = rest.slice(SHOWN_AFTER_COMMAND.test(rest[end]!) ? end : end + 1);
        continue;
      }
      const start = rest.indexOf(START);
      if (start < 0) {
        const partial = partialStart(rest);
        if (partial >= 0) this.held.push(rest.slice(partial));
        const text = partial < 0 ? rest : rest.slice(0, partial);
        if (text) parts.push(text);
        break;
      }
      if (start > 0) parts.push(rest.slice(0, start));
      rest = rest.slice(start + START.length);
      this.inside = true;
    }
    return parts;
  }

  reset(): void {
    this.takeHeld();
    this.inside = false;
    this.escaped = false;
  }

  private drop(): GraphicsCommand {
    this.takeHeld();
    this.inside = false;
    return { control: {}, payload: "", cut: true };
  }

  private hold(text: string): void {
    if (this.tooLong || text === "") return;
    this.held.push(text);
    this.heldChars += text.length;
    if (this.heldChars <= HELD_MAX_CHARS) return;
    this.takeHeld();
    this.tooLong = true;
  }

  private takeHeld(): string {
    const text = this.held.join("");
    this.held = [];
    this.heldChars = 0;
    this.tooLong = false;
    return text;
  }
}

export function pngSize(base64: string): { width: number; height: number } | null {
  let head: string;
  try {
    head = atob(base64.slice(0, PNG_HEAD_CHARS));
  } catch {
    return null;
  }
  if (!head.startsWith("\x89PNG\r\n\x1a\n")) return null;
  const read = (at: number) => [0, 1, 2, 3].reduce((sum, step) => sum * 256 + head.charCodeAt(at + step), 0);
  return { width: read(16), height: read(20) };
}

export class Refused extends Error {}

export function imageBytes(width: number, height: number, format: number): number {
  if (width < 1 || height < 1) throw new Refused("EINVAL: dimensions required");
  if (width > MAX_SIDE || height > MAX_SIDE) throw new Refused("EINVAL: dimensions too large");
  const bytes = (width * height * (format === PNG ? 32 : format)) / 8;
  if (bytes > IMAGE_MAX_BYTES) throw new Refused("ENOMEM: out of memory");
  return bytes;
}

export interface PlaceholderCell {
  image: number;
  high: number | null;
  placement: number;
  row: number | null;
  column: number | null;
}

export function placeholderCell(text: string, color: number, underline: number): PlaceholderCell | null {
  if (!text.startsWith(PLACEHOLDER)) return null;
  const [row, column, high] = [...text.slice(PLACEHOLDER.length)].map((mark) => positions.get(mark) ?? null);
  return { image: color, high: high ?? null, placement: underline, row: row ?? null, column: column ?? null };
}

export function continued(cell: PlaceholderCell, before: PlaceholderCell | null): PlaceholderCell {
  const follows =
    before !== null &&
    before.image === cell.image &&
    before.placement === cell.placement &&
    (cell.row === null || cell.row === before.row) &&
    (cell.column === null || cell.column === before.column! + 1) &&
    (cell.high === null || cell.high === before.high);
  if (follows) return { ...cell, row: before.row, column: before.column! + 1, high: before.high };
  return { ...cell, row: cell.row ?? 0, column: cell.column ?? 0, high: cell.high ?? 0 };
}

export function numberOf(control: Record<string, string>, key: string, fallback = 0): number {
  const value = Number(control[key]);
  return control[key] !== undefined && Number.isInteger(value) ? value : fallback;
}

export interface LineMark {
  readonly line: number;
  readonly isDisposed: boolean;
  dispose(): void;
}

export function fixedMark(line: number): LineMark {
  return { line, isDisposed: false, dispose: () => undefined };
}

export interface GraphicsScreen {
  mark(): LineMark;
  column(): number;
  top(): number;
  rows(): number;
  alternate(): boolean;
  cell(): { width: number; height: number };
}

export interface GraphicsImage {
  id: number;
  number: number;
  width: number;
  height: number;
}

export interface GraphicsPlacement<T extends GraphicsImage> {
  image: T;
  id: number;
  mark: LineMark;
  column: number;
  alternate: boolean;
  z: number;
  source: { x: number; y: number; width: number; height: number };
  offset: { x: number; y: number };
  asked: { columns: number; rows: number };
  columns: number;
  rows: number;
  control: Record<string, string>;
}

export function placedCells(image: GraphicsImage, control: Record<string, string>, cell: { width: number; height: number }) {
  const given = (key: string, most = MAX_SIDE) => Math.max(0, Math.min(numberOf(control, key), most));
  const x = given("x", image.width);
  const y = given("y", image.height);
  const width = Math.min(given("w") || image.width, image.width - x);
  const height = Math.min(given("h") || image.height, image.height - y);
  const asked = { columns: given("c"), rows: given("r") };
  const offset = { x: given("X"), y: given("Y") };
  const across = (pixels: number) => Math.max(1, Math.min(Math.ceil(pixels / cell.width), MAX_SIDE));
  const down = (pixels: number) => Math.max(1, Math.min(Math.ceil(pixels / cell.height), MAX_SIDE));
  let columns = asked.columns;
  let rows = asked.rows;
  if (!columns && !rows) {
    columns = across(width + offset.x);
    rows = down(height + offset.y);
  } else if (!columns) columns = across((rows * cell.height * width) / Math.max(1, height));
  else if (!rows) rows = down((columns * cell.width * height) / Math.max(1, width));
  return { source: { x, y, width, height }, asked, offset, columns, rows };
}

export interface VirtualPlacement<T extends GraphicsImage> {
  image: T;
  id: number;
  control: Record<string, string>;
}

export class GraphicsBoard<T extends GraphicsImage> {
  readonly images = new Map<number, T>();
  virtual: VirtualPlacement<T>[] = [];
  placements: GraphicsPlacement<T>[] = [];

  constructor(
    private readonly screen: GraphicsScreen,
    private readonly changed: () => void = () => undefined,
  ) {}

  store(image: T): void {
    this.drop((placement) => placement.image.id === image.id);
    this.dropVirtual(image.id, 0);
    this.images.delete(image.id);
    this.images.set(image.id, image);
  }

  place(image: T, control: Record<string, string>): GraphicsPlacement<T> {
    const id = numberOf(control, "p");
    if (id > 0) this.drop((placement) => placement.image.id === image.id && placement.id === id);
    const placement = { image, id, mark: this.screen.mark(), column: this.screen.column(), alternate: this.screen.alternate(), z: numberOf(control, "z"), control, ...placedCells(image, control, this.screen.cell()) };
    this.placements.push(placement);
    if (this.placements.length > MAX_PLACEMENTS) this.placements.shift()!.mark.dispose();
    this.changed();
    return placement;
  }

  placeVirtual(image: T, control: Record<string, string>): void {
    const id = numberOf(control, "p");
    this.virtual = this.virtual.filter((placement) => placement.image.id !== image.id || placement.id !== id);
    this.virtual.push({ image, id, control });
    if (this.virtual.length > MAX_PLACEMENTS) this.virtual.shift();
    this.changed();
  }

  virtualFor(cell: PlaceholderCell): VirtualPlacement<T> | undefined {
    const image = cell.image + (cell.high ?? 0) * 0x1000000;
    return this.virtual.find((placement) => placement.image.id === image && (cell.placement === 0 || placement.id === cell.placement));
  }

  private dropVirtual(imageId: number, placementId: number): void {
    const kept = this.virtual.filter((placement) => placement.image.id !== imageId || (placementId !== 0 && placement.id !== placementId));
    if (kept.length === this.virtual.length) return;
    this.virtual = kept;
    this.changed();
  }

  remove(control: Record<string, string>): T[] {
    const what = control.d ?? "a";
    const kind = what.toLowerCase();
    const id = numberOf(control, "i");
    const placementId = numberOf(control, "p");
    const line = this.screen.top() + numberOf(control, "y") - 1;
    const column = numberOf(control, "x") - 1;
    const z = numberOf(control, "z");
    const covers = (placement: GraphicsPlacement<T>, x: number | null, y: number | null) =>
      this.current(placement) &&
      (x === null || (x >= placement.column && x < placement.column + placement.columns)) &&
      (y === null || (y >= placement.mark.line && y < placement.mark.line + placement.rows));
    const cursor = () => {
      const mark = this.screen.mark();
      const at = { x: this.screen.column(), y: mark.line };
      mark.dispose();
      return at;
    };
    const at = kind === "c" ? cursor() : { x: 0, y: 0 };
    const matches: Record<string, (placement: GraphicsPlacement<T>) => boolean> = {
      a: (placement) => this.current(placement) && this.visible(placement),
      i: (placement) => placement.image.id === id && (placementId === 0 || placement.id === placementId),
      c: (placement) => covers(placement, at.x, at.y),
      p: (placement) => covers(placement, column, line),
      q: (placement) => covers(placement, column, line) && placement.z === z,
      x: (placement) => covers(placement, column, null),
      y: (placement) => covers(placement, null, line),
      z: (placement) => this.current(placement) && placement.z === z,
      r: (placement) => placement.image.id >= numberOf(control, "x") && placement.image.id <= numberOf(control, "y"),
    };
    const match = matches[kind];
    if (!match) return [];
    if (kind === "i") this.dropVirtual(id, placementId);
    const touched = new Set(this.drop(match).map((placement) => placement.image.id));
    if (what === kind) return [];
    if (kind === "i") touched.add(id);
    if (kind === "r") for (const key of this.images.keys()) if (key >= numberOf(control, "x") && key <= numberOf(control, "y")) touched.add(key);
    const used = new Set([...this.placements, ...this.virtual].map((placement) => placement.image.id));
    const removed = [...touched].flatMap((key) => (used.has(key) ? [] : (this.images.get(key) ?? [])));
    for (const image of removed) this.images.delete(image.id);
    return removed;
  }

  eraseScreen(): void {
    this.drop((placement) => this.current(placement) && this.visible(placement));
  }

  erasePast(): void {
    this.drop((placement) => this.current(placement) && placement.mark.line + placement.rows <= this.screen.top());
  }

  leaveAlternate(): void {
    this.drop((placement) => placement.alternate);
  }

  clear(): void {
    this.drop(() => true);
    this.virtual = [];
    this.images.clear();
  }

  shown(): GraphicsPlacement<T>[] {
    this.drop((placement) => placement.mark.isDisposed);
    return this.placements.filter((placement) => this.current(placement));
  }

  private current(placement: GraphicsPlacement<T>): boolean {
    return placement.alternate === this.screen.alternate();
  }

  private visible(placement: GraphicsPlacement<T>): boolean {
    const top = this.screen.top();
    return placement.mark.line + placement.rows > top && placement.mark.line < top + this.screen.rows();
  }

  private drop(match: (placement: GraphicsPlacement<T>) => boolean): GraphicsPlacement<T>[] {
    const dropped = this.placements.filter(match);
    if (dropped.length === 0) return dropped;
    const gone = new Set(dropped);
    this.placements = this.placements.filter((placement) => !gone.has(placement));
    for (const placement of dropped) placement.mark.dispose();
    this.changed();
    return dropped;
  }
}
