import type { ILink, ILinkProvider, Terminal } from "@xterm/xterm";
import { osName } from "@handler/shared/os-name";
import { EDITOR_SCHEMES } from "../../link-schemes.js";

const URL_BODY = `[^\\s"'!*(){}|\\\\\\^<>\`]`;
const URL_END = `[^\\s"':,.!?{}|\\\\\\^~\\[\\]\`()<>]`;
const PARTICLES = "에서는|에서도|에서|에게|에는|에도|에|으로는|으로도|으로|로는|로도|로|부터|까지|처럼|보다|이나|이고|이며|이라|입니다|인데|이랑|랑|을|를|은|는|이|가|와|과|의|도|만|나";
const PARTICLE = `(?<=[A-Za-z0-9/])(?:${PARTICLES})(?![^\\s"'!*(){}|\\\\\\^<>\`,.:;?\\[\\]~])`;

export const URL_LINK = new RegExp(`(?:https?|HTTPS?|${EDITOR_SCHEMES.join("|")}):[/]{2}(?:(?!${PARTICLE})${URL_BODY})*(?!${PARTICLE})${URL_END}`);

const MAX_WRAPPED_ROWS = 20;
const QUOTED = /'([^'\n]+)'|"([^"\n]+)"|`([^`\n]+)`/g;
const TOKEN = osName === "windows" ? /[^\s'"`<>|,;]+/g : /(?:\\.|[^\s'"`<>|,;\\])+/g;
const POSITION = /^(.+?)(?::(\d+)(?::(\d+))?|#L(\d+)(?:C(\d+))?)(?=$|[^\w/])/;

export interface FileTarget {
  path: string;
  line: number | null;
  column: number | null;
}

interface Candidate extends FileTarget {
  start: number;
  end: number;
}

interface CellRef {
  row: number;
  col: number;
  width: number;
}

export type ResolvePaths = (paths: string[]) => Promise<(string | null)[]>;

export function parseFileUrl(uri: string): FileTarget | null {
  const match = /^file:\/\/[^/]*(\/.*)$/i.exec(uri);
  if (!match) return null;
  const position = POSITION.exec(match[1]!);
  const raw = position ? position[1]! : match[1]!;
  try {
    return { path: decodeURIComponent(raw).replace(/^\/(?=[A-Za-z]:\/)/, ""), line: Number(position?.[2] ?? position?.[4] ?? 0) || null, column: Number(position?.[3] ?? position?.[5] ?? 0) || null };
  } catch {
    return null;
  }
}

function logicalLine(term: Terminal, y: number): { text: string; cells: CellRef[] } {
  const buffer = term.buffer.active;
  let top = y;
  while (top > 0 && y - top < MAX_WRAPPED_ROWS && buffer.getLine(top)?.isWrapped) top--;
  const cells: CellRef[] = [];
  let text = "";
  for (let row = top; row - y < MAX_WRAPPED_ROWS; row++) {
    const line = buffer.getLine(row);
    if (!line || (row > top && !line.isWrapped)) break;
    const next = buffer.getLine(row + 1);
    const length = Math.min(line.length, term.cols);
    for (let col = 0; col < length; col++) {
      const cell = line.getCell(col);
      const width = cell?.getWidth() ?? 1;
      if (width === 0) continue;
      const chars = cell?.getChars() ?? "";
      if (!chars && col === length - 1 && next?.isWrapped && next.getCell(0)?.getWidth() === 2) continue;
      const piece = chars || " ";
      for (let i = 0; i < piece.length; i++) cells.push({ row, col, width });
      text += piece;
    }
  }
  return { text, cells };
}

function candidate(text: string, offset: number): Candidate | null {
  const file = text.startsWith("file://") ? parseFileUrl(text) : null;
  const position = POSITION.exec(text);
  const raw = position ? position[1]! : text;
  if (!file && raw.includes("://")) return null;
  if (raw.length > 1024 || /^[\d./~:\\]+$/.test(raw)) return null;
  if (!file && !position && !/[/~]|\.[^./]+$/.test(raw.replaceAll("\\", "/"))) return null;
  const line = Number(position?.[2] ?? position?.[4] ?? 0) || null;
  const column = Number(position?.[3] ?? position?.[5] ?? 0) || null;
  return { path: file?.path ?? (osName === "windows" ? raw : raw.replace(/\\(.)/g, "$1")), line, column, start: offset, end: offset + (position ? position[0].length : text.length) };
}

function variants(token: string, offset: number): Candidate[] {
  const out: Candidate[] = [];
  const add = (text: string, at: number) => {
    const found = text ? candidate(text, at) : null;
    if (found && !out.some((c) => c.start === found.start && c.end === found.end)) out.push(found);
  };
  add(token, offset);
  const lead = /^[([{]*/.exec(token)![0].length;
  const inner = token.slice(lead);
  const trimmed = inner.replace(/[)\]}.:!?]+$/, "");
  add(trimmed, offset + lead);
  const equals = trimmed.indexOf("=");
  if (equals >= 0) add(trimmed.slice(equals + 1), offset + lead + equals + 1);
  const ascii = /^(.*\.[A-Za-z0-9]+(?::\d+){0,2})[^\x00-\x7f]+$/.exec(trimmed);
  if (ascii) add(ascii[1]!, offset + lead);
  return out;
}

export function fileCandidates(text: string): Candidate[][] {
  const out: Candidate[][] = [];
  for (const match of text.matchAll(QUOTED)) {
    const inner = match[1] ?? match[2] ?? match[3] ?? "";
    if (/\s/.test(inner)) out.push(variants(inner, match.index + 1));
  }
  for (const match of text.matchAll(TOKEN)) out.push(variants(match[0], match.index));
  return out.filter((group) => group.length > 0);
}

export function fileLinkProvider(term: Terminal, resolve: ResolvePaths, open: (event: MouseEvent, target: FileTarget) => void): ILinkProvider {
  const find = async (y: number): Promise<ILink[]> => {
    const { text, cells } = logicalLine(term, y - 1);
    const found = fileCandidates(text);
    const flat = found.flat();
    if (flat.length === 0) return [];
    const resolved = new Map((await resolve(flat.map((c) => c.path))).map((path, i) => [flat[i]!, path]));
    const taken: Candidate[] = [];
    const links: ILink[] = [];
    for (const group of found) {
      const hit = group.find((c) => resolved.get(c));
      if (!hit || taken.some((t) => hit.start < t.end && t.start < hit.end)) continue;
      taken.push(hit);
      const first = cells[hit.start]!;
      const last = cells[hit.end - 1]!;
      const target = { path: resolved.get(hit)!, line: hit.line, column: hit.column };
      links.push({
        text: text.slice(hit.start, hit.end),
        range: { start: { x: first.col + 1, y: first.row + 1 }, end: { x: last.col + last.width, y: last.row + 1 } },
        activate: (event) => open(event, target),
      });
    }
    return links;
  };
  return {
    provideLinks(y, callback) {
      find(y).then(
        (links) => callback(links.length > 0 ? links : undefined),
        () => callback(undefined),
      );
    },
  };
}
