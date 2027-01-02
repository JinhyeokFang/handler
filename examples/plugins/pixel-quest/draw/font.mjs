import { deflateSync } from "node:zlib";
import { FINALS, finalDots, INITIALS, initialDots, loneDots, PAIRS, shapeOf, VOWELS, vowelDots } from "./hangul.mjs";
import { LETTERS, WIDE } from "./letters.mjs";

const DOT = 64;
const EM = 14 * DOT;
const BASE_ROW = 11;
const NARROW = 7 * DOT;
const WIDTH = 14 * DOT;
const ASCENT = 12 * DOT;
const DESCENT = 4 * DOT;

const u16 = (value) => [(value >> 8) & 255, value & 255];
const u32 = (value) => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];

function boxes(dots) {
  const rows = new Map();
  for (const [x, y] of dots) rows.set(y, [...(rows.get(y) ?? []), x]);
  const runs = [];
  for (const [y, xs] of [...rows].sort((a, b) => a[0] - b[0])) {
    xs.sort((a, b) => a - b);
    let from = xs[0];
    for (let i = 0; i < xs.length; i += 1) {
      if (xs[i + 1] === xs[i] + 1) continue;
      const above = runs.find((run) => run.from === from && run.to === xs[i] && run.bottom === y - 1);
      if (above) above.bottom = y;
      else runs.push({ from, to: xs[i], top: y, bottom: y });
      from = xs[i + 1];
    }
  }
  return runs;
}

function simple(dots) {
  if (dots.length === 0) return [];
  const contours = boxes(dots).map(({ from, to, top, bottom }) => {
    const left = (from + 1) * DOT;
    const right = (to + 2) * DOT;
    const high = (BASE_ROW - top) * DOT;
    const low = (BASE_ROW - bottom - 1) * DOT;
    return [[left, low], [left, high], [right, high], [right, low]];
  });
  const points = contours.flat();
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const deltas = (values) => values.map((value, at) => value - (at === 0 ? 0 : values[at - 1]));
  return [
    ...u16(contours.length), ...u16(Math.min(...xs)), ...u16(Math.min(...ys)), ...u16(Math.max(...xs)), ...u16(Math.max(...ys)),
    ...contours.flatMap((_, at) => u16((at + 1) * 4 - 1)), ...u16(0),
    ...points.map(() => 1), ...deltas(xs).flatMap(u16), ...deltas(ys).flatMap(u16),
  ];
}

function boundsOf(bytes) {
  const signed = (at) => ((bytes[at] << 8) | bytes[at + 1]) << 16 >> 16;
  return [signed(2), signed(4), signed(6), signed(8)];
}

function composite(parts, glyphs) {
  const all = parts.map((id) => boundsOf(glyphs[id].bytes));
  const box = [Math.min(...all.map((b) => b[0])), Math.min(...all.map((b) => b[1])), Math.max(...all.map((b) => b[2])), Math.max(...all.map((b) => b[3]))];
  return [...u16(0xffff), ...box.flatMap(u16), ...parts.flatMap((id, at) => [...u16(0x0002 | (at < parts.length - 1 ? 0x0020 : 0)), ...u16(id), 0, 0])];
}

const glyphs = [{ bytes: simple([[0, 2], [1, 2], [2, 2], [3, 2], [4, 2], [0, 10], [1, 10], [2, 10], [3, 10], [4, 10], ...Array.from({ length: 7 }, (_, at) => [[0, at + 3], [4, at + 3]]).flat()]), width: NARROW }];
const chars = new Map();
const add = (bytes, width) => glyphs.push({ bytes, width }) - 1;
const dotsOf = ({ top, rows }) => rows.flatMap((row, y) => [...row].flatMap((each, x) => (each === "#" ? [[x, y + top]] : [])));

chars.set(32, add([], NARROW));
chars.set(160, chars.get(32));
chars.set(0x3000, add([], WIDTH));
for (const [letter, shape] of Object.entries(LETTERS)) chars.set(letter.codePointAt(0), add(simple(dotsOf(shape)), NARROW));
for (const [letter, shape] of Object.entries(WIDE)) chars.set(letter.codePointAt(0), add(simple(dotsOf(shape)), WIDTH));

