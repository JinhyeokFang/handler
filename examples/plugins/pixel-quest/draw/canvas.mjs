import { deflateSync } from "node:zlib";

const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (bytes) => (bytes.reduce((c, byte) => TABLE[(c ^ byte) & 255] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
const chunk = (type, body) => {
  const named = Buffer.concat([Buffer.from(type), body]);
  const out = Buffer.alloc(body.length + 12);
  out.writeUInt32BE(body.length, 0);
  named.copy(out, 4);
  out.writeUInt32BE(crc(named), body.length + 8);
  return out;
};

export class Canvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 4);
  }
  dot(x, y, color) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return this;
    const at = (y * this.width + x) * 4;
    if (!color) this.data.fill(0, at, at + 4);
    else {
      const hex = color.length === 7 ? `${color}ff` : color;
      for (let i = 0; i < 4; i += 1) this.data[at + i] = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
    }
    return this;
  }
  box(x, y, w, h, color) {
    for (let j = y; j < y + h; j += 1) for (let i = x; i < x + w; i += 1) this.dot(i, j, color);
    return this;
  }
  edge(x, y, w, h, color) {
    return this.box(x, y, w, 1, color).box(x, y + h - 1, w, 1, color).box(x, y, 1, h, color).box(x + w - 1, y, 1, h, color);
  }
  disc(cx, cy, rx, ry, color) {
    for (let y = Math.floor(cy - ry); y <= cy + ry; y += 1) for (let x = Math.floor(cx - rx); x <= cx + rx; x += 1) if (((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1) this.dot(((x % this.width) + this.width) % this.width, y, color);
    return this;
  }
  paint(x, y, rows, colors) {
    rows.forEach((row, j) => [...row].forEach((each, i) => each !== "." && each !== " " && this.dot(x + i, y + j, colors[each])));
    return this;
  }
  cut(depth) {
    const { width: w, height: h } = this;
    for (let j = 0; j < depth; j += 1)
      for (let i = 0; i < depth - j; i += 1) for (const [x, y] of [[i, j], [w - 1 - i, j], [i, h - 1 - j], [w - 1 - i, h - 1 - j]]) this.dot(x, y, null);
    return this;
  }
  png() {
    const rows = Buffer.alloc((this.width * 4 + 1) * this.height);
    for (let y = 0; y < this.height; y += 1) Buffer.from(this.data.buffer, y * this.width * 4, this.width * 4).copy(rows, y * (this.width * 4 + 1) + 1);
    const head = Buffer.alloc(13);
    head.writeUInt32BE(this.width, 0);
    head.writeUInt32BE(this.height, 4);
    head.set([8, 6, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
  }
}
