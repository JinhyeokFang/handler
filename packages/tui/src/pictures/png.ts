import { promisify } from "node:util";
import { deflate, inflate } from "node:zlib";
import type { Size } from "./picture.js";

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const MOST_BYTES = 256 * 1024 * 1024;
const unpack = promisify<Buffer, { maxOutputLength: number }, Buffer>(inflate);
const pack = promisify<Uint8Array, Buffer>(deflate);

interface Pixels extends Size {
  channels: number;
  data: Buffer;
  colors: Buffer | null;
  clear: Buffer | null;
  kind: number;
}

async function decoded(png: Buffer): Promise<Pixels | null> {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const [depth, kind, , , interlaced] = png.subarray(24, 29);
  const channels = CHANNELS[kind!];
  if (depth !== 8 || !channels || interlaced) return null;
  const packed: Buffer[] = [];
  let colors: Buffer | null = null;
  let clear: Buffer | null = null;
  for (let at = 8; at + 12 <= png.length; ) {
    const size = png.readUInt32BE(at);
    const name = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + size);
    if (name === "IDAT") packed.push(body);
    else if (name === "PLTE") colors = body;
    else if (name === "tRNS") clear = body;
    at += size + 12;
  }
  const line = width * channels;
  const data = await unpack(Buffer.concat(packed), { maxOutputLength: MOST_BYTES });
  if (data.length < (line + 1) * height || (kind === 3 && !colors)) return null;
  const out = Buffer.alloc(line * height);
  for (let y = 0; y < height; y += 1) {
    const from = y * (line + 1);
    const filter = data[from]!;
    const to = y * line;
    for (let x = 0; x < line; x += 1) {
      const left = x >= channels ? out[to + x - channels]! : 0;
      const up = y > 0 ? out[to + x - line]! : 0;
      const corner = x >= channels && y > 0 ? out[to + x - line - channels]! : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[to + x] = data[from + 1 + x]! + guess;
    }
  }
  return { width, height, channels, data: out, colors, clear, kind: kind! };
}

export async function smaller(base64: string, most: Size): Promise<(Size & { data: string }) | null> {
  const from = await decoded(Buffer.from(base64, "base64")).catch(() => null);
  if (!from) return null;
  const scale = Math.min(1, most.width / from.width, most.height / from.height);
  const width = Math.max(1, Math.round(from.width * scale));
  const height = Math.max(1, Math.round(from.height * scale));
  const out = new Uint8Array(width * height * 4);
  const { data, channels, colors, clear, kind } = from;
  for (let y = 0; y < height; y += 1) {
    const [top, bottom] = [Math.floor((y * from.height) / height), Math.max(Math.floor((y * from.height) / height) + 1, Math.floor(((y + 1) * from.height) / height))];
    for (let x = 0; x < width; x += 1) {
      const [left, right] = [Math.floor((x * from.width) / width), Math.max(Math.floor((x * from.width) / width) + 1, Math.floor(((x + 1) * from.width) / width))];
      const sum = [0, 0, 0, 0];
      for (let row = top; row < bottom; row += 1) {
        for (let col = left; col < right; col += 1) {
          const at = (row * from.width + col) * channels;
          const index = data[at]!;
          const alpha = kind === 3 ? (clear?.[index] ?? 255) : channels === 4 ? data[at + 3]! : channels === 2 ? data[at + 1]! : 255;
          for (let each = 0; each < 3; each += 1) sum[each]! += (kind === 3 ? colors![index * 3 + each]! : data[at + (channels >= 3 ? each : 0)]!) * alpha;
          sum[3]! += alpha;
        }
      }
      const to = (y * width + x) * 4;
      for (let each = 0; each < 3; each += 1) out[to + each] = sum[3] ? Math.round(sum[each]! / sum[3]!) : 0;
      out[to + 3] = Math.round(sum[3]! / ((bottom - top) * (right - left)));
    }
  }
  return { width, height, data: (await pack(out)).toString("base64") };
}