const made = new Map();
const piece = (key, dots) => {
  if (!made.has(key)) made.set(key, add(simple(dots()), 0));
  return made.get(key);
};
const LONE = ["ㄱ", "ㄲ", "ㄳ", "ㄴ", "ㄵ", "ㄶ", "ㄷ", "ㄸ", "ㄹ", "ㄺ", "ㄻ", "ㄼ", "ㄽ", "ㄾ", "ㄿ", "ㅀ", "ㅁ", "ㅂ", "ㅃ", "ㅄ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅉ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ", ...VOWELS];
LONE.forEach((letter, at) => chars.set(0x3131 + at, add(simple(loneDots(letter)), WIDTH)));
for (let first = 0; first < INITIALS.length; first += 1)
  for (let middle = 0; middle < VOWELS.length; middle += 1)
    for (let last = 0; last < FINALS.length; last += 1) {
      const closed = last > 0;
      const shape = shapeOf(VOWELS[middle]);
      const parts = [piece(`i${first}${shape}${closed}`, () => initialDots(INITIALS[first], shape, closed)), piece(`v${middle}${closed}`, () => vowelDots(VOWELS[middle], closed))];
      if (closed) parts.push(piece(`f${last}`, () => finalDots(FINALS[last])));
      chars.set(0xac00 + (first * 21 + middle) * 28 + last, add(composite(parts, glyphs), WIDTH));
    }

function cmap() {
  const codes = [...chars].sort((a, b) => a[0] - b[0]);
  const runs = [];
  for (const [code, id] of codes) {
    const last = runs.at(-1);
    if (last && code === last.end + 1 && id === last.id + (code - last.start)) last.end = code;
    else runs.push({ start: code, end: code, id });
  }
  const long = [...u16(12), ...u16(0), ...u32(16 + runs.length * 12), ...u32(0), ...u32(runs.length), ...runs.flatMap(({ start, end, id }) => [...u32(start), ...u32(end), ...u32(id)])];
  const segments = [...runs, { start: 0xffff, end: 0xffff, id: 0 }];
  const power = 2 ** Math.floor(Math.log2(segments.length));
  const short = [...u16(4), ...u16(16 + segments.length * 8), ...u16(0), ...u16(segments.length * 2), ...u16(power * 2), ...u16(Math.log2(power)), ...u16((segments.length - power) * 2), ...segments.flatMap(({ end }) => u16(end)), ...u16(0), ...segments.flatMap(({ start }) => u16(start)), ...segments.flatMap(({ start, id }) => u16(start === 0xffff ? 1 : (id - start) & 0xffff)), ...segments.flatMap(() => u16(0))];
  return [...u16(0), ...u16(2), ...u16(0), ...u16(3), ...u32(20), ...u16(3), ...u16(10), ...u32(20 + short.length), ...short, ...long];
}

function names(family) {
  const rows = [[1, family], [2, "Regular"], [3, `${family} 1.0`], [4, family], [5, "Version 1.0"], [6, family.replace(/\s/g, "")]];
  const texts = rows.map(([, text]) => [...text].flatMap((each) => u16(each.charCodeAt(0))));
  let at = 0;
  const heads = rows.flatMap(([id], index) => {
    const head = [...u16(3), ...u16(1), ...u16(0x409), ...u16(id), ...u16(texts[index].length), ...u16(at)];
    at += texts[index].length;
    return head;
  });
  return [...u16(0), ...u16(rows.length), ...u16(6 + rows.length * 12), ...heads, ...texts.flat()];
}

const sum = (bytes) => {
  let total = 0;
  for (let at = 0; at < bytes.length; at += 4) total = (total + (((bytes[at] ?? 0) << 24) | ((bytes[at + 1] ?? 0) << 16) | ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0))) >>> 0;
  return total;
};
const padded = (bytes) => Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);

