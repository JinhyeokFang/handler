export const HOLDER_VERSION = 1;
export const MAX_FRAME = 16 << 20;

export const HELLO = 1;
export const SPAWN = 2;
export const INPUT = 3;
export const RESIZE = 4;
export const SIGNAL = 5;
export const RELEASE = 6;
export const GOODBYE = 7;
export const CLOSE_INPUT = 8;
export const MARK = 9;

export const WELCOME = 101;
export const TAIL = 102;
export const OUTPUT = 103;
export const SPAWNED = 104;
export const SPAWN_FAILED = 105;
export const EXITED = 106;
export const BYE = 107;
export const ERROR_OUTPUT = 108;
export const TAIL_END = 109;
export const CHUNK_BYTES = 8 << 20;
const HEAD_BYTES = 9;

export type HeldKind = "pty" | "pipe";

export interface HelloMessage {
  version: number;
  owner_pid: number;
  since: Record<string, number>;
}

export interface SpawnMessage {
  key: string;
  kind: HeldKind;
  file: string;
  args: string[];
  verbatim?: boolean;
  env: Record<string, string>;
  cwd: string;
  cols: number;
  rows: number;
}

export interface HeldTerminalInfo {
  id: number;
  key: string;
  kind: HeldKind;
  pid: number;
  tty: string | null;
  cols: number;
  rows: number;
  exited: boolean;
  exit_code: number | null;
  signal: number | null;
  start: number;
  offset: number;
}

export interface WelcomeMessage {
  version: number;
  holder_pid: number;
  terminals: HeldTerminalInfo[];
}

export function encodeFrame(kind: number, id: number, payload: Buffer | string | object = Buffer.alloc(0)): Buffer {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload), "utf8");
  const head = Buffer.alloc(HEAD_BYTES);
  head.writeUInt8(kind, 0);
  head.writeUInt32LE(id, 1);
  head.writeUInt32LE(body.length, 5);
  return Buffer.concat([head, body]);
}

export class FrameReader {
  private chunks: Buffer[] = [];
  private length = 0;
  private needed = HEAD_BYTES;

  constructor(private readonly onFrame: (kind: number, id: number, payload: Buffer) => void) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.length += chunk.length;
    if (this.length < this.needed) return;
    let rest = this.chunks.length === 1 ? chunk : Buffer.concat(this.chunks);
    this.needed = HEAD_BYTES;
    while (rest.length >= HEAD_BYTES) {
      const length = rest.readUInt32LE(5);
      if (length > MAX_FRAME) throw new Error(`holder frame too large: ${length}`);
      this.needed = HEAD_BYTES + length;
      if (rest.length < this.needed) break;
      const kind = rest.readUInt8(0);
      const id = rest.readUInt32LE(1);
      const payload = rest.subarray(HEAD_BYTES, this.needed);
      rest = rest.subarray(this.needed);
      this.needed = HEAD_BYTES;
      this.onFrame(kind, id, payload);
    }
    this.chunks = rest.length > 0 ? [rest] : [];
    this.length = rest.length;
  }
}

export function parseJson<T>(payload: Buffer): T {
  return JSON.parse(payload.toString("utf8")) as T;
}
