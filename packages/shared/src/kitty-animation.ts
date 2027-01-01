import { commandText, numberOf, Refused, type GraphicsImage } from "./kitty.js";

export const DEFAULT_GAP_MS = 40;
export const FRAMES_MAX_CHARS = 64 * 1024 * 1024;

type Control = Record<string, string>;
type State = "stopped" | "loading" | "running";

const STATES: Record<string, State> = { "1": "stopped", "2": "loading", "3": "running" };

export class Playback {
  readonly gaps = [0];
  current = 0;
  private state: State = "stopped";
  private mostLoops = 0;
  private loops = 0;
  private shownAt: number | null = null;

  get count(): number {
    return this.gaps.length;
  }

  add(gap: number): number {
    this.gaps.push(gap > 0 ? gap : gap < 0 ? 0 : DEFAULT_GAP_MS);
    return this.count;
  }

  setGap(frame: number, gap: number): void {
    if (frame >= 1 && frame <= this.count && gap !== 0) this.gaps[frame - 1] = Math.max(0, gap);
  }

  edited(frame: number): void {
    if (frame - 1 === this.current) this.shownAt = null;
  }

  control(control: Control): boolean {
    this.setGap(numberOf(control, "r"), numberOf(control, "z"));
    const shown = numberOf(control, "c");
    const moved = shown >= 1 && shown <= this.count && shown - 1 !== this.current;
    if (moved) {
      this.current = shown - 1;
      this.shownAt = null;
    }
    const state = STATES[control.s ?? ""];
    if (state) {
      if (this.state === "stopped" && state !== "stopped") this.shownAt = null;
      this.state = state;
      this.loops = 0;
    }
    const loops = numberOf(control, "v");
    if (loops > 0) this.mostLoops = loops - 1;
    return moved;
  }

  tick(now: number): { moved: boolean; wait: number | null } {
    const still = { moved: false, wait: null };
    if (this.state === "stopped" || this.count === 1 || this.gaps.every((gap) => gap === 0)) return still;
    if (this.mostLoops > 0 && this.loops >= this.mostLoops) return still;
    this.shownAt = this.shownAt === null || this.shownAt > now ? now : this.shownAt;
    const due = this.shownAt + this.gaps[this.current]!;
    if (now < due) return { moved: false, wait: due - now };
    let next = this.current;
    do {
      next = (next + 1) % this.count;
      if (next !== 0) continue;
      if (this.state === "loading") return still;
      this.loops += 1;
      if (this.mostLoops > 0 && this.loops >= this.mostLoops) return still;
    } while (this.gaps[next] === 0);
    this.current = next;
    this.shownAt = now;
    return { moved: true, wait: this.gaps[next]! };
  }

  controls(): Control[] {
    const state = Object.entries(STATES).find(([, name]) => name === this.state)![0];
    return [...this.gaps.map((gap, index) => ({ r: String(index + 1), z: String(gap || -1) })), { s: state, ...(this.mostLoops > 0 ? { v: String(this.mostLoops + 1) } : {}), c: String(this.current + 1) }];
  }
}

interface Step {
  text: string;
  writes: number;
  reads: number[];
}

export interface FramePart {
  width: number;
  height: number;
  opaque: boolean;
}

export class FrameLog {
  readonly play = new Playback();
  private steps: Step[] = [];
  chars = 0;

  constructor(
    private readonly image: GraphicsImage,
    private readonly most: () => number = () => FRAMES_MAX_CHARS,
  ) {}