export function makeFont(family) {
  const glyf = [];
  const loca = [];
  let offset = 0;
  for (const { bytes } of glyphs) {
    loca.push(...u32(offset));
    const body = padded(Buffer.from(bytes));
    glyf.push(body);
    offset += body.length;
  }
  loca.push(...u32(offset));
  const most = Math.max(...glyphs.map(({ bytes }) => (bytes.length && bytes[0] !== 255 ? (bytes[0] << 8) | bytes[1] : 0)));
  const tables = {
    "OS/2": [...u16(4), ...u16(WIDTH), ...u16(400), ...u16(5), ...u16(0), ...[EM / 2, EM / 2, 0, EM / 8, EM / 2, EM / 2, 0, EM / 2, DOT, EM / 3].flatMap((value) => u16(Math.round(value))), ...u16(0), 2, 11, 6, 9, 0, 0, 0, 0, 0, 0, ...u32(1), ...u32(0x01000000), ...u32(0), ...u32(0), 72, 78, 68, 76, ...u16(0x40), ...u16(32), ...u16(0xffff), ...u16(ASCENT), ...u16(-DESCENT & 0xffff), ...u16(0), ...u16(ASCENT), ...u16(DESCENT), ...u32(0x00080001), ...u32(0), ...u16(6 * DOT), ...u16(9 * DOT), ...u16(0), ...u16(32), ...u16(3)],
    cmap: cmap(),
    glyf: Buffer.concat(glyf),
    head: [...u32(0x00010000), ...u32(0x00010000), ...u32(0), ...u32(0x5f0f3cf5), ...u16(0x000b), ...u16(EM), ...u32(0), ...u32(3786912000), ...u32(0), ...u32(3786912000), ...u16(0), ...u16(-DESCENT & 0xffff), ...u16(WIDTH), ...u16(ASCENT), ...u16(0), ...u16(8), ...u16(2), ...u16(1), ...u16(0)],
    hhea: [...u32(0x00010000), ...u16(ASCENT), ...u16(-DESCENT & 0xffff), ...u16(0), ...u16(WIDTH), ...u16(0), ...u16(0), ...u16(WIDTH), ...u16(1), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...u16(0), ...u16(glyphs.length)],
    hmtx: glyphs.flatMap(({ bytes, width }) => [...u16(width), ...u16(bytes.length ? boundsOf(bytes)[0] : 0)]),
    loca,
    maxp: [...u32(0x00010000), ...u16(glyphs.length), ...u16(most * 4), ...u16(most), ...u16(200), ...u16(50), ...u16(1), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u16(3), ...u16(1)],
    name: names(family),
    post: [...u32(0x00030000), ...u32(0), ...u16(-DOT & 0xffff), ...u16(DOT), ...u32(1), ...u32(0), ...u32(0), ...u32(0), ...u32(0)],
  };
  const rows = Object.entries(tables).map(([tag, bytes]) => ({ tag, raw: Buffer.from(bytes) }));
  const head = rows.find(({ tag }) => tag === "head");
  const power = 2 ** Math.floor(Math.log2(rows.length));
  let at = 12 + rows.length * 16;
  const listed = [...u32(0x00010000), ...u16(rows.length), ...u16(power * 16), ...u16(Math.log2(power)), ...u16((rows.length - power) * 16)];
  for (const row of rows) {
    row.check = sum(row.raw);
    listed.push(...Buffer.from(row.tag), ...u32(row.check), ...u32(at), ...u32(row.raw.length));
    at += padded(row.raw).length;
  }
  const whole = (sum(listed) + rows.reduce((total, row) => (total + row.check) >>> 0, 0)) >>> 0;
  head.raw.writeUInt32BE((0xb1b0afba - whole) >>> 0, 8);
  let place = 44 + rows.length * 20;
  const entries = [];
  const bodies = [];
  for (const row of rows) {
    const packed = deflateSync(row.raw, { level: 9 });
    const body = packed.length < row.raw.length ? packed : row.raw;
    entries.push(...Buffer.from(row.tag), ...u32(place), ...u32(body.length), ...u32(row.raw.length), ...u32(row.check));
    bodies.push(padded(body));
    place += padded(body).length;
  }
  return Buffer.concat([Buffer.from([...Buffer.from("wOFF"), ...u32(0x00010000), ...u32(place), ...u16(rows.length), ...u16(0), ...u32(at), ...u16(1), ...u16(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0)]), Buffer.from(entries), ...bodies]);
}
