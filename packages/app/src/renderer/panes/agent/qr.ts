import { tr } from "@handler/shared/i18n";
const TOTAL = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const CHECK_PER_BLOCK = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const ALIGNMENT = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];
const QUIET = 4;

function multiply(a: number, b: number): number {
  let out = 0;
  for (let i = 7; i >= 0; i -= 1) {
    out = (out << 1) ^ ((out >>> 7) * 0x11d);
    out ^= ((b >>> i) & 1) * a;
  }
  return out;
}

function generator(degree: number): number[] {
  const out = new Array<number>(degree).fill(0);
  out[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) out[j] = multiply(out[j]!, root) ^ (out[j + 1] ?? 0);
    root = multiply(root, 2);
  }
  return out;
}

function checkBytes(data: number[], divisor: number[]): number[] {
  const out = divisor.map(() => 0);
  for (const byte of data) {
    const factor = byte ^ out.shift()!;
    out.push(0);
    divisor.forEach((value, i) => (out[i]! ^= multiply(value, factor)));
  }
  return out;
}

function codewords(bytes: Uint8Array, version: number): number[] {
  const check = CHECK_PER_BLOCK[version - 1]!;
  const blockCount = BLOCKS[version - 1]!;
  const total = TOTAL[version - 1]!;
  const capacity = total - check * blockCount;
  const bits: number[] = [];
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  put(4, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) put(byte, 8);
  put(0, Math.min(4, capacity * 8 - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((sum, bit) => sum * 2 + bit, 0));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);
  const divisor = generator(check);
  const short = Math.floor(capacity / blockCount);
  const longFrom = blockCount - (capacity % blockCount);
  let at = 0;
  const blocks = Array.from({ length: blockCount }, (_, i) => {
    const block = data.slice(at, (at += short + (i >= longFrom ? 1 : 0)));
    return { block, check: checkBytes(block, divisor) };
  });
  const out: number[] = [];
  for (let i = 0; i <= short; i += 1) for (const { block } of blocks) if (i < block.length) out.push(block[i]!);
  for (let i = 0; i < check; i += 1) for (const block of blocks) out.push(block.check[i]!);
  return out;
}

function penalty(cells: boolean[][]): number {
  const size = cells.length;
  let score = 0;
  for (const read of [(a: number, b: number) => cells[a]![b]!, (a: number, b: number) => cells[b]![a]!]) {
    for (let a = 0; a < size; a += 1) {
      for (let b = 1, run = 1; b <= size; b += 1) {
        if (b < size && read(a, b) === read(a, b - 1)) run += 1;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
    }
  }
  for (let y = 1; y < size; y += 1) for (let x = 1; x < size; x += 1) if (cells[y]![x] === cells[y - 1]![x] && cells[y]![x] === cells[y]![x - 1] && cells[y]![x] === cells[y - 1]![x - 1]) score += 3;
  return score;
}

export function qrCells(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  const version = TOTAL.findIndex((total, i) => bytes.length + (i < 9 ? 2 : 3) <= total - CHECK_PER_BLOCK[i]! * BLOCKS[i]!) + 1;
  if (version === 0) return null;
  const size = version * 4 + 17;
  const cells = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    cells[y]![x] = dark;
    fixed[y]![x] = true;
  };
  for (let i = 0; i < size; i += 1) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) {
      const ring = Math.max(Math.abs(dx), Math.abs(dy));
      set(cx + dx, cy + dy, ring !== 2 && ring !== 4);
    }
  }
  const centers = ALIGNMENT[version - 1]!;
  const last = centers.length - 1;
  centers.forEach((cx, i) => centers.forEach((cy, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const format = (mask: number) => {
    let rest = mask;
    for (let i = 0; i < 10; i += 1) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const bits = ((mask << 10) | rest) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (version >= 7) {
    let rest = version;
    for (let i = 0; i < 12; i += 1) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const bits = (version << 12) | rest;
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >>> i) & 1) === 1;
      const far = size - 11 + (i % 3);
      const near = Math.floor(i / 3);
      set(far, near, dark);
      set(near, far, dark);
    }
  }
  const data = codewords(bytes, version);
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step += 1) {
      const y = upward ? size - 1 - step : step;
      for (const x of [right, right - 1]) {
        if (fixed[y]![x]) continue;
        cells[y]![x] = index < data.length * 8 && ((data[index >>> 3]! >>> (7 - (index & 7))) & 1) === 1;
        index += 1;
      }
    }
  }
  const flip = (mask: number) => {
    for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (!fixed[y]![x] && MASKS[mask]!(x, y)) cells[y]![x] = !cells[y]![x];
  };
  let best = 0;
  let lowest = Infinity;
  for (let mask = 0; mask < MASKS.length; mask += 1) {
    flip(mask);
    format(mask);
    const score = penalty(cells);
    if (score < lowest) {
      lowest = score;
      best = mask;
    }
    flip(mask);
  }
  flip(best);
  format(best);
  return cells;
}

export function qrImage(text: string): SVGSVGElement | null {
  const cells = qrCells(text);
  if (!cells) return null;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const side = cells.length + QUIET * 2;
  svg.setAttribute("viewBox", `0 0 ${side} ${side}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", tr("chat.qr_code_for_the_remote_control"));
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.classList.add("ag-qr");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", cells.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x + QUIET} ${y + QUIET}h1v1h-1z`] : []))).join(""));
  svg.appendChild(path);
  return svg;
}
