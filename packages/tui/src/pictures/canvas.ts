import { commandText, type GraphicsCommand } from "@handler/shared/kitty";
import type { Grid, Rect } from "../grid.js";
import type { Picture, PicturePlace, Size } from "./picture.js";

const CHUNK = 4096;
const MOST_HELD_BYTES = 192 * 1024 * 1024;
const MOST_PLACEMENTS = 1_000_000;

const TOLD: Record<string, string> = { t: "fsvo", f: "rczxyXYsvfo", a: "srzcv", c: "rcxywhXYC" };

type Control = Record<string, string | number | undefined>;

interface Sent {
  id: number;
  count: number;
  whole: boolean;
  seenAt: number;
}

interface Part {
  picture: Picture;
  x: number;
  y: number;
  control: Control;
}

export interface PicturePlan {
  before: string;
  after: string;
}

export function commandPieces(control: Control, payload: string): string[] {
  if (payload.length <= CHUNK) return [commandText({ ...control, q: 2 }, payload)];
  const frame = control.a === "f" ? "f" : undefined;
  const pieces: string[] = [];
  for (let at = 0; at < payload.length; at += CHUNK) pieces.push(commandText({ ...(at === 0 ? control : { a: frame }), m: at + CHUNK < payload.length ? 1 : 0, q: 2 }, payload.slice(at, at + CHUNK)));
  return pieces;
}

export function rectsOf(grid: Grid): Map<number, Rect[]> {
  const found = new Map<number, Rect[]>();
  const { marks, cols, rows } = grid;
  if (!marks) return found;
  let open = new Map<string, Rect>();
  for (let y = 0; y < rows; y += 1) {
    const next = new Map<string, Rect>();
    for (let x = 0; x < cols; ) {
      const mark = marks[y * cols + x]!;
      let end = x + 1;
      while (end < cols && marks[y * cols + end] === mark) end += 1;
      if (mark > 0) {
        const key = `${mark} ${x} ${end}`;
        let rect = open.get(key);
        if (rect) rect.height += 1;
        else {
          rect = { x, y, width: end - x, height: 1 };
          found.set(mark, [...(found.get(mark) ?? []), rect]);
        }
        next.set(key, rect);
      }
      x = end;
    }
    open = next;
  }
  return found;
}

export function partOf(place: PicturePlace, rect: Rect, cell: Size): Omit<Part, "picture"> | null {
  const { shown, offset, source } = place;
  const [left, top] = [(rect.x - place.x) * cell.width, (rect.y - place.y) * cell.height];
  const from = { x: Math.max(left, offset.x), y: Math.max(top, offset.y) };
  const to = { x: Math.min(left + rect.width * cell.width, offset.x + shown.width), y: Math.min(top + rect.height * cell.height, offset.y + shown.height) };
  if (to.x - from.x < 0.5 || to.y - from.y < 0.5) return null;
  const [across, down] = [source.width / shown.width, source.height / shown.height];
  const skip = { x: Math.floor((from.x - left) / cell.width), y: Math.floor((from.y - top) / cell.height) };
  const given = { x: Math.round(from.x - left - skip.x * cell.width), y: Math.round(from.y - top - skip.y * cell.height) };
  const x = Math.min(source.width - 1, Math.round((from.x - offset.x) * across));
  const y = Math.min(source.height - 1, Math.round((from.y - offset.y) * down));
  const control: Control = {
    x: source.x + x || undefined,
    y: source.y + y || undefined,
    w: Math.max(1, Math.min(source.width - x, Math.round((to.x - from.x) * across))),
    h: Math.max(1, Math.min(source.height - y, Math.round((to.y - from.y) * down))),
    X: given.x || undefined,
    Y: given.y || undefined,
    z: place.z || undefined,
  };
  if (across !== 1 || down !== 1) Object.assign(control, { c: Math.max(1, Math.round((to.x - left) / cell.width) - skip.x), r: Math.max(1, Math.round((to.y - top) / cell.height) - skip.y) });
  return { x: rect.x + skip.x, y: rect.y + skip.y, control };
}

export class Canvas {
  private readonly sent = new Map<Picture, Sent>();
  private shown = new Map<string, { id: number; placement: number }>();
  private waiting: Picture[] = [];
  private sending: { picture: Picture; pieces: string[]; open: boolean } | null = null;
  private nextId = 0x10000000 + Math.floor(Math.random() * 0x40000000);
  private nextPlacement = 1;

  get busy(): boolean {
    return this.sending !== null;
  }

  get wants(): boolean {
    return this.sending !== null || this.waiting.length > 0;
  }

  wiped(): void {
    this.shown.clear();
  }

  lost(id: number): boolean {
    for (const [picture, sent] of this.sent) {
      if (sent.id !== id) continue;
      this.sent.delete(picture);
      for (const [key, shown] of this.shown) if (shown.id === id) this.shown.delete(key);
      picture.lost();
      return true;
    }
    return false;
  }

