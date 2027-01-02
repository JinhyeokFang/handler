import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ClientConnection } from "@handler/shared";
import { App } from "../app.js";
import { bytesOf, press } from "../input.js";
import { AUTOMATIC_INPUT, DATA, FACTS, FOCUS, RESIZE, sizePayload, type Frame } from "./frames.js";
import type { Stream } from "./stream.js";

export interface Size {
  cols: number;
  rows: number;
}

export interface Viewer {
  readonly paneId: string;
  readonly stream: Stream;
  readonly wishes: Wishes;
  readonly size: Size;
  take(frame: Frame): void;
  leave(): void;
}

export interface Wishes extends Size {
  observe: boolean;
  passive: boolean;
  resizes: boolean;
}

function sizeIn(payload: Buffer): Size | null {
  if (payload.length < 4) return null;
  const size = { cols: payload.readUInt16LE(0), rows: payload.readUInt16LE(2) };
  return size.cols > 0 && size.rows > 0 ? size : null;
}

export class TerminalViewer implements Viewer {
  private stale = true;
  leads = false;
  size: Size;

  constructor(
    readonly paneId: string,
    readonly stream: Stream,
    private readonly conn: ClientConnection,
    readonly wishes: Wishes,
    private painted = false,
  ) {
    this.size = { cols: wishes.cols, rows: wishes.rows };
  }

  begin(history: number): void {
    if (!this.wishes.passive) this.lead();
    this.conn.notify("pane.watch", { pane_id: this.paneId, history });
  }

  lead(): void {
    if (this.wishes.observe) return;
    this.leads = true;
    this.conn.notify("pane.set_size", { pane_id: this.paneId, ...this.size });
  }

  private letGo(): void {
    if (!this.leads) return;
    this.leads = false;
    this.conn.notify("pane.set_size", { pane_id: this.paneId, cols: 0, rows: 0 });
  }

  screen(data: string, cols: number, rows: number): void {
    this.stream.drop();
    if (this.wishes.observe && this.wishes.resizes) this.stream.push(sizePayload(cols, rows), RESIZE);
    this.stream.push(Buffer.from(`${this.painted ? "\x18\x1bc" : ""}${data}`));
    this.painted = true;
    this.stale = false;
  }

  output(data: string): void {
    if (this.stale) return;
    this.stream.push(Buffer.from(data));
    if (!this.stream.behind) return;
    this.stale = true;
    this.stream.drop();
    this.conn.notify("pane.redraw", { pane_id: this.paneId });
  }

  take({ kind, payload }: Frame): void {
    if (this.wishes.observe) return;
    switch (kind) {
      case DATA:
        if (!this.leads) this.lead();
        this.conn.notify("pane.write", { pane_id: this.paneId, data: payload.toString("latin1"), encoding: "binary" });
        return;
      case RESIZE: {
        const size = sizeIn(payload);
        if (!size) return;
        this.size = size;
        return this.lead();
      }
      case FOCUS:
        if (payload[0] === 1) this.lead();
        return;
      case FACTS: {
        const { size } = JSON.parse(payload.toString("utf8")) as { size?: Size | null };
        if (!size || !(size.cols > 0) || !(size.rows > 0)) return;
        this.size = { cols: size.cols, rows: size.rows };
        if (this.leads) this.lead();
      }
    }
  }

  leave(): void {
    this.letGo();
  }
}

export class ScreenViewer implements Viewer {
  private readonly input = new PassThrough();
  private readonly output: EventEmitter & { columns: number; rows: number; write(text: string): boolean };
  private readonly app: App;

  constructor(
    readonly paneId: string,
    readonly stream: Stream,
    readonly wishes: Wishes,
  ) {
    this.output = Object.assign(new EventEmitter(), {
      columns: wishes.cols,
      rows: wishes.rows,
      write: (text: string) => {
        stream.push(Buffer.from(text));
        return true;
      },
    });
    this.app = new App({
      input: this.input as unknown as NodeJS.ReadStream,
      output: this.output as unknown as NodeJS.WriteStream,
      env: { TERM: "xterm-256color", COLORTERM: "truecolor", SSH_CONNECTION: "phone" },
      pace: { busy: () => stream.busy, whenLanded: (run) => stream.whenLanded(run) },
      only: paneId,
    });
  }

  get size(): Size {
    return { cols: this.output.columns, rows: this.output.rows };
  }

  run(): Promise<unknown> {
    return this.app.run();
  }

  press(keys: ReturnType<typeof press>[]): void {
    for (const key of keys) this.input.write(bytesOf(key, false));
  }

  take({ kind, payload }: Frame): void {
    if (kind === RESIZE || kind === FACTS) {
      const size = kind === RESIZE ? sizeIn(payload) : ((JSON.parse(payload.toString("utf8")) as { size?: Size | null }).size ?? null);
      if (!size || !(size.cols > 0) || !(size.rows > 0)) return;
      if (size.cols === this.output.columns && size.rows === this.output.rows) return;
      this.output.columns = size.cols;
      this.output.rows = size.rows;
      this.output.emit("resize");
      return;
    }
    if (this.wishes.observe) return;
    if (kind === DATA || kind === AUTOMATIC_INPUT) this.input.write(payload);
    else if (kind === FOCUS) this.input.write(payload[0] === 1 ? "\x1b[I" : "\x1b[O");
  }

  leave(): void {
    this.app.quit(0);
  }
}
