import { Lexer } from "marked";

const CHUNK_CHARS = 24000;
const LOOK_AHEAD = 400;
const SAME_RUN = 4;
const MARKS = /[\s*_`~|\\#>:-]/;
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

export interface Part {
  kind: string;
  depth: number;
  body: string;
  gap: string;
  carry: string;
}

interface Chunk {
  text: string;
  carry: string;
}

export const plainText = (text: string) => text.replace(/\r\n?/g, "\n");

export function readText(body: string, kind: string): string {
  if (kind === "code") return body.replace(/^ {0,3}(`{3,}|~{3,}).*$/gm, "");
  const text = body
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[^\S\n]*(?:(?:#{1,6}|>|[-*+]|\d+[.)])[^\S\n]+)+/gm, "")
    .replace(/<\/?(?:br|details|summary|sub|sup|b|i|em|strong|p|div|span|a|img)\b[^>]*>|\*\*|~~|`/g, "");
  const cells = kind === "table" ? text.replace(/^[|\s:-]+$/gm, "").replace(/(?<!\\)\|/g, "\n") : text;
  return cells.replace(/\\([\\`*_{}[\]()#+.!|<>~-])/g, "$1");
}

export function eolOf(text: string): string {
  const windows = text.split("\r\n").length - 1;
  return windows > 0 && windows * 2 > text.split("\n").length - 1 ? "\r\n" : "\n";
}

function sourceIndex(source: string, count: number): number {
  if (!source.includes("\r")) return count;
  let at = 0;
  for (let left = count; left > 0; left -= 1) at += source[at] === "\r" && source[at + 1] === "\n" ? 2 : 1;
  return at;
}

export function withEndings(source: string, value: string, eol: string): string {
  const plain = plainText(source);
  if (plain === value) return source;
  const most = Math.min(plain.length, value.length);
  let head = 0;
  while (head < most && plain[head] === value[head]) head += 1;
  let tail = 0;
  while (tail < most - head && plain[plain.length - 1 - tail] === value[value.length - 1 - tail]) tail += 1;
  return source.slice(0, sourceIndex(source, head)) + value.slice(head, value.length - tail).replaceAll("\n", eol) + source.slice(sourceIndex(source, plain.length - tail));
}

function chunksOf(text: string): Chunk[] {
  const out: Chunk[] = [];
  let start = 0;
  let at = 0;
  let carry = "";
  let fence: string | null = null;
  let table = "";
  let previous = "";
  const cut = (next = "") => {
    if (at > start) out.push({ text: text.slice(start, at), carry });
    start = at;
    carry = next;
  };
  while (at < text.length) {
    const end = text.indexOf("\n", at);
    const line = text.slice(at, end < 0 ? text.length : end);
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (!fence) {
      if (/^#{1,3}\s/.test(line)) cut();
      else if (at - start > CHUNK_CHARS) {
        if (table && line.startsWith("|")) cut(table);
        else if (/^[-*] /.test(line) || (!line.trim() && !/^\s/.test(previous))) cut();
      }
      if (/^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(line) && previous.includes("|")) table = `${previous}\n${line}\n`;
      else if (!line.includes("|")) table = "";
      if (mark) fence = mark;
    } else if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
    previous = line;
    at = end < 0 ? text.length : end + 1;
  }
  cut();
  return out;
}

function openTags(html: string): number {
  let depth = 0;
  for (const [, closing, name, own] of html.replace(/<!--[\s\S]*?(-->|$)/g, "").matchAll(/<(\/?)([a-z][\w-]*)(?:"[^"]*"|'[^']*'|[^>"'])*?(\/?)>/gi)) {
    if (own || VOID_TAGS.has(name!.toLowerCase())) continue;
    depth += closing ? -1 : 1;
  }
  return depth;
}

function closingToken(tokens: { type: string; raw: string }[], from: number): number {
  let depth = openTags(tokens[from]!.raw);
  for (let index = from + 1; depth > 0 && index < tokens.length; index += 1) {
    if (tokens[index]!.type === "html") depth += openTags(tokens[index]!.raw);
    if (depth <= 0) return index;
  }
  return from;
}

function trimmed(raw: string): number {
  let end = raw.length;
  while (end > 0 && (raw[end - 1] === "\n" || raw[end - 1] === " " || raw[end - 1] === "\t")) end -= 1;
  return end;
}

export function partsOf(text: string): Part[] {
  const plain = plainText(text);
  const out: Part[] = [];
  const add = (kind: string, raw: string, depth = 0, carry = "") => {
    const end = trimmed(raw);
    const last = out.at(-1);
    if (end === 0 && last) last.gap += raw;
    else if (raw) out.push({ kind: end === 0 ? "space" : kind, depth, body: raw.slice(0, end), gap: raw.slice(end), carry });
  };
  const front = /^---\n[\s\S]*?\n---(?:\n|$)/.exec(plain)?.[0] ?? "";
  add("front", front);
  for (const chunk of chunksOf(plain.slice(front.length))) {
    const tokens = new Lexer({ gfm: true }).blockTokens(chunk.carry + chunk.text, []);
    const whole = tokens.map((token) => token.raw).join("") === chunk.carry + chunk.text && (tokens[0]?.raw.length ?? 0) >= chunk.carry.length;
    if (!whole) {
      add(chunk.carry ? "table" : "paragraph", chunk.text, 0, chunk.carry);
      continue;
    }
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]!;
      const last = token.type === "html" ? closingToken(tokens, index) : index;
      const raw = tokens.slice(index, last + 1).map((item) => item.raw).join("");
      const first = index === 0;
      add(token.type, first ? raw.slice(chunk.carry.length) : raw, token.type === "heading" ? (token as { depth: number }).depth : 0, first ? chunk.carry : "");
      index = last;
    }
  }
  if (plain.length === text.length && plain === text) return out;
  let at = 0;
  const take = (size: number) => {
    const from = at;
    at += sourceIndex(text.slice(at, at + size * 2), size);
    return text.slice(from, at);
  };
  return out.map((part) => ({ ...part, body: take(part.body.length), gap: take(part.gap.length) }));
}

function lettersOf(text: string, hidden: (index: number) => boolean = () => false): number[] {
  const out: number[] = [];
  for (let index = 0; index < text.length; index += 1) if (!MARKS.test(text[index]!) && !hidden(index)) out.push(index);
  return out;
}

export function sourceOffset(source: string, shown: string, index: number, kind: string): number {
  const skip = new Uint8Array(source.length);
  if (kind === "code") {
    const first = /^\s*(`{3,}|~{3,}).*/.exec(source)?.[0].length ?? 0;
    skip.fill(1, 0, first);
  } else if (kind !== "front") {
    for (const match of source.matchAll(/\]\([^()\n]*(?:\([^()\n]*\)[^()\n]*)*\)|<\/?[a-z][\w-]*(?:\s[^>]*)?\/?>/gi)) skip.fill(1, match.index, match.index + match[0].length);
  }
  const from = lettersOf(source, (at) => skip[at] === 1);
  const seen = lettersOf(shown);
  const spots = new Map<number, number>();
  let next = 0;
  let before = -1;
  for (let at = 0; at < seen.length; at += 1) {
    const same = (start: number) => {
      for (let step = 0; step < SAME_RUN && at + step < seen.length; step += 1) if (source[from[start + step]!] !== shown[seen[at + step]!]) return false;
      return true;
    };
    let found = next < from.length && source[from[next]!] === shown[seen[at]!] ? next : -1;
    for (let start = next + 1; found < 0 && start < Math.min(from.length, next + LOOK_AHEAD); start += 1) if (same(start)) found = start;
    if (found >= 0) {
      spots.set(at, from[found]!);
      next = found + 1;
    }
    if (seen[at]! < index) before = at;
    else if (found >= 0) break;
  }
  const touching = before >= 0 && seen[before] === index - 1 ? spots.get(before) : undefined;
  if (touching !== undefined) return touching + 1;
  const after = spots.get(before + 1);
  if (after !== undefined) return after;
  for (let at = [...spots.keys()].at(-1) ?? -1; at >= 0; at -= 1) if (spots.has(at)) return spots.get(at)! + 1;
  return 0;
}
