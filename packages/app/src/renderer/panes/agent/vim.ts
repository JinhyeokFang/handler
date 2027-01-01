export type VimMode = "normal" | "insert";

interface VimHost {
  textarea: HTMLTextAreaElement;
  setMode(mode: VimMode): void;
  changed(): void;
  submit(): void;
}

function lineStart(text: string, pos: number): number {
  return text.lastIndexOf("\n", pos - 1) + 1;
}

function lineEnd(text: string, pos: number): number {
  const end = text.indexOf("\n", pos);
  return end === -1 ? text.length : end;
}

function isWord(ch: string | undefined): boolean {
  return !!ch && /[\p{L}\p{N}_]/u.test(ch);
}

function nextWord(text: string, pos: number): number {
  let i = pos;
  if (isWord(text[i])) while (i < text.length && isWord(text[i])) i += 1;
  else if (i < text.length && !/\s/.test(text[i]!)) i += 1;
  while (i < text.length && /\s/.test(text[i]!)) i += 1;
  return i;
}

function wordEnd(text: string, pos: number): number {
  let i = pos + 1;
  while (i < text.length && /\s/.test(text[i]!)) i += 1;
  while (i + 1 < text.length && isWord(text[i + 1]) && isWord(text[i])) i += 1;
  return Math.min(i, Math.max(0, text.length - 1));
}

function prevWord(text: string, pos: number): number {
  let i = pos - 1;
  while (i > 0 && /\s/.test(text[i]!)) i -= 1;
  while (i > 0 && isWord(text[i - 1]) && isWord(text[i])) i -= 1;
  return Math.max(0, i);
}

export class VimController {
  mode: VimMode = "insert";
  private pending = "";
  private register = "";
  private registerLinewise = false;

  constructor(private host: VimHost) {}

  private get ta(): HTMLTextAreaElement {
    return this.host.textarea;
  }

  private setCursor(pos: number): void {
    const text = this.ta.value;
    const clamped = Math.max(0, Math.min(pos, text.length));
    this.ta.selectionStart = this.ta.selectionEnd = clamped;
  }

  setMode(mode: VimMode): void {
    this.mode = mode;
    this.pending = "";
    if (mode === "normal") {
      const pos = this.ta.selectionStart;
      if (pos > lineStart(this.ta.value, pos)) this.setCursor(pos - 1);
    }
    this.host.setMode(mode);
  }

  private replace(start: number, end: number, insert: string, cursor: number): void {
    this.ta.setRangeText(insert, start, end, "start");
    this.setCursor(cursor);
    this.host.changed();
  }

  private deleteRange(start: number, end: number, linewise = false): void {
    this.register = this.ta.value.slice(start, end);
    this.registerLinewise = linewise;
    this.replace(start, end, "", start);
  }

  private motion(key: string, pos: number): number | null {
    const text = this.ta.value;
    switch (key) {
      case "h":
        return Math.max(lineStart(text, pos), pos - 1);
      case "l":
        return Math.min(Math.max(lineStart(text, pos), lineEnd(text, pos) - 1), pos + 1);
      case "0":
        return lineStart(text, pos);
      case "^": {
        const start = lineStart(text, pos);
        const m = /^\s*/.exec(text.slice(start))!;
        return start + m[0].length;
      }
      case "$":
        return Math.max(lineStart(text, pos), lineEnd(text, pos) - 1);
      case "w":
        return nextWord(text, pos);
      case "b":
        return prevWord(text, pos);
      case "e":
        return wordEnd(text, pos);
      case "j": {
        const start = lineStart(text, pos);
        const end = lineEnd(text, pos);
        if (end >= text.length) return pos;
        const col = pos - start;
        const nextStart = end + 1;
        return Math.min(nextStart + col, lineEnd(text, nextStart));
      }
      case "k": {
        const start = lineStart(text, pos);
        if (start === 0) return pos;
        const prevStart = lineStart(text, start - 1);
        return Math.min(prevStart + (pos - start), start - 1);
      }
      case "G":
        return lineStart(text, text.length);
      default:
        return null;
    }
  }

