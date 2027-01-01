import type { Terminal } from "@xterm/xterm";
import type { SavedFind } from "./terminal-find.js";

const SIGNATURE_ROWS = 8;

export interface SavedSelection {
  above: number;
  column: number;
  length: number;
  chars: number;
  lines: string[];
}

export interface SavedPlace {
  offset: number;
  lines?: string[];
  selection?: SavedSelection | null;
  find?: SavedFind | null;
  cursor?: boolean;
}

export type LineAt = (row: number) => string | null;

export function findRow(lineAt: LineAt, count: number, lines: string[], guess: number): number | null {
  if (!lines.some((line) => line !== "")) return null;
  const matches = (row: number) => row >= 0 && lines.every((line, i) => lineAt(row + i) === line);
  for (let row = Math.min(guess, count - 1); row >= 0; row -= 1) if (matches(row)) return row;
  for (let row = Math.max(0, guess + 1); row < count; row += 1) if (matches(row)) return row;
  return null;
}

function lineReader(term: Terminal): LineAt {
  const buffer = term.buffer.active;
  return (row) => buffer.getLine(row)?.translateToString(true) ?? null;
}

function rowsFrom(term: Terminal, row: number, count: number): string[] {
  const lineAt = lineReader(term);
  return Array.from({ length: count }, (_, i) => lineAt(row + i)).filter((line): line is string => line !== null);
}

export function takeSelection(term: Terminal): SavedSelection | null {
  const at = term.getSelectionPosition();
  const chars = term.getSelection().length;
  if (!at || chars === 0) return null;
  return {
    above: term.buffer.active.baseY - at.start.y,
    column: at.start.x,
    length: (at.end.y - at.start.y) * term.cols + at.end.x - at.start.x,
    chars,
    lines: rowsFrom(term, at.start.y, Math.min(SIGNATURE_ROWS, at.end.y - at.start.y + 1)),
  };
}

export function takePlace(term: Terminal): SavedPlace | null {
  const { baseY, viewportY } = term.buffer.active;
  const offset = baseY - viewportY;
  const selection = takeSelection(term);
  if (offset === 0 && !selection) return null;
  return { offset, lines: offset > 0 ? rowsFrom(term, viewportY, Math.min(SIGNATURE_ROWS, term.rows)) : [], selection };
}

export function restoreScroll(term: Terminal, place: SavedPlace | null): void {
  if (!place || place.offset <= 0) return term.scrollToBottom();
  const { baseY, length } = term.buffer.active;
  const guess = Math.max(0, baseY - place.offset);
  term.scrollToLine(findRow(lineReader(term), length, place.lines ?? [], guess) ?? guess);
}

export function restoreSelection(term: Terminal, saved: SavedSelection | null | undefined): void {
  term.clearSelection();
  if (!saved) return;
  const { baseY, length } = term.buffer.active;
  const row = findRow(lineReader(term), length, saved.lines, Math.max(0, baseY - saved.above));
  if (row === null) return;
  term.select(saved.column, row, saved.length);
  if (term.getSelection().length !== saved.chars) term.clearSelection();
}
