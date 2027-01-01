import { tr } from "@handler/shared/i18n";
import { cellsOf, findAll, isBlank, moveWord, paragraphRow, type Cell, type TextPoint, type TextRange, type TextScreen, type WordMotion } from "@handler/shared/copy-text";
import type { Terminal } from "@xterm/xterm";
import { h } from "./layers.js";
import { terminals } from "./panes/terminal.js";

export interface CopyStatus {
  selecting: boolean;
  query: string;
  current: number | null;
  total: number;
  prompt: HTMLInputElement | null;
  direction: "/" | "?";
}

type Hooks = {
  status(status: CopyStatus): void;
  copied(text: string): void;
  exit(): void;
};

let state: {
  paneId: string;
  term: Terminal;
  cursor: TextPoint;
  anchor: TextPoint | null;
  lines: boolean;
  entry: number;
  query: string;
  direction: "/" | "?";
  prompt: HTMLInputElement | null;
  matches: TextRange[];
  current: number | null;
  marker: HTMLElement;
  hooks: Hooks;
} | null = null;

function lineText(term: Terminal, row: number): string {
  return term.buffer.active.getLine(row)?.translateToString(true) ?? "";
}

function screenOf(term: Terminal): TextScreen {
  return { cols: term.cols, buffer: term.buffer.active };
}

function lastRow(term: Terminal): number {
  return term.buffer.active.length - 1;
}

function cellAt(term: Terminal, p: TextPoint): Cell {
  return cellsOf(screenOf(term), p.row)?.find((cell) => cell.end >= p.col) ?? { text: " ", col: p.col, end: p.col };
}

function toRow(term: Terminal, p: TextPoint, row: number): TextPoint {
  return { row: Math.max(0, Math.min(lastRow(term), row)), col: p.col };
}

function compare(a: TextPoint, b: TextPoint): number {
  return a.row - b.row || a.col - b.col;
}

function jump(direction: 1 | -1): void {
  if (!state || state.matches.length === 0) {
    if (state) state.current = null;
    return;
  }
  const forward = (state.direction === "/") === (direction === 1);
  const cursor = state.cursor;
  let index: number;
  if (forward) {
    index = state.matches.findIndex((m) => compare(m.start, cursor) > 0);
    if (index < 0) index = 0;
  } else {
    index = -1;
    for (let i = state.matches.length - 1; i >= 0; i--) {
      if (compare(state.matches[i]!.end, cursor) < 0) {
        index = i;
        break;
      }
    }
    if (index < 0) index = state.matches.length - 1;
  }
  state.current = index;
  state.cursor = state.matches[index]!.start;
}

function select(term: Terminal, from: TextPoint, to: TextPoint): void {
  const start = cellAt(term, from).col;
  term.select(start, from.row, (to.row - from.row) * term.cols + cellAt(term, to).end + 1 - start);
}

function paint(): void {
  if (!state) return;
  const { term, cursor, anchor } = state;
  const buffer = term.buffer.active;
  if (cursor.row < buffer.viewportY) term.scrollToLine(cursor.row);
  else if (cursor.row >= buffer.viewportY + term.rows) term.scrollToLine(cursor.row - term.rows + 1);
  if (anchor) {
    const [a, b] = compare(anchor, cursor) <= 0 ? [anchor, cursor] : [cursor, anchor];
    if (state.lines) term.select(0, a.row, (b.row - a.row + 1) * term.cols);
    else select(term, a, b);
  } else if (state.current !== null && state.query) {
    const m = state.matches[state.current]!;
    select(term, m.start, m.end);
  } else {
    term.clearSelection();
  }
  const screen = term.element?.querySelector(".xterm-screen") as HTMLElement | null;
  if (screen) {
    const cellW = screen.clientWidth / term.cols;
    const cellH = screen.clientHeight / term.rows;
    const at = cellAt(term, cursor);
    const viewRow = cursor.row - term.buffer.active.viewportY;
    state.marker.style.left = `${screen.offsetLeft + at.col * cellW}px`;
    state.marker.style.top = `${screen.offsetTop + viewRow * cellH}px`;
    state.marker.style.width = `${(at.end - at.col + 1) * cellW}px`;
    state.marker.style.height = `${cellH}px`;
    state.marker.style.display = viewRow >= 0 && viewRow < term.rows ? "block" : "none";
    if (state.marker.parentElement !== term.element) term.element?.appendChild(state.marker);
  }
  state.hooks.status({
    selecting: anchor !== null,
    query: state.query,
    current: state.current,
    total: state.matches.length,
    prompt: state.prompt,
    direction: state.direction,
  });
}

export function copyModeActive(): boolean {
  return state !== null;
}

export function copyModeFinding(): boolean {
  return !!state?.prompt;
}

export function enterCopyMode(paneId: string, hooks: Hooks): boolean {
  const term = terminals.get(paneId);
  if (!term) return false;
  const buffer = term.buffer.active;
  const marker = h("div", { class: "copy-cursor" });
  state = {
    paneId,
    term,
    cursor: { row: buffer.baseY + buffer.cursorY, col: Math.min(buffer.cursorX, term.cols - 1) },
    anchor: null,
    lines: false,
    entry: buffer.baseY - buffer.viewportY,
    query: "",
    direction: "/",
    prompt: null,
    matches: [],
    current: null,
    marker,
    hooks,
  };
  paint();
  return true;
}

