import { pathIn } from "@handler/shared/talk/home";
import { tr } from "@handler/shared/i18n";
import { prefs } from "../prefs.js";
import { promptDialog } from "../layers.js";
import { el } from "../kit/call.js";
import { createFindBar, type FindBar, type Replacement } from "../kit/find-bar.js";
import { escapeHtml, highlightLines, languageFor } from "../kit/render.js";
import { keepUndo, takeUndo, type KeptUndo } from "../kit/undo.js";

const LINE_PX = 20;
const BLOCK_LINES = 100;
const VAST_LINES = 1000;
const HIGHLIGHT_LIMIT = 200_000;
const TINT_MS = 150;
const QUICK_TINT_MS = 4;
const DRAFT_MS = 300;
const DRAFT_KEY = "handler.fileDraft";
const COMMENTS: Record<string, [string, string]> = {
  bash: ["#", ""],
  python: ["#", ""],
  ruby: ["#", ""],
  yaml: ["#", ""],
  ini: ["#", ""],
  makefile: ["#", ""],
  dockerfile: ["#", ""],
  sql: ["--", ""],
  lua: ["--", ""],
  css: ["/*", "*/"],
  xml: ["<!--", "-->"],
  markdown: ["<!--", "-->"],
};
const HASH_FILES = /(^|\/)\.[^/]+$|\.(env|conf|properties)$/i;

export interface FileDraft {
  base: string;
  text: string;
}

export interface FileEditor {
  readonly element: HTMLElement;
  readonly finder: FindBar;
  text(): string;
  setText(text: string): void;
  line(): number;
  focus(line?: number | null): void;
  caret(): Caret;
  setCaret(caret: Caret): void;
  undo(): KeptUndo | null;
  setUndo(kept: KeptUndo | null | undefined): void;
  close(): void;
}

export interface FocusedEditor {
  selected(): string;
  selectAll(): void;
  undo(): void;
  redo(): void;
}

interface Spot {
  line: number;
  at: number;
}

type Pick = [anchor: Spot, focus: Spot];
export type Caret = Pick;

interface Block {
  element: HTMLElement;
  count: number;
}

interface Edit {
  from: Spot;
  removed: string;
  inserted: string;
}

interface Step {
  kind: "type" | "erase" | "other";
  edits: Edit[];
  before: Pick;
  after: Pick;
}

const editors = new WeakMap<Element, FocusedEditor>();

export function focusedEditor(): FocusedEditor | null {
  return (document.activeElement && editors.get(document.activeElement)) ?? null;
}

export function readFileDraft(path: string): FileDraft | null {
  try {
    return JSON.parse(prefs.getItem(`${DRAFT_KEY} ${path}`) || "null") as FileDraft | null;
  } catch {
    return null;
  }
}

export function writeFileDraft(path: string, draft: FileDraft | null): void {
  const key = `${DRAFT_KEY} ${path}`;
  const value = draft ? JSON.stringify(draft) : "";
  if ((prefs.getItem(key) ?? "") !== value) prefs.setItem(key, value);
}

export function draftedFiles(folder: string): Set<string> {
  const start = `${DRAFT_KEY} ${pathIn(folder, "")}`;
  return new Set(prefs.keys(start).map((key) => key.slice(start.length)));
}

export function moveFileDrafts(from: string, to: string | null): void {
  for (const key of [`${DRAFT_KEY} ${from}`, ...prefs.keys(`${DRAFT_KEY} ${from}/`)]) {
    const path = key.slice(DRAFT_KEY.length + 1);
    const draft = readFileDraft(path);
    if (!draft) continue;
    if (to !== null) writeFileDraft(to + path.slice(from.length), draft);
    writeFileDraft(path, null);
  }
}

function indentUnit(lines: string[]): string {
  let least = 0;
  for (const line of lines) {
    if (line.startsWith("\t")) return "\t";
    let width = 0;
    while (line.charCodeAt(width) === 32) width += 1;
    if (width > 1 && width < line.length && line.charCodeAt(width) !== 9 && (!least || width < least)) least = width;
  }
  return " ".repeat(least ? Math.min(4, least) : 2);
}

