import { drawChanges, type Grid } from "./grid.js";
import { InputReader, type Input } from "./input.js";
import { notification } from "./notify.js";
import { Canvas } from "./pictures/canvas.js";
import type { Size } from "./pictures/picture.js";
import { colorDepth } from "./style.js";

const FRAME_MS = 16;
const FAR_FRAME_MS = 40;
const ANSWER_WAIT_MS = 2_000;
const FLYING = 2;
const LEAVE_WAIT_MS = 1_000;
const PIECES = 4;
const PIECE_CHARS = 32 * 1024;
const ASK_ID = 31;
const USUAL_CELL: Size = { width: 10, height: 20 };
const ASK_CELL = "\x1b[16t\x1b[14t";
const ASK_GRAPHICS = `\x1b_Gi=${ASK_ID},s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\`;
const NO_GRAPHICS = /^(?:screen|tmux|linux|dumb)/;

const ENTER = "\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[?1004h\x1b[>1u\x1b[?u";
const LEAVE = "\x1b[0m\x1b[<u\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?1004l\x1b[0 q\x1b[?25h\x1b[?1049l";
const MOUSE_ON = "\x1b[?1000h\x1b[?1002h\x1b[?1006h";
const MOUSE_OFF = "\x1b[?1002l\x1b[?1000l\x1b[?1006l";

export interface HostStreams {
  input: NodeJS.ReadStream;
  output: NodeJS.WriteStream;
  env: NodeJS.ProcessEnv;
  pace?: Pace;
}

export interface Pace {
  busy(): boolean;
  whenLanded(run: () => void): void;
}

export class Host {
  readonly far: boolean;
  private readonly depth;
  private readonly reader: InputReader;
  private shown: Grid | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lastAt = 0;
  private flying: { at: number; seen: (() => void)[]; piece?: true }[] = [];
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
  private readonly canvas = new Canvas();
  private graphics: boolean | null = false;
  private measured: Size | null = null;
  private stalled: NodeJS.Timeout | null = null;

  constructor(
    private readonly streams: HostStreams,
    private readonly paint: () => Grid,
    onInput: (input: Input) => void,
    private readonly onResize: () => void,
    private readonly onLook: () => void = () => undefined,
  ) {
    this.depth = colorDepth(streams.env);
    this.asks = !streams.pace;
    this.far = !!(streams.env.SSH_CONNECTION || streams.env.SSH_TTY);
    this.reader = new InputReader(
      (input) => {
        if (input.type === "answer" && input.kind === "ready") {
          this.owed = Math.max(0, this.owed - 1);
          if (this.owed === 0) this.settled?.();
        }
        if (!this.open) return;
        if (input.type !== "answer") return onInput(input);
        if (input.kind !== "ready") return this.learn(input);
        if (this.graphics === null) this.learn({ type: "answer", kind: "graphics", id: ASK_ID, said: "" });
        this.answers = true;
        const landed = this.flying.shift();
        for (const seen of landed?.seen ?? []) seen();
        if (landed?.piece) this.pump();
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

  get draws(): boolean {
    return this.graphics !== false;
  }

  get cell(): Size | null {
    return this.graphics ? (this.measured ?? USUAL_CELL) : null;
  }

  private learn(answer: Extract<Input, { type: "answer" }>): void {
    const before = JSON.stringify(this.cell);
    const drew = this.draws;
    if (answer.kind === "graphics" && answer.id === ASK_ID) this.graphics = this.graphics || answer.said === "OK";
    else if (answer.kind === "graphics") {
      if (answer.said !== "OK" && this.canvas.lost(answer.id)) this.draw();
      return;
    } else if (answer.kind === "cell") this.measured = { width: answer.width, height: answer.height };
    else if (answer.kind === "screen") this.measured = { width: answer.width / this.cols, height: answer.height / this.rows };
    if (before !== JSON.stringify(this.cell) || drew !== this.draws) this.onLook();
  }

  private readonly read = (chunk: Buffer) => this.reader.push(chunk);
  private readonly resized = () => {
    this.shown = null;
    if (this.graphics) this.write(ASK_CELL);
    this.onResize();
    this.draw();
  };

  start(mouse: boolean, pictures = false): void {
    const { input, output } = this.streams;
    if (input.isTTY) input.setRawMode(true);
    input.resume();
    input.on("data", this.read);
    output.on("resize", this.resized);
    this.open = true;
    this.shown = null;
    const { env, pace } = this.streams;
    const asks = pictures && !pace && !env.TMUX && !env.STY && env.TERM_PROGRAM !== "Apple_Terminal" && !NO_GRAPHICS.test(env.TERM ?? "");
    this.graphics = asks ? null : false;
    this.write(`${ENTER}${asks ? ASK_GRAPHICS + ASK_CELL : ""}`);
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
    if (this.stalled) clearTimeout(this.stalled);
    this.write(`${this.canvas.clear()}${this.title ? "\x1b]2;\x07" : ""}${LEAVE}`);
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
    if (waited < (this.answers ? ANSWER_WAIT_MS * 5 : ANSWER_WAIT_MS)) return this.flying.filter(({ piece }) => !piece).length >= FLYING;
    this.asks = this.answers;
    this.land();
    return false;
  }

  private pump(): void {
    if (this.stalled) clearTimeout(this.stalled);
    this.stalled = null;
    const { output } = this.streams;
    while (this.open && this.canvas.wants) {
      if (output.writableNeedDrain) return void output.once("drain", () => this.pump());
      if (this.far && this.asks && this.flying.filter(({ piece }) => piece).length >= PIECES) {
        this.stalled = setTimeout(() => {
          this.waits();
          this.pump();
        }, ANSWER_WAIT_MS);
        return;
      }
      let text = "";
      do {
        const piece = this.canvas.piece();
        if (!piece) break;
        text += piece;
      } while (this.canvas.busy && text.length < PIECE_CHARS);
      if (!text) return;
      const paced = this.far && this.asks;
      if (paced) {
        this.flying.push({ at: performance.now(), seen: [], piece: true });
        this.owed += 1;
      }
      this.write(text + (paced ? "\x1b[5n" : ""));
      if (!this.canvas.busy) return this.draw();
    }
  }

  private frame(): void {
    this.timer = null;
    if (!this.open || !this.dirty) return;
    if (this.streams.pace ? this.streams.pace.busy() : this.waits()) {
      this.timer = setTimeout(() => this.frame(), 100);
      return;
    }
    this.dirty = false;
    this.lastAt = performance.now();
    this.watching = [];
    const grid = this.paint();
    const seen = this.watching;
    if (!this.shown || this.shown.cols !== grid.cols || this.shown.rows !== grid.rows) this.canvas.wiped();
    const { cell } = this;
    const pictures = cell ? this.canvas.plan(grid, cell) : { before: "", after: "" };
    const changes = drawChanges(this.shown, grid, this.depth);
    const cursor = grid.cursor ? `\x1b[${grid.cursor.y + 1};${grid.cursor.x + 1}H\x1b[${grid.cursor.shape} q\x1b[?25h` : "\x1b[?25l";
    this.shown = grid;
    if (!changes && !pictures.before && !pictures.after && cursor === this.cursor) {
      this.pump();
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
    else if (!this.streams.pace) for (const run of seen) run();
    if (this.asks) this.owed += 1;
    const drawn = pictures.before + changes + pictures.after;
    this.write(`\x1b[?2026h${drawn ? "\x1b[?25l" : ""}${drawn}${cursor}\x1b[?2026l${this.asks ? "\x1b[5n" : ""}`);
    if (seen.length > 0) this.streams.pace?.whenLanded(() => seen.forEach((run) => run()));
    this.pump();
  }

  private write(text: string): void {
    this.streams.output.write(text);
  }
}