  handle(event: KeyboardEvent): boolean {
    if (event.metaKey || event.altKey) return false;
    if (this.mode === "insert") {
      if (event.key === "Escape" || (event.ctrlKey && event.key === "[")) {
        this.setMode("normal");
        return true;
      }
      return false;
    }
    if (event.ctrlKey) return false;
    if (event.key === "Enter") {
      this.host.submit();
      return true;
    }
    if (event.key === "Escape") return false;
    if (event.key.length !== 1) return false;
    const key = event.key;
    const text = this.ta.value;
    const pos = this.ta.selectionStart;
    const seq = this.pending + key;
    if (this.pending === "r") {
      this.pending = "";
      if (pos < text.length) this.replace(pos, pos + 1, key, pos);
      return true;
    }
    if (seq === "gg") {
      this.pending = "";
      this.setCursor(0);
      return true;
    }
    if (seq === "dd" || seq === "cc" || seq === "yy") {
      this.pending = "";
      const start = lineStart(text, pos);
      let end = lineEnd(text, pos);
      if (seq === "yy") {
        this.register = text.slice(start, end) + "\n";
        this.registerLinewise = true;
        return true;
      }
      if (seq === "cc") {
        this.deleteRange(start, end, true);
        this.setMode("insert");
        return true;
      }
      if (end < text.length) end += 1;
      else if (start > 0) {
        this.deleteRange(start - 1, end, true);
        return true;
      }
      this.deleteRange(start, end, true);
      return true;
    }
    if (this.pending === "d" || this.pending === "c" || this.pending === "y") {
      const op = this.pending;
      this.pending = "";
      let target = this.motion(key, pos);
      if (target === null) return true;
      if (key === "e" || key === "$") target += 1;
      if (op === "c" && key === "w") target = Math.min(wordEnd(text, pos) + 1, text.length);
      const start = Math.min(pos, target);
      const end = Math.max(pos, target);
      if (op === "y") {
        this.register = text.slice(start, end);
        this.registerLinewise = false;
        return true;
      }
      this.deleteRange(start, end);
      if (op === "c") this.setMode("insert");
      return true;
    }
    if ("dcygr".includes(key) && !this.pending) {
      this.pending = key;
      return true;
    }
    this.pending = "";
    const target = this.motion(key, pos);
    if (target !== null) {
      this.setCursor(target);
      return true;
    }
    switch (key) {
      case "i":
        this.setMode("insert");
        return true;
      case "a":
        this.setCursor(Math.min(pos + 1, lineEnd(text, pos)));
        this.setMode("insert");
        return true;
      case "I":
        this.setCursor(lineStart(text, pos));
        this.setMode("insert");
        return true;
      case "A":
        this.setCursor(lineEnd(text, pos));
        this.setMode("insert");
        return true;
      case "o": {
        const end = lineEnd(text, pos);
        this.replace(end, end, "\n", end + 1);
        this.setMode("insert");
        return true;
      }
      case "O": {
        const start = lineStart(text, pos);
        this.replace(start, start, "\n", start);
        this.setMode("insert");
        return true;
      }
      case "x":
        if (pos < lineEnd(text, pos)) this.deleteRange(pos, pos + 1);
        return true;
      case "D":
        this.deleteRange(pos, lineEnd(text, pos));
        return true;
      case "C":
        this.deleteRange(pos, lineEnd(text, pos));
        this.setMode("insert");
        return true;
      case "J": {
        const end = lineEnd(text, pos);
        if (end < text.length) this.replace(end, end + 1, " ", end);
        return true;
      }
      case "p":
      case "P": {
        if (!this.register) return true;
        if (this.registerLinewise) {
          const at = key === "p" ? Math.min(lineEnd(text, pos) + 1, text.length) : lineStart(text, pos);
          const insert = at === text.length && !text.endsWith("\n") && key === "p" ? `\n${this.register.replace(/\n$/, "")}` : this.register;
          this.replace(at, at, insert, at === text.length && key === "p" ? at + 1 : at);
        } else {
          const at = key === "p" ? Math.min(pos + 1, text.length) : pos;
          this.replace(at, at, this.register, at + this.register.length - 1);
        }
        return true;
      }
      case "u":
        document.execCommand("undo");
        this.host.changed();
        return true;
      default:
        return true;
    }
  }
}