export function carried(before: string, after: string, at: number): number {
  const most = Math.min(before.length, after.length);
  let head = 0;
  while (head < most && before[head] === after[head]) head += 1;
  if (at <= head) return at;
  let tail = 0;
  while (tail < most - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return at >= before.length - tail ? at + after.length - before.length : head;
}

function columns(line: string): number {
  let width = 0;
  for (let at = 0; at < line.length; at += 1) {
    const code = line.charCodeAt(at);
    width += code === 9 ? 4 : code > 0x2e7f ? 2 : 1;
  }
  return width;
}

const same = (one: Spot, other: Spot) => one.line === other.line && one.at === other.at;
const ordered = ([anchor, focus]: Pick): Pick => (focus.line < anchor.line || (focus.line === anchor.line && focus.at < anchor.at) ? [focus, anchor] : [anchor, focus]);

function endOf(from: Spot, text: string): Spot {
  const parts = text.split("\n");
  const last = parts.at(-1)!.length;
  return parts.length === 1 ? { line: from.line, at: from.at + last } : { line: from.line + parts.length - 1, at: last };
}

export function createFileEditor(path: string, initial: string, hooks: { changed(text: string): void; save(): void; leave(): void; findable?: boolean }, locked = false): FileEditor {
  const element = el("div", "hx-editor");
  const body = el("div", "hx-editor-body");
  const numbers = el("div", "hx-editor-lines");
  const paper = el("div", "hx-editor-paper");
  const mark = el("div", "hx-editor-mark");
  const wide = el("div", "hx-editor-wide");
  const area = el("div", "hx-editor-area");
  area.contentEditable = locked ? "false" : "plaintext-only";
  area.tabIndex = 0;
  area.spellcheck = false;
  area.setAttribute("role", "textbox");
  area.setAttribute("aria-multiline", "true");
  area.setAttribute("aria-readonly", String(locked));
  area.setAttribute("aria-label", path);
  area.setAttribute("autocapitalize", "off");
  area.setAttribute("autocorrect", "off");
  paper.append(mark, wide, area);
  body.append(numbers, paper);
  element.append(body);

  const tinted = languageFor(path) !== null;
  const painted = new WeakMap<Element, string>();
  const probe = document.createRange();
  let lines = [""];
  let blocks: Block[] = [];
  let size = 0;
  let whole: string | null = null;
  let widest = 0;
  let narrowed = false;
  let numbered = 0;
  let plain = true;
  let tintCost = 0;
  let tintTimer = 0;
  let changedTimer = 0;
  let picked: Pick = [{ line: 0, at: 0 }, { line: 0, at: 0 }];
  let composing: { line: number; before: string; picked: Pick } | null = null;
  let killed = "";
  let near: HTMLElement[] = [];
  let vast = false;
  let done: Step[] = [];
  let undone: Step[] = [];

  const value = () => (whole ??= lines.join("\n"));
  const lastSpot = (): Spot => ({ line: lines.length - 1, at: lines.at(-1)!.length });
  const slice = (from: Spot, to: Spot) =>
    from.line === to.line ? lines[from.line]!.slice(from.at, to.at) : [lines[from.line]!.slice(from.at), ...lines.slice(from.line + 1, to.line), lines[to.line]!.slice(0, to.at)].join("\n");

  function flat(spot: Spot): number {
    let at = spot.at;
    for (let line = 0; line < spot.line; line += 1) at += lines[line]!.length + 1;
    return at;
  }

  function spotAt(at: number): Spot {
    let left = at;
    for (let line = 0; line < lines.length; line += 1) {
      if (left <= lines[line]!.length) return { line, at: left };
      left -= lines[line]!.length + 1;
    }
    return lastSpot();
  }

  function newRow(text: string, html = escapeHtml(text)): HTMLElement {
    const row = el("div", "hx-editor-line");
    row.innerHTML = text ? html : "<br>";
    painted.set(row, html);
    return row;
  }

  function newBlock(rows: Element[]): Block {
    const block = { element: el("div", "hx-editor-block"), count: 0 };
    block.element.append(...rows);
    resize(block, rows.length);
    return block;
  }

  function resize(block: Block, count: number): void {
    block.count = count;
    block.element.style.height = `${count * LINE_PX}px`;
  }

  const chunks = (rows: Element[]) => Array.from({ length: Math.ceil(rows.length / BLOCK_LINES) }, (_, index) => newBlock(rows.slice(index * BLOCK_LINES, (index + 1) * BLOCK_LINES)));

  function placeOfRow(line: number): { index: number; at: number } {
    let index = 0;
    let at = line;
    while (at >= blocks[index]!.count) at -= blocks[index++]!.count;
    return { index, at };
  }

  function rowAt(line: number): HTMLElement {
    const { index, at } = placeOfRow(line);
    return blocks[index]!.element.children[at] as HTMLElement;
  }

  function placeOf(spot: Spot): [Node, number] {
    const row = rowAt(spot.line);
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let left = spot.at;
    let node = walker.nextNode() as Text | null;
    while (node) {
      if (left <= node.length) return [node, left];
      left -= node.length;
      node = walker.nextNode() as Text | null;
    }
    return [row, 0];
  }

  function spotOf(node: Node, offset: number): Spot {
    if (node === area) return offset < blocks.length ? spotOf(blocks[offset]!.element, 0) : lastSpot();
    const inner = node instanceof Element ? node : node.parentElement!;
    const row = inner.closest(".hx-editor-line");
    const host = row?.parentElement ?? inner;
    let line = 0;
    for (const block of blocks) {
      if (block.element === host) break;
      line += block.count;
    }
    if (!row) {
      const count = host.childNodes.length;
      return offset < count ? { line: line + offset, at: 0 } : { line: line + count - 1, at: lines[line + count - 1]!.length };
    }
    line += Array.prototype.indexOf.call(host.children, row);
    probe.setStart(row, 0);
    probe.setEnd(node, offset);
    return { line, at: Math.min(probe.toString().length, lines[line]!.length) };
  }

  const isActive = () => document.activeElement === area;

  function current(): Pick {
    const selection = getSelection();
    if (selection?.anchorNode && selection.focusNode && area.contains(selection.anchorNode) && area.contains(selection.focusNode))
      picked = [spotOf(selection.anchorNode, selection.anchorOffset), spotOf(selection.focusNode, selection.focusOffset)];
    thin(isVast(picked));
    wake();
    return picked;
  }

  function thin(on: boolean): void {
    if (vast === on) return;
    vast = on;
    area.classList.toggle("vast", on);
  }

  const isVast = ([anchor, focus]: Pick) => Math.abs(anchor.line - focus.line) > VAST_LINES;

  function wake(): void {
    const wanted = new Set<number>();
    const around = (from: number, to = from) => {
      for (let index = placeOfRow(from).index - 1, last = placeOfRow(to).index + 1; index <= last; index += 1) wanted.add(index);
    };
    around(picked[1].line);
    if (vast) {
      around(picked[0].line);
      const seen = (px: number) => Math.min(lines.length - 1, Math.floor(px / LINE_PX));
      around(seen(element.scrollTop), seen(element.scrollTop + element.clientHeight));
    }
    const next = [...wanted].flatMap((index) => blocks[index]?.element ?? []);
    if (next.length === near.length && next.every((block, at) => block === near[at])) return;
    near.forEach((block) => block.classList.remove("near"));
    next.forEach((block) => block.classList.add("near"));
    near = next;
  }

  function choose(next: Pick): void {
    picked = next;
    if (isVast(next)) thin(true);
    wake();
    if (isActive()) getSelection()!.setBaseAndExtent(...placeOf(next[0]), ...placeOf(next[1]));
    if (!isVast(next)) thin(false);
    paintMark();
  }

  function paintMark(): void {
    mark.style.top = `${ordered(picked)[0].line * LINE_PX}px`;
  }

  function show(): void {
    const spot = picked[1];
    const box = element.getBoundingClientRect();
    const top = paper.getBoundingClientRect().top - box.top + element.scrollTop + spot.line * LINE_PX;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + LINE_PX > element.scrollTop + element.clientHeight) element.scrollTop = top + LINE_PX - element.clientHeight;
    if (element.scrollWidth <= element.clientWidth) return;
    const [node, at] = placeOf(spot);
    probe.setStart(node, at);
    probe.collapse(true);
    const left = (spot.at ? probe : paper).getBoundingClientRect().left - box.left - numbers.offsetWidth;
    const room = element.clientWidth - numbers.offsetWidth;
    if (left < 0) element.scrollLeft += left - LINE_PX;
    else if (left > room - LINE_PX) element.scrollLeft += left - room + LINE_PX * 2;
  }

  function paintNumbers(): void {
    if (numbered === lines.length) return;
    const first = Math.floor(Math.max(0, Math.min(numbered, lines.length) - 1) / BLOCK_LINES);
    const count = Math.ceil(lines.length / BLOCK_LINES);
    while (numbers.childElementCount > count) numbers.lastElementChild!.remove();
    for (let index = first; index < count; index += 1) {
      const start = index * BLOCK_LINES;
      const length = Math.min(BLOCK_LINES, lines.length - start);
      const block = (numbers.children[index] as HTMLElement | undefined) ?? numbers.appendChild(el("div", "hx-editor-block"));
      block.textContent = Array.from({ length }, (_, at) => start + at + 1).join("\n");
      block.style.height = `${length * LINE_PX}px`;
    }
    numbered = lines.length;
    numbers.style.width = `calc(${Math.max(4, String(numbered).length)}ch + 17px)`;
  }

  function widen(texts: string[]): void {
    for (const text of texts) {
      if (text.length * 2 <= widest && !text.includes("\t")) continue;
      const width = columns(text);
      if (width <= widest) continue;
      widest = width;
      wide.textContent = text;
    }
  }

  function settle(row: HTMLElement, text: string): void {
    painted.delete(row);
    if (!text) return row.replaceChildren(el("br"));
    row.querySelectorAll("br").forEach((node) => node.remove());
    if (row.textContent !== text) row.textContent = text;
  }

  function removeRows(from: number, count: number): void {
    let { index, at } = placeOfRow(from);
    let left = count;
    while (left > 0) {
      const block = blocks[index]!;
      const here = Math.min(left, block.count - at);
      if (here === block.count) {
        block.element.remove();
        blocks.splice(index, 1);
      } else {
        for (let step = 0; step < here; step += 1) block.element.children[at]!.remove();
        resize(block, block.count - here);
        index += 1;
      }
      left -= here;
      at = 0;
    }
  }

  function addRows(after: number, rows: HTMLElement[]): void {
    const { index, at } = placeOfRow(after);
    const block = blocks[index]!;
    if (block.count + rows.length <= BLOCK_LINES * 2) {
      block.element.children[at]!.after(...rows);
      return resize(block, block.count + rows.length);
    }
    const rest = [...block.element.children].slice(at + 1);
    const added = chunks([...rows, ...rest]);
    resize(block, at + 1);
    const nodes = added.map((one) => one.element);
    block.element.after(...nodes);
    blocks = [...blocks.slice(0, index + 1), ...added, ...blocks.slice(index + 1)];
  }

  function apply(from: Spot, to: Spot, text: string): Spot {
    const parts = text.split("\n");
    const end = endOf(from, text);
    const row = rowAt(from.line);
    const gone = lines.slice(from.line, to.line + 1);
    const tail = lines[to.line]!.slice(to.at);
    const first = lines[from.line]!.slice(0, from.at) + parts[0]!;
    const [node, at] = placeOf(from);
    size += text.length - gone.reduce((sum, line) => sum + line.length + 1, 0) + from.at + tail.length + 1;
    whole = null;
    narrowed ||= gone.some((line) => line === wide.textContent);
    if (from.line === to.line && parts.length === 1) {
      const next = first + tail;
      if (node instanceof Text && at + to.at - from.at <= node.length) node.replaceData(at, to.at - from.at, text);
      else {
        probe.setStart(node, at);
        probe.setEnd(...placeOf(to));
        probe.deleteContents();
        if (node instanceof Text) node.insertData(at, text);
        else row.append(text);
      }
      lines[from.line] = next;
      settle(row, next);
      widen([next]);
    } else {
      const last = rowAt(to.line);
      probe.setStart(...placeOf(to));
      probe.setEnd(last, last.childNodes.length);
      const rest = probe.extractContents();
      probe.setStart(node, at);
      probe.setEnd(row, row.childNodes.length);
      probe.deleteContents();
      row.append(parts[0]!);
      if (to.line > from.line) removeRows(from.line + 1, to.line - from.line);
      const added = parts.slice(1);
      const next = added.length ? [first, ...added.slice(0, -1), added.at(-1)! + tail] : [first + tail];
      if (added.length) {
        const html = plain || size > HIGHLIGHT_LIMIT ? null : highlightLines(added.join("\n"), path);
        const rows = added.map((line, index) => newRow(line, html?.[index]));
        rows.at(-1)!.append(rest);
        lines = [...lines.slice(0, from.line), ...next, ...lines.slice(to.line + 1)];
        addRows(from.line, rows);
        settle(rows.at(-1)!, next.at(-1)!);
      } else {
        lines = [...lines.slice(0, from.line), ...next, ...lines.slice(to.line + 1)];
        row.append(rest);
      }
      settle(row, next[0]!);
      widen(next);
      paintNumbers();
    }
    return end;
  }

  function tint(): void {
    tintTimer = 0;
    const began = performance.now();
    if (narrowed) {
      narrowed = false;
      widest = 0;
      wide.textContent = "";
      widen(lines);
    }
    const now = !tinted || size > HIGHLIGHT_LIMIT;
    if (now && plain) return;
    plain = now;
    const html = plain ? lines.map(escapeHtml) : highlightLines(value(), path);
    const held = isActive() && !composing ? ordered(current()) : null;
    let moved = false;
    let line = 0;
    for (const block of blocks)
      for (let row = block.element.firstElementChild; row; row = row.nextElementSibling, line += 1) {
        if (painted.get(row) === html[line] || line === composing?.line) continue;
        if (lines[line]) row.innerHTML = html[line]!;
        painted.set(row, html[line]!);
        moved ||= held !== null && (line === held[0].line || line === held[1].line);
      }
    if (moved) choose(picked);
    finder.refresh();
    tintCost = performance.now() - began;
  }

  function touch(): void {
    finder.refresh();
    window.clearTimeout(tintTimer);
    tintTimer = window.setTimeout(tint, tintCost < QUICK_TINT_MS ? 0 : TINT_MS);
    window.clearTimeout(changedTimer);
    changedTimer = window.setTimeout(() => hooks.changed(value()), DRAFT_MS);
  }

  function record(kind: Step["kind"], edit: Edit, before: Pick, after: Pick): void {
    const last = done.at(-1);
    const single = !edit.removed.includes("\n") && !edit.inserted.includes("\n");
    const follows = last?.kind === kind && undone.length === 0 && single;
    if (follows && kind === "type" && !edit.removed && same(last.after[1], edit.from)) {
      last.edits.push(edit);
      last.after = after;
    } else if (follows && kind === "erase" && (same(last.after[1], endOf(edit.from, edit.removed)) || same(last.after[1], edit.from))) {
      last.edits.push(edit);
      last.after = after;
    } else done.push({ kind: edit.inserted.includes("\n") ? "other" : kind, edits: [edit], before, after });
    undone = [];
  }

  function replace(from: Spot, to: Spot, text: string, kind: Step["kind"] = "other", after?: Pick, before = current()): void {
    const removed = slice(from, to);
    if (!removed && !text) return;
    const end = apply(from, to, text);
    const next: Pick = after ?? [end, end];
    record(kind, { from, removed, inserted: text }, before, next);
    choose(next);
    show();
    touch();
  }

  function travel(back: boolean): void {
    if (locked || composing) return;
    const step = (back ? done : undone).pop();
    if (!step) return;
    (back ? undone : done).push(step);
    for (const { from, removed, inserted } of back ? [...step.edits].reverse() : step.edits) apply(from, endOf(from, back ? inserted : removed), back ? removed : inserted);
    choose(back ? step.before : step.after);
    show();
    touch();
  }

  const insert = (text: string, kind?: Step["kind"]) => {
    const [from, to] = ordered(current());
    replace(from, to, text, kind);
  };
  const newline = () => {
    const [from] = ordered(current());
    insert(`\n${/^[ \t]*/.exec(lines[from.line]!.slice(0, from.at))![0]}`);
  };
  const selected = () => slice(...ordered(current()));
  const selectAll = () => choose([{ line: 0, at: 0 }, lastSpot()]);

  function shiftLines(back: boolean): void {
    const unit = indentUnit(lines);
    const [from, to] = ordered(current());
    if (!back && from.line === to.line) return insert(unit);
    const last = to.line > from.line && to.at === 0 ? to.line - 1 : to.line;
    const strip = unit === "\t" ? /^(\t| {1,4})/ : new RegExp(`^(\\t| {1,${unit.length}})`);
    const before = lines.slice(from.line, last + 1);
    const after = before.map((line) => (back ? line.replace(strip, "") : line ? unit + line : line));
    if (after.every((line, index) => line === before[index])) return;
    const caret = { line: from.line, at: Math.max(0, from.at + after[0]!.length - before[0]!.length) };
    replace({ line: from.line, at: 0 }, { line: last, at: before.at(-1)!.length }, after.join("\n"), "other", last > from.line ? [{ line: from.line, at: 0 }, { line: last, at: after.at(-1)!.length }] : [caret, caret]);
  }

  function pickedLines(): { from: number; to: number; texts: string[] } {
    const [from, to] = ordered(current());
    const last = to.line > from.line && to.at === 0 ? to.line - 1 : to.line;
    return { from: from.line, to: last, texts: lines.slice(from.line, last + 1) };
  }

  const shifted = (by: number): Pick => picked.map((spot) => ({ line: spot.line + by, at: spot.at })) as Pick;

  function moveLines(by: -1 | 1): void {
    const { from, to, texts } = pickedLines();
    const beside = lines[by < 0 ? from - 1 : to + 1];
    if (beside === undefined) return;
    const after = shifted(by).map((spot) => (spot.line < lines.length ? spot : { line: lines.length - 1, at: texts.at(-1)!.length })) as Pick;
    if (by < 0) replace({ line: from - 1, at: 0 }, { line: to, at: texts.at(-1)!.length }, [...texts, beside].join("\n"), "other", after);
    else replace({ line: from, at: 0 }, { line: to + 1, at: beside.length }, [beside, ...texts].join("\n"), "other", after);
  }

  function copyLines(by: -1 | 1): void {
    const { to, texts } = pickedLines();
    const end = { line: to, at: texts.at(-1)!.length };
    replace(end, end, `\n${texts.join("\n")}`, "other", by > 0 ? shifted(texts.length) : shifted(0));
  }

  function dropLines(): void {
    const { from, to, texts } = pickedLines();
    const column = picked[1].at;
    const start = to + 1 < lines.length || from === 0 ? { line: from, at: 0 } : { line: from - 1, at: lines[from - 1]!.length };
    const end = to + 1 < lines.length ? { line: to + 1, at: 0 } : { line: to, at: texts.at(-1)!.length };
    const line = to + 1 < lines.length ? from : Math.max(0, from - 1);
    const left = to + 1 < lines.length ? lines[to + 1]! : from > 0 ? lines[from - 1]! : "";
    const caret = { line, at: Math.min(column, left.length) };
    replace(start, end, "", "other", [caret, caret]);
  }

  function toggleComment(): void {
    const { from, to, texts } = pickedLines();
    const [open, close] = COMMENTS[languageFor(path) ?? (HASH_FILES.test(path) ? "bash" : "")] ?? ["//", ""];
    const filled = texts.filter((line) => line.trim());
    if (filled.length === 0) return;
    const marked = filled.every((line) => line.trimStart().startsWith(open));
    const margin = Math.min(...filled.map((line) => line.length - line.trimStart().length));
    const after = texts.map((line) => {
      if (!line.trim()) return line;
      if (!marked) return `${line.slice(0, margin)}${open} ${line.slice(margin)}${close && ` ${close}`}`;
      const at = line.indexOf(open);
      const bare = line.slice(0, at) + line.slice(at + open.length).replace(/^ /, "");
      const tail = bare.trimEnd();
      return close && tail.endsWith(close) ? tail.slice(0, -close.length).replace(/ $/, "") : bare;
    });
    const spots = picked.map((spot) => {
      const line = after[spot.line - from];
      return line === undefined || spot.at === 0 ? spot : { line: spot.line, at: Math.max(0, Math.min(line.length, spot.at + (marked ? -1 : 1) * (open.length + 1))) };
    }) as Pick;
    replace({ line: from, at: 0 }, { line: to, at: texts.at(-1)!.length }, after.join("\n"), "other", spots);
  }

  function askLine(): void {
    promptDialog(tr("side.go_to_line"), "", (value) => focus(Number(/\d+/.exec(value)?.[0] ?? 0) || null), { submitLabel: tr("side.go"), placeholder: tr("side.n1_to", { count: lines.length }) });
  }

  function erase(type: string): void {
    const before = current();
    let [from, to] = ordered(before);
    const back = type.endsWith("Backward");
    if (same(from, to) && (back || type.endsWith("Forward"))) {
      const word = type.startsWith("deleteWord");
      if (!word && back && from.at === 0) from = from.line > 0 ? { line: from.line - 1, at: lines[from.line - 1]!.length } : from;
      else if (!word && !back && to.at === lines[to.line]!.length) to = to.line < lines.length - 1 ? { line: to.line + 1, at: 0 } : to;
      else {
        getSelection()!.modify("extend", back ? "backward" : "forward", word ? "word" : type.includes("Line") ? "lineboundary" : "character");
        [from, to] = ordered(current());
        picked = before;
      }
    }
    if (type.endsWith("LineForward")) killed = slice(from, to);
    replace(from, to, "", "erase", undefined, before);
  }

  function sync(): void {
    const line = composing?.line ?? current()[1].line;
    const next = rowAt(line).textContent!;
    if (next === lines[line]) return;
    size += next.length - lines[line]!.length;
    narrowed ||= lines[line] === wide.textContent;
    whole = null;
    lines[line] = next;
    painted.delete(rowAt(line));
    widen([next]);
    current();
    paintMark();
    touch();
  }

  const dropPicked = () => {
    if (!same(...current())) insert("", "type");
  };

  area.addEventListener("beforeinput", (event) => {
    const type = event.inputType;
    if (composing || type === "insertCompositionText") return;
    event.preventDefault();
    if (locked || type.startsWith("history") || type.startsWith("format")) return;
    if (type === "insertLineBreak" || type === "insertParagraph") return newline();
    if (type.startsWith("delete")) return erase(type);
    const range = event.getTargetRanges()[0];
    const [from, to] = range ? ordered([spotOf(range.startContainer, range.startOffset), spotOf(range.endContainer, range.endOffset)]) : ordered(current());
    const text = (event.data ?? event.dataTransfer?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n");
    if (text) replace(from, to, text, type === "insertText" ? "type" : "other");
  });
  area.addEventListener("compositionstart", () => {
    if (locked) return;
    dropPicked();
    const [, focus] = current();
    composing = { line: focus.line, before: lines[focus.line]!, picked };
  });
  area.addEventListener("input", sync);
  area.addEventListener("compositionend", () => {
    if (!composing) return;
    sync();
    const { line, before, picked: start } = composing;
    composing = null;
    const now = lines[line]!;
    if (now === before) return;
    const most = Math.min(before.length, now.length);
    let head = 0;
    while (head < most && head < start[1].at && before[head] === now[head]) head += 1;
    let tail = 0;
    while (tail < most - head && before[before.length - 1 - tail] === now[now.length - 1 - tail]) tail += 1;
    record("type", { from: { line, at: head }, removed: before.slice(head, before.length - tail), inserted: now.slice(head, now.length - tail) }, start, current());
    show();
    touch();
  });

  area.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const bare = !event.metaKey && !event.ctrlKey && !event.altKey;
    const command = event.metaKey && !event.ctrlKey && !event.altKey;
    if (command && !event.shiftKey && event.code === "KeyA") selectAll();
    else if (event.key === "Escape") hooks.leave();
    else if (command && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      const edge = event.key === "ArrowUp" ? { line: 0, at: 0 } : lastSpot();
      choose([event.shiftKey ? current()[0] : edge, edge]);
      show();
    } else if (hooks.findable && event.metaKey && !event.ctrlKey && !event.shiftKey && event.code === "KeyF") finder.open(event.altKey);
    else if (event.ctrlKey && !event.metaKey && !event.altKey && event.code === "KeyG") askLine();
    else if (locked) return;
    else if (event.keyCode === 229) {
      if (bare && [...event.key].length === 1) dropPicked();
      return;
    } else if (command && !event.shiftKey && event.code === "KeyS") hooks.save();
    else if (command && event.code === "KeyZ") travel(!event.shiftKey);
    else if (command && !event.shiftKey && event.code === "Slash") toggleComment();
    else if (command && event.shiftKey && event.code === "KeyK") dropLines();
    else if (event.altKey && !event.metaKey && !event.ctrlKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) (event.shiftKey ? copyLines : moveLines)(event.key === "ArrowUp" ? -1 : 1);
    else if (event.key === "Tab" && bare) shiftLines(event.shiftKey);
    else if (event.key === "Enter" && bare) newline();
    else if (event.ctrlKey && !event.metaKey && !event.altKey && event.code === "KeyY" && killed) insert(killed);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  for (const type of ["copy", "cut"] as const)
    area.addEventListener(type, (event) => {
      event.preventDefault();
      const text = selected();
      if (!text) return;
      event.clipboardData!.setData("text/plain", text);
      if (type === "cut" && !locked) insert("");
    });
  area.addEventListener("paste", (event) => {
    event.preventDefault();
    const text = event.clipboardData!.getData("text/plain").replace(/\r\n?/g, "\n");
    if (text && !locked) insert(text);
  });
  area.addEventListener("dragstart", (event) => event.preventDefault());

  element.addEventListener("scroll", () => vast && wake(), { passive: true });

  const follow = () => {
    if (!area.isConnected || !isActive()) return document.removeEventListener("selectionchange", follow);
    if (composing) return;
    current();
    const selection = getSelection()!;
    if (selection.isCollapsed && (selection.focusNode === area || selection.focusNode?.parentNode === area)) return choose(picked);
    paintMark();
  };
  area.addEventListener("focus", () => document.addEventListener("selectionchange", follow));

  let hits: [number, number][] = [];
  const rangeOf = ([from, to]: [number, number]) => {
    const range = document.createRange();
    range.setStart(...placeOf(spotAt(from)));
    range.setEnd(...placeOf(spotAt(to)));
    return range;
  };
  const finder = createFindBar(
    {
      scroller: element,
      search(pattern) {
        hits = [...value().matchAll(pattern)].flatMap((match) => (match[0] ? [[match.index, match.index + match[0].length] as [number, number]] : []));
        return hits.length;
      },
      nearest() {
        const at = flat(ordered(picked)[0]);
        return Math.max(0, hits.findIndex(([from]) => from >= at));
      },
      show(index) {
        const [from, to] = hits[index]!;
        choose([spotAt(from), spotAt(to)]);
        const top = picked[0].line * LINE_PX;
        if (top < element.scrollTop + LINE_PX * 4 || top + LINE_PX * 2 > element.scrollTop + element.clientHeight) element.scrollTop = Math.max(0, top - element.clientHeight / 3);
        show();
      },
      ranges(now) {
        const seen = (px: number) => flat({ line: Math.max(0, Math.min(lines.length, Math.floor(px / LINE_PX))), at: 0 });
        const top = seen(element.scrollTop - LINE_PX);
        const bottom = seen(element.scrollTop + element.clientHeight + LINE_PX * 2);
        return { all: hits.filter(([from, to]) => to >= top && from <= bottom).map(rangeOf), now: hits[now] ? rangeOf(hits[now]) : null };
      },
      picked: selected,
      leave: () => focus(),
      ...(locked
        ? {}
        : {
            replace(index: number, text: Replacement) {
              const [from, to] = hits[index]!;
              replace(spotAt(from), spotAt(to), text(value(), from, to));
            },
            replaceAll(text: Replacement) {
              const all = value();
              const first = hits[0]![0];
              let at = first;
              let out = "";
              for (const [from, to] of hits) {
                out += all.slice(at, from) + text(all, from, to);
                at = to;
              }
              replace(spotAt(first), spotAt(at), out);
            },
          }),
    },
    () => element.parentElement,
  );

  editors.set(area, { selected, selectAll, undo: () => travel(true), redo: () => travel(false) });

  const setText = (text: string) => {
    if (text === value()) return;
    const before = value();
    const top = Math.floor(element.scrollTop / LINE_PX);
    const first = top < lines.length ? { line: top, at: 0 } : lastSpot();
    const [anchor, focus, seen] = [...current(), first].map((spot) => carried(before, text, flat(spot)));
    const next = text.split("\n");
    const most = Math.min(lines.length, next.length) - 1;
    let head = 0;
    while (head < most && lines[head] === next[head]) head += 1;
    let tail = 0;
    while (tail < most - head && lines[lines.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1;
    const last = lines.length - 1 - tail;
    composing = null;
    apply({ line: head, at: 0 }, { line: last, at: lines[last]!.length }, next.slice(head, next.length - tail).join("\n"));
    done = [];
    undone = [];
    tint();
    finder.refresh();
    choose([spotAt(anchor!), spotAt(focus!)]);
    if (top > 0) element.scrollTop += (spotAt(seen!).line - top) * LINE_PX;
  };

  lines = initial.split("\n");
  size = initial.length;
  whole = initial;
  plain = !tinted || size > HIGHLIGHT_LIMIT;
  const began = performance.now();
  const html = plain ? lines.map(escapeHtml) : highlightLines(initial, path);
  tintCost = performance.now() - began;
  blocks = chunks(lines.map((line, index) => newRow(line, html[index])));
  area.append(...blocks.map((block) => block.element));
  widen(lines);
  paintNumbers();

  function focus(target: number | null = null): void {
    area.focus({ preventScroll: true });
    if (!target) return choose(picked);
    const spot = { line: Math.min(target, lines.length) - 1, at: 0 };
    choose([spot, spot]);
    element.scrollTop = Math.max(0, (target - 1) * LINE_PX - element.clientHeight / 3);
  }

  return {
    element,
    finder,
    text() {
      window.clearTimeout(changedTimer);
      return value();
    },
    setText,
    line: () => ordered(current())[0].line + 1,
    focus,
    caret: current,
    setCaret: (caret) => choose(caret.map(({ line, at }) => (line < lines.length ? { line, at: Math.min(at, lines[line]!.length) } : lastSpot())) as Pick),
    undo: () => (composing ? null : keepUndo("lines", value(), done, undone)),
    setUndo(kept) {
      const steps = takeUndo<Step>("lines", value(), kept);
      if (steps) ({ past: done, future: undone } = steps);
    },
    close() {
      window.clearTimeout(changedTimer);
      window.clearTimeout(tintTimer);
      finder.dispose();
    },
  };
}
