import type { Daemon } from "../daemon.js";
import { contentRevision } from "../methods/copy.js";
import { ApiFailure, leafPaneIds } from "../state.js";
import type { PaneTerminal } from "../terminal.js";

export interface LinkRegion {
  row: number;
  start_col: number;
  end_col: number;
}

export interface PaneLink {
  url: string | null;
  regions: LinkRegion[];
}

interface Cell {
  row: number;
  col: number;
  width: number;
  text: string;
  uri: string | null;
}

interface ScreenCell {
  getWidth(): number;
  getChars(): string;
  hasExtendedAttrs?(): number;
  extended?: { urlId: number };
}

interface ScreenLinks {
  _core?: { _oscLinkService?: { getLinkData(id: number): { uri: string } | undefined } };
}

export interface LinkPoint {
  paneId: string;
  row: number;
  col: number;
  contentRevision: number | null;
  offsetFromBottom: number | null;
}

const NONE: PaneLink = { url: null, regions: [] };
const PLAIN_URL = /https?:\/\/\S*/g;

function balanced(url: string, open: string, close: string): boolean {
  return url.split(open).length >= url.split(close).length;
}

function trimmed(found: string): string {
  let url = found;
  for (;;) {
    const last = url.at(-1);
    if (last === undefined) return url;
    const loose = "\"'`.,;:!?".includes(last) || (last === ")" && !balanced(url, "(", ")")) || (last === "]" && !balanced(url, "[", "]")) || (last === "}" && !balanced(url, "{", "}"));
    if (!loose) return url;
    url = url.slice(0, -1);
  }
}

export function urlRangeAt(text: string, at: number): [number, number] | null {
  for (const match of text.matchAll(PLAIN_URL)) {
    const end = match.index + trimmed(match[0]).length;
    if (at >= match.index && at < match.index + match[0].length) return at < end ? [match.index, end] : null;
  }
  return null;
}

function regionsOf(cells: Cell[]): LinkRegion[] {
  const regions: LinkRegion[] = [];
  for (const cell of cells) {
    const last = regions.at(-1);
    const end = cell.col + cell.width - 1;
    if (last && last.row === cell.row && last.end_col + 1 === cell.col) last.end_col = end;
    else regions.push({ row: cell.row, start_col: cell.col, end_col: end });
  }
  return regions;
}

function lineCells(terminal: PaneTerminal, row: number): Cell[] {
  const { screen } = terminal;
  const buffer = screen.buffer.active;
  const top = buffer.baseY - terminal.scrollOffset;
  if (top < 0) return [];
  const links = (screen as unknown as ScreenLinks)._core?._oscLinkService;
  let first = top + row;
  while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1;
  const cells: Cell[] = [];
  for (let y = first; ; y += 1) {
    const line = buffer.getLine(y);
    if (!line || (y > first && !line.isWrapped)) return cells;
    for (let x = 0; x < Math.min(line.length, screen.cols); x += 1) {
      const cell = line.getCell(x) as unknown as ScreenCell | undefined;
      const width = cell?.getWidth() ?? 1;
      if (!cell || width === 0) continue;
      const urlId = cell.hasExtendedAttrs?.() ? (cell.extended?.urlId ?? 0) : 0;
      cells.push({ row: y - top, col: x, width, text: cell.getChars() || " ", uri: urlId ? (links?.getLinkData(urlId)?.uri ?? null) : null });
    }
  }
}

export function linkAt(terminal: PaneTerminal, row: number, col: number): PaneLink {
  if (row < 0 || row >= terminal.rows || col < 0 || col >= terminal.cols) return NONE;
  const cells = lineCells(terminal, row);
  const at = cells.findIndex((cell) => cell.row === row && col >= cell.col && col < cell.col + cell.width);
  if (at < 0) return NONE;
  const visible = (list: Cell[]) => regionsOf(list.filter((cell) => cell.row >= 0 && cell.row < terminal.rows));
  const { uri } = cells[at]!;
  if (uri) {
    let start = at;
    let end = at;
    while (cells[start - 1]?.uri === uri) start -= 1;
    while (cells[end + 1]?.uri === uri) end += 1;
    return { url: uri, regions: visible(cells.slice(start, end + 1)) };
  }
  const starts: number[] = [];
  let text = "";
  for (const cell of cells) {
    starts.push(text.length);
    text += cell.text;
  }
  const range = urlRangeAt(text, starts[at]!);
  if (!range) return NONE;
  return { url: text.slice(...range), regions: visible(cells.filter((_, index) => starts[index]! >= range[0] && starts[index]! < range[1])) };
}

function shownPanes(daemon: Daemon): string[] {
  const workspace = daemon.state.focusedWorkspace();
  if (!workspace) return [];
  const tab = daemon.state.activeTab(workspace);
  return tab.zoomed ? [tab.focusedPaneId] : leafPaneIds(tab.root);
}

export async function readPaneLink(daemon: Daemon, point: LinkPoint, operation: string): Promise<PaneLink> {
  if (!daemon.state.panes.has(point.paneId)) throw new ApiFailure("pane_not_found", "pane not found");
  if (!shownPanes(daemon).includes(point.paneId)) throw new ApiFailure("stale_target", "pane is no longer visible");
  const terminal = daemon.terminals.get(point.paneId);
  if (!terminal) throw new ApiFailure("pane_not_found", "pane runtime not found");
  await terminal.flush();
  if (point.offsetFromBottom !== null && point.offsetFromBottom !== terminal.scrollInfo().offset_from_bottom) {
    throw new ApiFailure("stale_content", `pane viewport changed before link ${operation}`);
  }
  if (point.contentRevision !== null && point.contentRevision !== contentRevision(terminal)) {
    throw new ApiFailure("stale_content", `pane content changed before link ${operation}`);
  }
  return linkAt(terminal, point.row, point.col);
}