  plan(grid: Grid, cell: Size): PicturePlan {
    const now = performance.now();
    const parts = new Map<string, Part & { id: number }>();
    const wanted = new Set<Picture>();
    let before = "";
    let text = "";
    for (const [mark, rects] of rectsOf(grid)) {
      const place = grid.pictures[mark - 1]!;
      const { picture } = place;
      if (picture.refused) continue;
      const sent = this.sent.get(picture);
      if (sent) sent.seenAt = now;
      if (!sent?.whole) {
        wanted.add(picture);
        continue;
      }
      for (const rect of rects) {
        const part = partOf(place, rect, cell);
        if (part) parts.set(JSON.stringify([sent.id, part]), { ...part, picture, id: sent.id });
      }
    }
    this.waiting = [...wanted].filter((picture) => !picture.dead && picture !== this.sending?.picture);
    if (this.sending && !wanted.has(this.sending.picture)) before += this.drop();
    const moved = [...new Set([...parts.values()].map(({ picture }) => picture))].map((picture) => ({ picture, sent: this.sent.get(picture)! })).filter(({ picture, sent }) => sent.count !== picture.count);
    for (const { picture, sent } of moved) {
      const commands = picture.since(sent.count);
      if (commands) text += commands.flatMap((command) => this.pieces(command, sent.id)).join("");
    }
    const gone = [...this.shown].filter(([key]) => !parts.has(key));
    const fresh = [...parts].filter(([key]) => !this.shown.has(key));
    const old = this.spare();
    if (this.busy || (!text && gone.length === 0 && fresh.length === 0 && old.length === 0)) return { before, after: "" };
    for (const { picture, sent } of moved) sent.count = picture.count;
    for (const [key, { id, placement }] of gone) {
      before += commandText({ a: "d", d: "i", i: id, p: placement, q: 2 });
      this.shown.delete(key);
    }
    for (const picture of old) {
      before += commandText({ a: "d", d: "I", i: this.sent.get(picture)!.id, q: 2 });
      this.sent.delete(picture);
    }
    let after = text;
    for (const [key, { x, y, control, id }] of fresh) {
      const placement = this.nextPlacement;
      this.nextPlacement = (this.nextPlacement % MOST_PLACEMENTS) + 1;
      after += `\x1b[${y + 1};${x + 1}H${commandText({ a: "p", i: id, p: placement, ...control, C: 1, q: 1 })}`;
      this.shown.set(key, { id, placement });
    }
    return { before, after };
  }

  piece(): string | null {
    if (!this.sending) {
      const picture = this.waiting.shift();
      const commands = picture?.since(0);
      if (!picture || !commands) return null;
      const id = this.nextId++;
      this.sent.set(picture, { id, count: picture.count, whole: false, seenAt: performance.now() });
      this.sending = { picture, pieces: commands.flatMap((command) => this.pieces(command, id)), open: false };
    }
    const { picture, pieces } = this.sending;
    const piece = pieces.shift()!;
    this.sending.open = piece.includes("m=1,");
    if (pieces.length === 0) {
      this.sending = null;
      this.sent.get(picture)!.whole = true;
    }
    return piece;
  }

  private drop(): string {
    const { picture, open } = this.sending!;
    const { id } = this.sent.get(picture)!;
    this.sending = null;
    this.sent.delete(picture);
    return (open ? commandText({ m: 0, q: 2 }) : "") + commandText({ a: "d", d: "I", i: id, q: 2 });
  }

  clear(): string {
    const text = (this.sending ? this.drop() : "") + [...this.sent.values()].map(({ id }) => commandText({ a: "d", d: "I", i: id, q: 2 })).join("");
    this.sent.clear();
    this.shown.clear();
    this.waiting = [];
    return text;
  }

  private pieces({ control, payload }: GraphicsCommand, id: number): string[] {
    const action = control.a ?? "";
    return commandPieces({ a: action, i: id, ...Object.fromEntries((TOLD[action] ?? "").split("").filter((key) => control[key] !== undefined).map((key) => [key, control[key]])) }, payload);
  }

  private spare(): Picture[] {
    const held = [...this.sent].filter(([, { whole }]) => whole);
    const dead = held.filter(([picture]) => picture.dead).map(([picture]) => picture);
    let bytes = held.reduce((sum, [picture]) => sum + (picture.dead ? 0 : picture.bytes), 0);
    const used = new Set([...this.shown.values()].map(({ id }) => id));
    for (const [picture, { id }] of held.filter(([picture]) => !picture.dead).sort(([, a], [, b]) => a.seenAt - b.seenAt)) {
      if (bytes <= MOST_HELD_BYTES) break;
      if (used.has(id)) continue;
      dead.push(picture);
      bytes -= picture.bytes;
    }
    return dead;
  }
}
