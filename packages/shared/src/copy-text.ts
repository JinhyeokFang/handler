export interface TextPoint {
  row: number;
  col: number;
}

export interface TextRange {
  start: TextPoint;
  end: TextPoint;
}

export interface TextScreen {
  cols: number;
  buffer: {
    length: number;
    getLine(row: number): { length: number; isWrapped: boolean; getCell(col: number): { getChars(): string; getWidth(): number } | undefined } | undefined;
  };
}

export type WordMotion = "next_word_start" | "previous_word_start" | "next_word_end" | "next_big_word_start" | "previous_big_word_start" | "next_big_word_end";

export interface Cell {
  text: string;
  col: number;
  end: number;
}

type CharClass = "blank" | "separator" | "word";

interface Atom {
  row: number;
  col: number;
  end: number;
  cls: CharClass;
}

interface Span {
  from: number;
  to: number;
  start: TextPoint;
  end: TextPoint;
}

const SEPARATORS = "!\"#$%&'()*+,-./:;<=>?@[\\]^`{|}~";
const PARAGRAPH_ROWS = 1000;

export function cellsOf(screen: TextScreen, row: number): Cell[] | null {
  const line = screen.buffer.getLine(row);
  if (!line) return null;
  const cells: Cell[] = [];
  for (let col = 0; col < Math.min(line.length, screen.cols); col++) {
    const cell = line.getCell(col);
    const width = cell?.getWidth() ?? 1;
    if (width === 0) continue;
    cells.push({ text: cell?.getChars() || " ", col, end: col + width - 1 });
  }
  return cells;
}

function isWrapped(screen: TextScreen, row: number): boolean {
  return screen.buffer.getLine(row)?.isWrapped ?? false;
}

export function isBlank(text: string): boolean {
  return /^\s/.test(text);
}

function classOf(text: string): CharClass {
  if (isBlank(text)) return "blank";
  return SEPARATORS.includes(text[0]!) ? "separator" : "word";
}

class Words {
  private readonly rows = new Map<number, Atom[]>();

  constructor(private readonly screen: TextScreen) {}

  private row(row: number): Atom[] {
    let atoms = this.rows.get(row);
    if (!atoms) {
      atoms = cellsOf(this.screen, row)!.map((cell) => ({ row, col: cell.col, end: cell.end, cls: classOf(cell.text) }));
      if (!isWrapped(this.screen, row + 1)) atoms.push({ row, col: -1, end: -1, cls: "blank" });
      this.rows.set(row, atoms);
    }
    return atoms;
  }

  private at(place: TextPoint): Atom {
    return this.row(place.row)[place.col]!;
  }

  private next(place: TextPoint): TextPoint | null {
    if (place.col + 1 < this.row(place.row).length) return { row: place.row, col: place.col + 1 };
    for (let row = place.row + 1; row < this.screen.buffer.length; row++) if (this.row(row).length > 0) return { row, col: 0 };
    return null;
  }

  private previous(place: TextPoint): TextPoint | null {
    if (place.col > 0) return { row: place.row, col: place.col - 1 };
    for (let row = place.row - 1; row >= 0; row--) if (this.row(row).length > 0) return { row, col: this.row(row).length - 1 };
    return null;
  }

  private while(place: TextPoint | null, step: (place: TextPoint) => TextPoint | null, test: (atom: Atom) => boolean): TextPoint | null {
    let at = place;
    while (at && test(this.at(at))) at = step(at);
    return at;
  }

  private last(place: TextPoint, step: (place: TextPoint) => TextPoint | null, test: (atom: Atom) => boolean): TextPoint {
    let at = place;
    for (let next = step(at); next && test(this.at(next)); next = step(at)) at = next;
    return at;
  }

  private real(place: TextPoint | null, step: (place: TextPoint) => TextPoint | null): TextPoint | null {
    const at = this.while(place, step, (atom) => atom.col < 0);
    return at && { row: at.row, col: this.at(at).col };
  }

  move(cursor: TextPoint, motion: WordMotion): TextPoint | null {
    if (cursor.row < 0 || cursor.row >= this.screen.buffer.length) return null;
    const index = this.row(cursor.row).findIndex((atom) => atom.col >= 0 && cursor.col >= atom.col && cursor.col <= atom.end);
    if (index < 0) return null;
    const start = { row: cursor.row, col: index };
    const forward = (place: TextPoint) => this.next(place);
    const back = (place: TextPoint) => this.previous(place);
    const blank = (atom: Atom) => atom.cls === "blank";
    const alike = (cls: CharClass) => (atom: Atom) => (motion.includes("big") ? atom.cls !== "blank" : atom.cls === cls);
    const first = this.at(start).cls;
    if (motion === "next_word_start" || motion === "next_big_word_start") {
      const past = first === "blank" ? this.next(start) : this.while(this.next(start), forward, alike(first));
      return this.real(this.while(past, forward, blank), forward);
    }
    const step = motion === "next_word_end" || motion === "next_big_word_end" ? forward : back;
    const word = this.while(step(start), step, blank);
    return word && this.real(this.last(word, step, alike(this.at(word).cls)), back);
  }
}

export function paragraphRow(screen: TextScreen, row: number, delta: 1 | -1): number | null {
  if (row >= screen.buffer.length) return null;
  const limit = Math.min(screen.buffer.length, PARAGRAPH_ROWS);
  for (let distance = 1; distance < limit; distance++) {
    const cells = cellsOf(screen, row + delta * distance);
    if (!cells) return null;
    if (cells.every((cell) => isBlank(cell.text))) return row + delta * distance;
  }
  return null;
}

export function selectionText(screen: TextScreen, a: TextPoint, b: TextPoint): string | null {
  const [start, end] = a.row < b.row || (a.row === b.row && a.col <= b.col) ? [a, b] : [b, a];
  if (start.row < 0 || end.row >= screen.buffer.length) return null;
  let text = "";
  for (let row = start.row; row <= end.row; row++) {
    const from = row === start.row ? start.col : 0;
    const to = row === end.row ? end.col : screen.cols;
    const piece = cellsOf(screen, row)!
      .filter((cell) => cell.end >= from && cell.col <= to)
      .map((cell) => cell.text)
      .join("");
    const last = row === end.row;
    const nextWrapped = !last && isWrapped(screen, row + 1);
    text += nextWrapped ? piece : piece.replace(/\s+$/, "");
    if (!last && !nextWrapped) text += "\n";
  }
  return text;
}

export function findAll(screen: TextScreen, query: string): TextRange[] {
  if (query.length === 0) return [];
  const pattern = new RegExp(query.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"), /\p{Lu}/u.test(query) ? "gu" : "giu");
  const found: TextRange[] = [];
  for (let row = 0; row < screen.buffer.length; ) {
    let text = "";
    const spans: Span[] = [];
    do {
      for (const cell of cellsOf(screen, row)!) {
        spans.push({ from: text.length, to: text.length + cell.text.length, start: { row, col: cell.col }, end: { row, col: cell.end } });
        text += cell.text;
      }
      row++;
    } while (isWrapped(screen, row));
    const starts = new Map(spans.map((span) => [span.from, span.start]));
    const ends = new Map(spans.map((span) => [span.to, span.end]));
    for (const match of text.trimEnd().matchAll(pattern)) {
      const start = starts.get(match.index);
      const end = ends.get(match.index + match[0].length);
      if (start && end) found.push({ start, end });
    }
  }
  return found;
}

export function moveWord(screen: TextScreen, cursor: TextPoint, motion: WordMotion): TextPoint | null {
  return new Words(screen).move(cursor, motion);
}
