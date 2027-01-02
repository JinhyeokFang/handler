import { crc32, deflateSync } from "node:zlib";

function chunk(name, body) {
  const named = Buffer.concat([Buffer.from(name, "latin1"), body]);
  const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(body.length);
  sum.writeUInt32BE(crc32(named));
  return Buffer.concat([size, named, sum]);
}

export function pngOf(width, height, color) {
  const lines = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) lines.set(color(x, y), y * (width * 4 + 1) + 1 + x * 4);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6], 8);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(lines)), chunk("IEND", Buffer.alloc(0))]);
}

export function quarters(width, height) {
  const colors = [[230, 80, 80, 255], [80, 200, 120, 255], [90, 140, 240, 255], [240, 200, 80, 255]];
  return pngOf(width, height, (x, y) => (x < 3 || y < 3 || x >= width - 3 || y >= height - 3 ? [255, 255, 255, 255] : colors[(x * 2 < width ? 0 : 1) + (y * 2 < height ? 0 : 2)]));
}