export function exitCopyMode(): void {
  if (!state) return;
  state.term.clearSelection();
  state.marker.remove();
  state.term.scrollToLine(Math.max(0, state.term.buffer.active.baseY - state.entry));
  const hooks = state.hooks;
  state = null;
  hooks.exit();
}

function openFind(direction: "/" | "?"): void {
  if (!state) return;
  const input = h("input", { class: "mode-input", type: "text", spellcheck: "false", placeholder: tr("copymode.text_to_find") });
  const finish = (find: boolean) => {
    const s = state;
    if (s?.prompt !== input) return;
    s.prompt = null;
    if (find) {
      s.query = input.value;
      s.matches = findAll(screenOf(s.term), s.query);
      jump(1);
    }
    paint();
    s.term.focus();
  };
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") finish(true);
    else if (event.key === "Escape") finish(false);
    else if (event.ctrlKey && event.code === "KeyU") input.value = "";
    else if (event.metaKey && event.code === "KeyF") input.select();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  state.direction = direction;
  state.prompt = input;
  paint();
  input.focus();
}

export function copyModeKey(event: KeyboardEvent): boolean {
  if (!state) return false;
  if (state.prompt) {
    if (event.target !== state.prompt) {
      event.stopPropagation();
      state.prompt.focus();
    }
    return false;
  }
  moveCursor(state, event);
  return true;
}

function moveCursor(s: NonNullable<typeof state>, event: KeyboardEvent): void {
  const term = s.term;
  const page = Math.max(1, term.rows - 2);
  const half = Math.max(1, Math.floor(term.rows / 2));
  const word = (motion: WordMotion) => moveWord(screenOf(term), s.cursor, motion) ?? s.cursor;
  const filled = () => cellsOf(screenOf(term), s.cursor.row)!.filter((cell) => !isBlank(cell.text));
  const key = event.key;
  let p = s.cursor;
  if (event.ctrlKey) {
    if (event.code === "KeyU") p = toRow(term, p, p.row - half);
    else if (event.code === "KeyD") p = toRow(term, p, p.row + half);
    else if (event.code === "KeyB") p = toRow(term, p, p.row - page);
    else if (event.code === "KeyF") p = toRow(term, p, p.row + page);
    else return;
    s.cursor = p;
    paint();
    return;
  }
  switch (key) {
    case "h":
    case "ArrowLeft":
      p = { row: p.row, col: Math.max(0, cellAt(term, { row: p.row, col: cellAt(term, p).col - 1 }).col) };
      break;
    case "l":
    case "ArrowRight":
      p = { row: p.row, col: Math.min(cellAt(term, p).end + 1, cellAt(term, { row: p.row, col: term.cols - 1 }).col) };
      break;
    case "k":
    case "ArrowUp":
      p = toRow(term, p, p.row - 1);
      break;
    case "j":
    case "ArrowDown":
      p = toRow(term, p, p.row + 1);
      break;
    case "w":
    case "W":
      p = word(key === "W" ? "next_big_word_start" : "next_word_start");
      break;
    case "b":
    case "B":
      p = word(key === "B" ? "previous_big_word_start" : "previous_word_start");
      break;
    case "e":
    case "E":
      p = word(key === "E" ? "next_big_word_end" : "next_word_end");
      break;
    case "{":
      p = toRow(term, p, paragraphRow(screenOf(term), p.row, -1) ?? p.row);
      break;
    case "}":
      p = toRow(term, p, paragraphRow(screenOf(term), p.row, 1) ?? p.row);
      break;
    case "0":
    case "Home":
      p = { row: p.row, col: 0 };
      break;
    case "$":
    case "End":
      p = { row: p.row, col: filled().at(-1)?.col ?? 0 };
      break;
    case "^":
      p = { row: p.row, col: filled()[0]?.col ?? 0 };
      break;
    case "g":
      p = toRow(term, p, 0);
      break;
    case "G":
      p = toRow(term, p, lastRow(term));
      break;
    case "PageUp":
      p = toRow(term, p, p.row - page);
      break;
    case "PageDown":
      p = toRow(term, p, p.row + page);
      break;
    case "/":
    case "?":
      openFind(key);
      return;
    case "n":
      s.matches = findAll(screenOf(term), s.query);
      jump(1);
      paint();
      return;
    case "N":
      s.matches = findAll(screenOf(term), s.query);
      jump(-1);
      paint();
      return;
    case "v":
    case "V":
    case " ":
      s.anchor = p;
      s.lines = key === "V";
      paint();
      return;
    case "y":
    case "Enter": {
      const text = term.getSelection();
      if (text) s.hooks.copied(text);
      exitCopyMode();
      return;
    }
    case "q":
      exitCopyMode();
      return;
    case "Escape":
      if (!s.query && !s.anchor) {
        exitCopyMode();
        return;
      }
      s.query = "";
      s.matches = [];
      s.current = null;
      s.anchor = null;
      paint();
      return;
    default:
      return;
  }
  s.cursor = p;
  paint();
}
