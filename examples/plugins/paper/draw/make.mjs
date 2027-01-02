import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const SIZE = 192;
const images = join(dirname(dirname(fileURLToPath(import.meta.url))), "images");
const table = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (bytes) => (bytes.reduce((c, byte) => table[(c ^ byte) & 255] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
const chunk = (type, body) => {
  const named = Buffer.concat([Buffer.from(type), body]);
  const out = Buffer.alloc(body.length + 12);
  out.writeUInt32BE(body.length, 0);
  named.copy(out, 4);
  out.writeUInt32BE(crc(named), body.length + 8);
  return out;
};

let seed = 20_300_101;
const next = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
const grain = Array.from({ length: SIZE }, () => Array.from({ length: SIZE }, () => (next() - 0.5) * 5));
for (let fiber = 0; fiber < 150; fiber += 1) {
  let x = next() * SIZE;
  let y = next() * SIZE;
  let turn = next() * Math.PI * 2;
  const shade = next() < 0.5 ? -7 : 5;
  for (let step = 0; step < 8 + next() * 16; step += 1) {
    grain[((Math.round(y) % SIZE) + SIZE) % SIZE][((Math.round(x) % SIZE) + SIZE) % SIZE] += shade;
    x += Math.cos(turn);
    y += Math.sin(turn);
    turn += (next() - 0.5) * 0.5;
  }
}
const rows = Buffer.alloc((SIZE * 3 + 1) * SIZE);
grain.forEach((row, y) => row.forEach((value, x) => [247, 243, 233].forEach((base, at) => (rows[y * (SIZE * 3 + 1) + 1 + x * 3 + at] = Math.max(0, Math.min(255, Math.round(base + value)))))));
const head = Buffer.alloc(13);
head.writeUInt32BE(SIZE, 0);
head.writeUInt32BE(SIZE, 4);
head.set([8, 2, 0, 0, 0], 8);
mkdirSync(images, { recursive: true });
writeFileSync(join(images, "paper.png"), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows, { level: 9 })), chunk("IEND", Buffer.alloc(0))]));
