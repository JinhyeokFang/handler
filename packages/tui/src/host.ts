import { drawChanges, type Grid } from "./grid.js";
import { InputReader, type Input } from "./input.js";
import { notification } from "./notify.js";
import { colorDepth } from "./style.js";

const FRAME_MS = 16;
const FAR_FRAME_MS = 40;
const ANSWER_WAIT_MS = 2_000;
const FLYING = 2;
const LEAVE_WAIT_MS = 1_000;

const ENTER = "\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[?1004h\x1b[>1u\x1b[?u";
const LEAVE = "\x1b[0m\x1b[<u\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?1004l\x1b[0 q\x1b[?25h\x1b[?1049l";
const MOUSE_ON = "\x1b[?1000h\x1b[?1002h\x1b[?1006h";
const MOUSE_OFF = "\x1b[?1002l\x1b[?1000l\x1b[?1006l";

export interface HostStreams {
  input: NodeJS.ReadStream;
  output: NodeJS.WriteStream;
  env: NodeJS.ProcessEnv;
}

export class Host {
  readonly far: boolean;
  private readonly depth;
  private readonly reader: InputReader;
  private shown: Grid | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lastAt = 0;
  private flying: { at: number; seen: (() => void)[] }[] = [];
  private watching: (() => void)[] = [];
  private answers = false;
  private asks = true;
  private dirty = false;
  private open = false;
  private owed = 0;
  private settled: (() => void) | null = null;
  private mouse = false;
  private title = "";
  private cursor = "";

  constructor(
    private readonly streams: HostStreams,
    private readonly paint: () => Grid,
    onInput: (input: Input) => void,
    private readonly onResize: () => void,
  ) {
    this.depth = colorDepth(streams.env);
    this.far = !!(streams.env.SSH_CONNECTION || streams.env.SSH_TTY);
    this.reader = new InputReader(
      (input) => {
        if (input.type === "answer" && input.kind === "ready") {
          this.owed = Math.max(0, this.owed - 1);
          if (this.owed === 0) this.settled?.();
        }
        if (!this.open) return;
        if (input.type !== "answer") return onInput(input);
        if (input.kind !== "ready") return;
        this.answers = true;
        for (const seen of this.flying.shift()?.seen ?? []) seen();
        if (!this.dirty) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.draw();
      },
      this.far ? 120 : 40,
    );
  }

  get cols(): number {
    return this.streams.output.columns || 80;
  }

  get rows(): number {
    return this.streams.output.rows || 24;
  }

  private readonly read = (chunk: Buffer) => this.reader.push(chunk);
  private readonly resized = () => {
    this.shown = null;
    this.onResize();
    this.draw();
  };

  start(mouse: boolean): void {
    const { input, output } = this.streams;
    if (input.isTTY) input.setRawMode(true);
    input.resume();
    input.on("data", this.read);
    output.on("resize", this.resized);
    this.open = true;
    this.shown = null;
    this.write(ENTER);
    this.mouse = false;
    this.setMouse(mouse);
    this.draw();
  }

  async stop(): Promise<void> {
    if (!this.open) return;
    this.open = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const { input, output } = this.streams;
    output.off("resize", this.resized);
    this.write(`${this.title ? "\x1b]2;\x07" : ""}${LEAVE}`);
    if (this.owed > 0 && this.asks && !input.readableEnded && !input.destroyed) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, LEAVE_WAIT_MS);
        this.settled = () => {
          clearTimeout(timer);
          resolve();
        };
        input.once("end", this.settled);
        input.once("close", this.settled);
      });
    }
    input.off("data", this.read);
    if (input.isTTY) input.setRawMode(false);
    input.pause();
  }

  setMouse(on: boolean): void {
    if (on === this.mouse) return;
    this.mouse = on;
    if (this.open) this.write(on ? MOUSE_ON : MOUSE_OFF);
  }

  setTitle(title: string): void {
    const clean = title.replace(/\p{Cc}/gu, "");
    if (clean === this.title || !this.open) return;
    this.title = clean;
    this.write(`\x1b]2;${clean}\x07`);
  }

  copy(text: string): void {
    this.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
  }

  notify(title: string, body: string): void {
    const said = notification(title, body, this.streams.env);
    if (said) this.write(said);
  }

  bell(): void {
    this.write("\x07");
  }

  repaint(): void {
    this.shown = null;
    this.draw();
  }

  draw(): void {
    this.dirty = true;
    if (!this.open || this.timer) return;
    const gap = (this.far ? FAR_FRAME_MS : FRAME_MS) - (performance.now() - this.lastAt);
    this.timer = setTimeout(() => this.frame(), Math.max(0, gap));
  }

  whenSeen(run: () => void): void {
    this.watching.push(run);
  }

  private land(): void {
    const landed = this.flying.flatMap(({ seen }) => seen);
    this.flying = [];
    for (const seen of landed) seen();
  }

  private waits(): boolean {
    if (!this.asks || this.flying.length === 0) return false;
    const waited = performance.now() - this.flying[0]!.at;
    if (waited < (this.answers ? ANSWER_WAIT_MS * 5 : ANSWER_WAIT_MS)) return this.flying.length >= FLYING;
    this.asks = this.answers;
    this.land();
    return false;
  }

  private frame(): void {
    this.timer = null;
    if (!this.open || !this.dirty) return;
    if (this.waits()) {
      this.timer = setTimeout(() => this.frame(), 100);
      return;
    }
    this.dirty = false;
    this.lastAt = performance.now();
    this.watching = [];
    const grid = this.paint();
    const seen = this.watching;
    const changes = drawChanges(this.shown, grid, this.depth);
    const cursor = grid.cursor ? `\x1b[${grid.cursor.y + 1};${grid.cursor.x + 1}H\x1b[${grid.cursor.shape} q\x1b[?25h` : "\x1b[?25l";
    this.shown = grid;
    if (!changes && cursor === this.cursor) {
      const last = this.flying.at(-1);
      if (last) last.seen.push(...seen);
      else for (const run of seen) run();
      return;
    }
    this.cursor = cursor;
    if (this.asks) {
      this.flying.push({ at: performance.now(), seen });
      if (seen.length > 0) setTimeout(() => this.waits(), ANSWER_WAIT_MS * (this.answers ? 5 : 1) + 50).unref();
    }
    else for (const run of seen) run();
    if (this.asks) this.owed += 1;
    this.write(`\x1b[?2026h${changes ? "\x1b[?25l" : ""}${changes}${cursor}\x1b[?2026l${this.asks ? "\x1b[5n" : ""}`);
  }

  private write(text: string): void {
    this.streams.output.write(text);
  }
}
