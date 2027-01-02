export const DATA = 0;
export const CREDIT = 1;
export const CLOSE = 2;
export const RESIZE = 3;
export const FOCUS = 4;
export const FACTS = 5;
export const AUTOMATIC_INPUT = 6;

export const MAX_PAYLOAD = 16 * 1024 * 1024;
const HEADER = 9;

export interface Frame {
  channel: number;
  kind: number;
  payload: Buffer;
}

export function frame(channel: number, kind: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(HEADER);
  head.writeUInt32LE(channel, 0);
  head.writeUInt8(kind, 4);
  head.writeUInt32LE(payload.length, 5);
  return Buffer.concat([head, payload]);
}

export function sizePayload(cols: number, rows: number): Buffer {
  const payload = Buffer.alloc(4);
  payload.writeUInt16LE(cols, 0);
  payload.writeUInt16LE(rows, 2);
  return payload;
}

export class FrameReader {
  private parts: Buffer[] = [];
  private length = 0;

  push(chunk: Buffer): Frame[] {
    this.parts.push(chunk);
    this.length += chunk.length;
    const frames: Frame[] = [];
    while (this.length >= HEADER) {
      if (this.parts[0]!.length < HEADER) this.join();
      const size = this.parts[0]!.readUInt32LE(5);
      if (size > MAX_PAYLOAD) throw new Error(`a frame of ${size} bytes is over the limit`);
      if (this.length < HEADER + size) break;
      if (this.parts[0]!.length < HEADER + size) this.join();
      const whole = this.parts[0]!;
      frames.push({ channel: whole.readUInt32LE(0), kind: whole[4]!, payload: whole.subarray(HEADER, HEADER + size) });
      const rest = whole.subarray(HEADER + size);
      if (rest.length > 0) this.parts[0] = rest;
      else this.parts.shift();
      this.length -= HEADER + size;
    }
    return frames;
  }

  private join(): void {
    this.parts = [Buffer.concat(this.parts)];
  }
}