  frame(control: Control, part: FramePart, text: (control: Control) => string): { text: string; frame: number } {
    const { width, height } = this.image;
    if (part.width > width || part.height > height) throw new Refused("EINVAL: frame dimensions exceed image");
    const asked = numberOf(control, "r");
    const made = asked < 1 || asked > this.play.count;
    const base = numberOf(control, "c");
    const frame = made ? this.play.count + 1 : asked;
    control.r = String(frame);
    if (made && base > this.play.count) throw new Refused("EINVAL: base frame not found");
    const [x, y] = [numberOf(control, "x"), numberOf(control, "y")];
    const covers = !made && x === 0 && y === 0 && part.width === width && part.height === height && (part.opaque || control.X === "1");
    const step = { text: text({ ...control, z: String(numberOf(control, "z") || (made ? DEFAULT_GAP_MS : 0)) }), writes: frame, reads: made && base > 0 ? [base] : [] };
    if (this.chars + step.text.length > this.most() && !covers) throw new Refused("ENOSPC: animation frame storage full");
    if (made) this.play.add(numberOf(control, "z"));
    else {
      this.play.setGap(frame, numberOf(control, "z"));
      this.play.edited(frame);
    }
    if (covers) this.forget(frame);
    this.keep(step);
    return { text: step.text, frame };
  }

  compose(control: Control): string {
    const { width, height } = this.image;
    const [from, to] = [numberOf(control, "r"), numberOf(control, "c")];
    if (from < 1 || from > this.play.count) throw new Refused("ENOENT: source frame not found");
    if (to < 1 || to > this.play.count) throw new Refused("ENOENT: destination frame not found");
    const size = { width: numberOf(control, "w") || width, height: numberOf(control, "h") || height };
    const at = { x: numberOf(control, "x"), y: numberOf(control, "y") };
    const source = { x: numberOf(control, "X"), y: numberOf(control, "Y") };
    if (at.x + size.width > width || at.y + size.height > height) throw new Refused("EINVAL: destination rectangle out of bounds");
    if (source.x + size.width > width || source.y + size.height > height) throw new Refused("EINVAL: source rectangle out of bounds");
    if (from === to && Math.abs(source.x - at.x) < size.width && Math.abs(source.y - at.y) < size.height) throw new Refused("EINVAL: source and destination rectangles overlap");
    const text = commandText({ ...control, a: "c", i: this.image.id, I: undefined, q: 2 });
    this.keep({ text, writes: to, reads: [from] });
    return text;
  }

  control(control: Control): string {
    this.play.control(control);
    return this.controlText(control);
  }

  restore(): string {
    return `${this.steps.map((step) => step.text).join("")}${this.play.controls().map((control) => this.controlText(control)).join("")}`;
  }

  private controlText(control: Control): string {
    return commandText({ ...control, a: "a", i: this.image.id, I: undefined, q: 2 });
  }

  private keep(step: Step): void {
    this.steps.push(step);
    this.chars += step.text.length;
  }

  private forget(frame: number): void {
    const used = this.steps.findLastIndex((step) => step.reads.includes(frame));
    const made = this.steps.findIndex((step) => step.writes === frame);
    this.steps = this.steps.filter((step, index) => index <= used || index === made || step.writes !== frame);
    this.chars = this.steps.reduce((sum, step) => sum + step.text.length, 0);
  }
}

interface MovedTerminal {
  cols: number;
  rows: number;
  buffer: { active: { cursorX: number; cursorY: number } };
}

interface Insides {
  _core: { _inputHandler: { index(): boolean }; _bufferService: { buffer: { x: number; scrollBottom: number } } };
}

export const AFTER_IMAGE = { prefix: ">", final: "z" } as const;

export function afterImageText(columns: number, rows: number): string {
  return `\x1b[>${columns};${rows}z`;
}

export function moveAfterImage(term: MovedTerminal, params: (number | number[])[]): boolean {
  const [columns, rows] = [Number(params[0] ?? 1), Number(params[1] ?? 1)];
  const { cursorX, cursorY } = term.buffer.active;
  const { _inputHandler: input, _bufferService: service } = (term as unknown as Insides)._core;
  const wraps = cursorX + columns >= term.cols;
  const down = Math.min(rows - 1 + (wraps ? 1 : 0), Math.max(0, service.buffer.scrollBottom - cursorY) + term.rows);
  for (let count = 0; count < down; count += 1) input.index();
  service.buffer.x = wraps ? 0 : cursorX + columns;
  return true;
}
