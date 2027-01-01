import type { KeyPress } from "../input.js";
import { clusters } from "../width.js";

export interface EditorRow {
  text: string;
  from: number;
}

function step(text: string, at: number, direction: -1 | 1): number {
  if (direction === 1) {
    if (text[at] === "\n") return at + 1;
    for (const cluster of clusters(text.slice(at, at + 40))) return at + cluster.text.length;
    return Math.min(text.length, at + 1);
  }
  if (text[at - 1] === "\n") return at - 1;
  const start = Math.max(0, at - 40);
  let last = start;
  let place = start;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text.slice(start, at))) {
    last = place;
    place += segment.length;
  }
  return at > 0 ? last : 0;
}

export class Editor {
  text = "";
  at = 0;

  set(text: string, at = text.length): void {
    this.text = text;
    this.at = Math.max(0, Math.min(text.length, at));
  }

  insert(text: string): void {
    const clean = text.normalize("NFC").replace(/[\u200b\u2028-\u202e\u2060-\u2064\ufeff]/g, "").replace(/\t/g, "    ").replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "");
    this.text = this.text.slice(0, this.at) + clean + this.text.slice(this.at);
    this.at += clean.length;
  }

  private remove(from: number, to: number): void {
    this.text = this.text.slice(0, from) + this.text.slice(to);
    this.at = from;
  }

  private wordLeft(): number {
    const before = this.text.slice(0, this.at);
    return before.length - (/\S*\s*$/.exec(before)?.[0].length ?? 0);
  }

  private wordRight(): number {
    return this.at + (/^\s*\S*/.exec(this.text.slice(this.at))?.[0].length ?? 0);
  }

  private lineStart(): number {
    return this.text.lastIndexOf("\n", this.at - 1) + 1;
  }

  private lineEnd(): number {
    const end = this.text.indexOf("\n", this.at);
    return end < 0 ? this.text.length : end;
  }

  key({ key, mods, text }: KeyPress): boolean {
    if (text && !mods.ctrl && !mods.alt && !mods.cmd) {
      this.insert(text);
      return true;
    }
    if (mods.ctrl && !mods.alt) {
      switch (key) {
        case "a":
          this.at = this.lineStart();
          return true;
        case "e":
          this.at = this.lineEnd();
          return true;
        case "b":
          this.at = step(this.text, this.at, -1);
          return true;
        case "f":
          this.at = step(this.text, this.at, 1);
          return true;
        case "k":
          this.remove(this.at, this.at === this.lineEnd() ? Math.min(this.text.length, this.at + 1) : this.lineEnd());
          return true;
        case "u":
          this.remove(this.lineStart(), this.at);
          return true;
        case "w":
        case "backspace":
          this.remove(this.wordLeft(), this.at);
          return true;
        case "d":
          if (!this.text) return false;
          this.remove(this.at, step(this.text, this.at, 1));
          return true;
      }
    }
    switch (key) {
      case "backspace":
        if (this.at === 0) return false;
        this.remove(mods.alt ? this.wordLeft() : step(this.text, this.at, -1), this.at);
        return true;
      case "delete":
        this.remove(this.at, step(this.text, this.at, 1));
        return true;
      case "left":
        this.at = mods.alt || mods.ctrl ? this.wordLeft() : step(this.text, this.at, -1);
        return true;
      case "right":
        this.at = mods.alt || mods.ctrl ? this.wordRight() : step(this.text, this.at, 1);
        return true;
      case "home":
        this.at = this.lineStart();
        return true;
      case "end":
        this.at = this.lineEnd();
        return true;
      case "b":
      case "f":
        if (!mods.alt) return false;
        this.at = key === "b" ? this.wordLeft() : this.wordRight();
        return true;
    }
    return false;
  }

  rows(width: number): { rows: EditorRow[]; row: number; col: number } {
    const rows: EditorRow[] = [];
    let place = { row: 0, col: 0 };
    let from = 0;
    for (const line of this.text.split("\n")) {
      let start = from;
      let at = from;
      let used = 0;
      let current = "";
      for (const cluster of clusters(line)) {
        if (used + cluster.width > width) {
          rows.push({ text: current, from: start });
          start = at;
          current = "";
          used = 0;
        }
        if (at <= this.at) place = { row: rows.length, col: used };
        current += cluster.text;
        used += cluster.width;
        at += cluster.text.length;
      }
      if (this.at >= at && this.at <= from + line.length) {
        if (used >= width) {
          rows.push({ text: current, from: start });
          current = "";
          start = at;
          used = 0;
        }
        place = { row: rows.length, col: used };
      }
      rows.push({ text: current, from: start });
      from += line.length + 1;
    }
    return { rows, ...place };
  }

  moveRow(width: number, delta: -1 | 1): boolean {
    const { rows, row, col } = this.rows(width);
    const target = rows[row + delta];
    if (!target) return false;
    let used = 0;
    let at = target.from;
    for (const cluster of clusters(target.text)) {
      if (used + cluster.width > col) break;
      used += cluster.width;
      at += cluster.text.length;
    }
    this.at = at;
    return true;
  }
}
