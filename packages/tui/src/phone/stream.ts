import { CLOSE, DATA, frame } from "./frames.js";

export const FIRST_CREDIT = 256 * 1024;
export const BEHIND_BYTES = 4 * 1024 * 1024;
const PIECE = 64 * 1024;
const LAND_WAIT_MS = 2_000;

interface Queued {
  kind: number;
  payload: Buffer;
}

export class Stream {
  private queue: Queued[] = [];
  private waiting = 0;
  private credit = FIRST_CREDIT;
  private sent = 0;
  private taken = 0;
  private started = false;
  private landing: { at: number; run: () => void; timer: NodeJS.Timeout }[] = [];
  closed = false;

  constructor(
    readonly channel: number,
    private readonly write: (frame: Buffer) => void,
  ) {}

  get behind(): boolean {
    return this.waiting > BEHIND_BYTES;
  }

  get busy(): boolean {
    return this.waiting > 0;
  }

  push(payload: Buffer, kind = DATA): void {
    if (this.closed) return;
    this.queue.push({ kind, payload });
    if (kind === DATA) this.waiting += payload.length;
    this.pump();
  }

  grant(payload: Buffer): void {
    if (payload.length < 4) return;
    const bytes = payload.readUInt32LE(0);
    this.credit += bytes;
    this.taken += bytes;
    const landed = this.landing.filter(({ at }) => at <= this.taken);
    this.landing = this.landing.filter(({ at }) => at > this.taken);
    for (const { run, timer } of landed) {
      clearTimeout(timer);
      run();
    }
    this.pump();
  }

  whenLanded(run: () => void): void {
    const entry = { at: this.sent + this.waiting, run, timer: setTimeout(() => this.late(entry), LAND_WAIT_MS) };
    entry.timer.unref();
    this.landing.push(entry);
  }

  private late(entry: Stream["landing"][number]): void {
    if (!this.landing.includes(entry)) return;
    if (this.busy) {
      entry.timer = setTimeout(() => this.late(entry), LAND_WAIT_MS);
      entry.timer.unref();
      return;
    }
    this.landing = this.landing.filter((each) => each !== entry);
    entry.run();
  }

  drop(): void {
    const kept = this.started ? this.queue.slice(0, 1) : [];
    this.queue = kept;
    this.waiting = kept.reduce((sum, { payload }) => sum + payload.length, 0);
  }

  close(reason: object | null): void {
    if (this.closed) return;
    this.closed = true;
    this.queue = [];
    this.waiting = 0;
    for (const { timer } of this.landing) clearTimeout(timer);
    this.landing = [];
    this.write(frame(this.channel, CLOSE, reason ? Buffer.from(JSON.stringify(reason)) : undefined));
  }

  private pump(): void {
    for (let next = this.queue[0]; next; next = this.queue[0]) {
      if (next.kind === DATA) {
        if (next.payload.length > 0 && this.credit <= 0) return;
        const piece = next.payload.subarray(0, Math.min(PIECE, this.credit));
        this.credit -= piece.length;
        this.waiting -= piece.length;
        this.sent += piece.length;
        next.payload = next.payload.subarray(piece.length);
        this.started = next.payload.length > 0;
        this.write(frame(this.channel, DATA, piece));
        if (this.started) continue;
      } else this.write(frame(this.channel, next.kind, next.payload));
      this.queue.shift();
    }
  }
}

