import { tr } from "@handler/shared/i18n";
import { readFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";

export interface SheetPreview {
  sheets: string[];
  sheet: string;
  rows: string[][];
  truncated: boolean;
}

const MAX_ROWS = 200;
const MAX_COLS = 40;

function zipEntries(buffer: Buffer): Map<string, Buffer> {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error(tr("app.this_isnt_an_xlsx_file"));
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const size = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + size);
    if (method === 0) entries.set(name, raw);
    else if (method === 8) entries.set(name, inflateRawSync(raw));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&");
}

function textOf(xml: string): string {
  return [...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => unescapeXml(m[1] ?? "")).join("");
}

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

export async function readSheet(path: string, wanted = 0): Promise<SheetPreview> {
  const entries = zipEntries(await readFile(path));
  const text = (name: string) => entries.get(name)?.toString("utf8") ?? "";
  const rels = new Map([...text("xl/_rels/workbook.xml.rels").matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)].map((m) => [/Id="([^"]+)"/.exec(m[0])?.[1] ?? "", /Target="([^"]+)"/.exec(m[0])?.[1] ?? ""]));
  const sheets = [...text("xl/workbook.xml").matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)].map((m) => ({
    name: unescapeXml(/name="([^"]*)"/.exec(m[0])?.[1] ?? ""),
    target: rels.get(/r:id="([^"]+)"/.exec(m[0])?.[1] ?? "") ?? "",
  }));
  if (!sheets.length) throw new Error(tr("app.there_are_no_sheets"));
  const chosen = sheets[Math.min(Math.max(0, wanted), sheets.length - 1)]!;
  const target = chosen.target.replace(/^\/?xl\//, "").replace(/^\//, "");
  const xml = text(`xl/${target}`);
  const shared = [...text("xl/sharedStrings.xml").matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => textOf(m[1] ?? ""));
  const rows: string[][] = [];
  let truncated = false;
  for (const row of xml.matchAll(/<(?:\w+:)?row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    const number = Number(/\br="(\d+)"/.exec(row[1] ?? "")?.[1] ?? rows.length + 1);
    if (number > MAX_ROWS) {
      truncated = true;
      break;
    }
    const cells: string[] = [];
    for (const cell of (row[2] ?? "").matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attrs = cell[1] ?? "";
      const body = cell[2] ?? "";
      const col = columnIndex(/\br="([A-Z]+)\d+"/.exec(attrs)?.[1] ?? String.fromCharCode(65 + cells.length));
      if (col >= MAX_COLS) {
        truncated = true;
        continue;
      }
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "";
      const raw = unescapeXml(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body)?.[1] ?? "");
      const value = type === "s" ? (shared[Number(raw)] ?? "") : type === "inlineStr" ? textOf(body) : type === "b" ? (raw === "1" ? "TRUE" : "FALSE") : raw;
      while (cells.length < col) cells.push("");
      cells[col] = value;
    }
    while (rows.length < number - 1) rows.push([]);
    rows.push(cells);
  }
  return { sheets: sheets.map((s) => s.name), sheet: chosen.name, rows, truncated };
}
