import type { GraphicsCommand } from "@handler/shared/kitty";

const MOST_KEPT_CHARS = 16 * 1024 * 1024;
const MOST_KEPT = 400;
const MOST_TRIES = 2;
const TRIES_MS = 60_000;

export interface Size {
  width: number;
  height: number;
}

export class Picture {
  dead = false;
  refused = false;
  onRefused: () => void = () => undefined;
  private tries = 0;
  private lostAt = -Infinity;
  private commands: GraphicsCommand[] = [];
  private first = 0;
  private chars = 0;
  private asked = false;

  constructor(
    readonly width: number,
    readonly height: number,
    start: GraphicsCommand,
    private readonly again: () => void = () => undefined,
  ) {
    this.add(start);
  }

  lost(): void {
    const now = performance.now();
    this.tries = now - this.lostAt > TRIES_MS ? 1 : this.tries + 1;
    this.lostAt = now;
    if (this.tries < MOST_TRIES || this.refused) return;
    this.refused = true;
    this.onRefused();
  }

  get count(): number {
    return this.first + this.commands.length;
  }

  get bytes(): number {
    return this.width * this.height * 4;
  }

  add(command: GraphicsCommand): void {
    this.commands.push(command);
    this.chars += command.payload.length;
    if (this.commands.length <= MOST_KEPT && (this.chars <= MOST_KEPT_CHARS || this.commands.length === 1)) return;
    const gone = this.commands.splice(0, this.commands.length - 1);
    this.first += gone.length;
    this.chars = command.payload.length;
  }

  since(count: number): GraphicsCommand[] | null {
    if (count >= this.first) return this.commands.slice(count - this.first);
    if (!this.asked) this.again();
    this.asked = true;
    return null;
  }
}

export interface PicturePlace {
  picture: Picture;
  x: number;
  y: number;
  columns: number;
  rows: number;
  shown: Size;
  offset: { x: number; y: number };
  source: { x: number; y: number; width: number; height: number };
  z: number;
}
