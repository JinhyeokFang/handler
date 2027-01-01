const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const PLAIN = /^[\x20-\x7e]*$/;
const PICTURE = /\p{Emoji_Presentation}|\p{Regional_Indicator}{2}/u;

const WIDE: [number, number][] = [
  [0x1100, 0x115f],
  [0x231a, 0x231b],
  [0x2329, 0x232a],
  [0x23e9, 0x23ec],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f200, 0x1f2ff],
  [0x20000, 0x3fffd],
];

export interface Cluster {
  text: string;
  width: number;
}

function wideCode(code: number): boolean {
  return WIDE.some(([from, to]) => code >= from && code <= to);
}

export function clusterWidth(text: string): number {
  const code = text.codePointAt(0) ?? 0;
  if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return 0;
  if (code < 0x300) return text.includes("\ufe0f") && text.length > 1 ? 2 : 1;
  if (/^\p{Mark}|^[\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/u.test(text)) return 0;
  if (wideCode(code) || PICTURE.test(text) || (text.includes("\ufe0f") && /\p{Emoji}/u.test(text))) return 2;
  return 1;
}

export function* clusters(text: string): Generator<Cluster> {
  if (PLAIN.test(text)) {
    for (const char of text) yield { text: char, width: 1 };
    return;
  }
  for (const { segment } of segmenter.segment(text)) {
    const width = clusterWidth(segment);
    if (width > 0) yield { text: segment, width };
  }
}

export function textWidth(text: string): number {
  if (PLAIN.test(text)) return text.length;
  let width = 0;
  for (const cluster of clusters(text)) width += cluster.width;
  return width;
}

export function cut(text: string, width: number): string {
  if (textWidth(text) <= width) return text;
  if (width <= 0) return "";
  let out = "";
  let used = 0;
  for (const cluster of clusters(text)) {
    if (used + cluster.width > width - 1) break;
    out += cluster.text;
    used += cluster.width;
  }
  return `${out}…`;
}

export function drawable(text: string): string {
  if (!/\u200d|[\u{1f3fb}-\u{1f3ff}]/u.test(text)) return text;
  const [first] = text;
  return PICTURE.test(first!) ? first! : `${first}\ufe0f`;
}

export function risky(text: string): boolean {
  if (text.length > 1) return true;
  const code = text.charCodeAt(0);
  if (code < 0x7f || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3041 && code <= 0x30ff)) return false;
  return !(code >= 0x2500 && code <= 0x257f);
}
