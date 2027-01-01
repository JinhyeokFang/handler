import { tr } from "@handler/shared/i18n";
import type { FindTarget } from "./kit/find-bar.js";
import { keepUndo, takeUndo, type KeptUndo } from "./kit/undo.js";
import { bridge } from "./bridge.js";
import { h } from "./layers.js";
import { eolOf, partsOf, plainText, readText, sourceOffset, withEndings, type Part } from "./live-blocks.js";
import "./live-document.css";
import { createLinkFinder } from "./live-link.js";
import { rangesIn } from "./panes/agent/find.js";
import { safeMarkdown } from "./panes/agent/sanitize.js";

const FIRST_CHARS = 40000;
const AHEAD = "1500px 0px";
const LINE_PX = 22;
const LINE_CHARS = 90;
const HISTORY = 200;
const STAND_FRAMES = 3;
const STAND_MS = 2000;
const FIND_EDGE = 40;
const HIT = "live-hit";
const JOINED = new Set(["paragraph", "heading", "list", "blockquote", "text"]);
const COPIED_STYLES = ["boxSizing", "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "lineHeight", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "tabSize"] as const;

export interface LiveDocument {
  readonly element: HTMLElement;
  readonly scroller: HTMLElement;
  text(): string;
  setText(text: string, links?: Record<string, string>): void;
  focus(line?: number | null): void;
  reveal(target: { anchor?: string; needle?: string; line?: number }): void;
  mark(source: string, marks: LiveMark[]): void;
  headings(): LiveHeading[];
  lineAt(node?: Node): number;
  spot(): Spot;
  stand(spot: Spot): void;
  writing(): Writing | null;
  write(place: Writing, take: boolean): void;
  undo(): KeptUndo | null;
  setUndo(kept: KeptUndo | null | undefined): void;
  findTarget(leave: () => void): FindTarget;
  link(): void;
  close(): void;
}

export interface Spot {
  line: number;
  inside: number;
}

export interface Writing {
  from: number;
  to: number;
}

export interface LiveMark {
  start: number;
  end: number;
  gone: boolean;
  quiet?: boolean;
  title: string;
  open(event: MouseEvent): void;
}

export interface LiveHeading {
  title: string;
  depth: number;
  node: HTMLElement;
}

export interface LiveLink {
  title: string;
  note: string;
  text: string;
}

export interface LiveOptions {
  text: string;
  links?: Record<string, string>;
  fields?: Record<string, string>;
  editable?(): boolean;
  changed(text: string): void;
  save(): void;
  open(target: string): void;
  find?(query: string): LiveLink[];
  editing?(on: boolean): void;
}

interface Block extends Part {
  node: HTMLElement;
  drawn: boolean;
  marks?: { text: string; mark: LiveMark }[];
  read?: { body: string; text: string };
}

interface Opened {
  block: Block;
  area: HTMLTextAreaElement;
  source: string;
  before: string;
  fresh: boolean;
  touched: boolean;
}

interface Step {
  at: number;
  removed: string;
  added: string;
}

const everyLink = new Proxy<Record<string, string>>(
  {},
  {
    get(_, href) {
      try {
        return decodeURI(String(href));
      } catch {
        return String(href);
      }
    },
  },
);

const plainHeading = (text: string) => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const keyOf = (part: Part) => `${part.kind}\0${part.carry}\0${part.body}`;

export function hitsIn(node: Node, word: string): Range[] {
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let item = walker.nextNode(); item; item = walker.nextNode()) {
    const text = (item as Text).data.toLowerCase();
    for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) {
      const range = document.createRange();
      range.setStart(item, at);
      range.setEnd(item, Math.min(text.length, at + word.length));
      ranges.push(range);
    }
  }
  return ranges;
}

export function wordsOf(needle: string): string[] {
  return [needle, ...needle.split(/\\?\|/), ...needle.split(/[\s|\\]+/)].map((word) => word.trim().toLowerCase()).filter(Boolean);
}

export function showHits(ranges: Range[]): void {
  CSS.highlights.set(HIT, new Highlight(...ranges));
}

export function caretTops(area: HTMLTextAreaElement, spots: number[]): number[] {
  const style = getComputedStyle(area);
  const mirror = h("div", { class: "live-mirror" });
  for (const name of COPIED_STYLES) mirror.style[name] = style[name];
  mirror.style.width = `${area.clientWidth}px`;
  const marks = spots.map((at) => {
    const mark = h("span");
    mirror.replaceChildren(area.value.slice(0, at), mark, `${area.value.slice(at)}\u200b`);
    area.parentElement!.append(mirror);
    const top = mark.getBoundingClientRect().top - mirror.getBoundingClientRect().top;
    mirror.remove();
    return top;
  });
  return marks;
}

export function createLiveDocument(options: LiveOptions): LiveDocument {
  const element = h("div", { class: "dash-file-body live-document", tabindex: "-1" });
  const past: Step[] = [];
  const future: Step[] = [];
  const byNode = new Map<Element, Block>();
  let blocks: Block[] = [];
  let links = options.links;
  let definitions = "";
  let eol = "\n";
  let opened: Opened | null = null;
  let pressed = false;
  let word = "";
  const refs = new WeakMap<Element, LiveMark>();
  const finder = options.find ? createLinkFinder(element, options.find, (area) => opened?.area === area) : null;

  const editable = () => options.editable?.() ?? true;
  const joined = () => blocks.map((block) => block.body + block.gap).join("");
  const text = () => (opened?.fresh && !opened.block.body.trim() ? opened.before : joined());
  const startOf = (block: Block) => {
    let at = 0;
    for (const item of blocks) {
      if (item === block) return at;
      at += item.body.length + item.gap.length;
    }
    return at;
  };
  const written = () => blocks.filter((block) => block.body);

  const watcher = new IntersectionObserver(
    (seen) => {
      for (const { target, isIntersecting } of seen) {
        const block = byNode.get(target);
        if (isIntersecting && block && !block.drawn) draw(block);
      }
    },
    { root: element, rootMargin: AHEAD },
  );

  function draw(block: Block): void {
    block.drawn = true;
    block.node.style.minHeight = "";
    const body = plainText(block.body);
    if (block.kind === "front") {
      const rows = body.split("\n").slice(1, -1).flatMap((line) => {
        const match = /^([\w-]+):\s*(.*)$/.exec(line);
        return match ? [h("dt", {}, options.fields?.[match[1]!] ?? match[1]!), h("dd", {}, match[2]!.replace(/^"(.*)"$/, "$1"))] : [h("dt", {}), h("dd", {}, line.trim())];
      });
      block.node.replaceChildren(h("dl", { class: "live-fields" }, ...rows));
    } else {
      const extra = definitions && block.kind !== "code" && body.includes("[") ? `\n\n${definitions}` : "";
      const drawn = safeMarkdown(block.carry + body + extra, links ?? everyLink);
      if (links) {
        for (const code of drawn.querySelectorAll<HTMLElement>("code:not(pre code)")) {
          const target = links[code.textContent ?? ""];
          if (target && !code.closest("[data-doc]")) code.dataset.doc = target;
        }
      }
      if (block.body && !drawn.textContent?.trim() && !drawn.querySelector("hr, input, pre, table, li [data-picture], blockquote [data-picture]")) block.node.replaceChildren(h("pre", { class: "live-source" }, body));
      else block.node.replaceChildren(drawn);
    }
    if (block.marks) dress(block.node, block.marks);
    if (word) for (const range of hitsIn(block.node, word)) CSS.highlights.get(HIT)?.add(range);
  }

  function dress(node: HTMLElement, marks: { text: string; mark: LiveMark }[]): void {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    for (let item = walker.nextNode(); item; item = walker.nextNode()) if (!item.parentElement!.closest("[data-doc], a[href]")) texts.push(item as Text);
    let index = 0;
    for (const { text: wanted, mark } of marks) {
      let next = index;
      while (next < texts.length && !texts[next]!.data.includes(wanted)) next += 1;
      if (next === texts.length) continue;
      const hit = texts[next]!.splitText(texts[next]!.data.indexOf(wanted));
      const rest = hit.splitText(wanted.length);
      const link = h("span", { class: `live-ref${mark.gone ? " gone" : ""}${mark.quiet ? " quiet" : ""}`, title: mark.title });
      refs.set(link, mark);
      hit.replaceWith(link);
      link.append(hit);
      texts[next] = rest;
      index = next;
    }
  }

  function mark(source: string, marks: LiveMark[]): void {
    let at = 0;
    let next = 0;
    for (const block of blocks) {
      if (!block.body) continue;
      const start = source.startsWith(block.body, at) ? at : source.indexOf(block.body, at);
      const had = block.marks !== undefined;
      block.marks = undefined;
      if (start >= 0) {
        const end = start + block.body.length;
        while (next < marks.length && marks[next]!.start < start) next += 1;
        const own: { text: string; mark: LiveMark }[] = [];
        for (; next < marks.length && marks[next]!.start < end; next += 1) if (marks[next]!.end <= end) own.push({ text: source.slice(marks[next]!.start, marks[next]!.end), mark: marks[next]! });
        if (own.length > 0) block.marks = own;
        at = end;
        const gap = block.gap.length;
        if (source.startsWith(block.gap, at)) at += gap;
      }
      if (!block.drawn || block === opened?.block) continue;
      if (had) draw(block);
      else if (block.marks) dress(block.node, block.marks);
    }
  }

  function headings(): LiveHeading[] {
    return blocks
      .filter((block) => block.kind === "heading")
      .map(({ body, depth, node }) => ({ depth, node, title: plainText(body).split("\n")[0]!.replace(/^\s*#+\s*|\s+#+\s*$/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "") }));
  }

  function lineAt(node?: Node): number {
    const inside = node && (node instanceof Element ? node : node.parentElement)?.closest(".live-block");
    const top = element.getBoundingClientRect().top + 1;
    const block = (inside && byNode.get(inside)) ?? blocks.find((item) => item.body && item.node.getBoundingClientRect().bottom > top);
    if (!block) return 1;
    const line = text().slice(0, startOf(block)).split("\n").length;
    if (inside) return line;
    const box = block.node.getBoundingClientRect();
    return line + Math.floor((Math.max(0, top - box.top) / Math.max(1, box.height)) * block.body.split("\n").length);
  }

  function spot(): Spot {
    const top = element.getBoundingClientRect().top;
    const block = blocks.find((item) => item.body && item.node.getBoundingClientRect().bottom > top + 1) ?? written().at(-1);
    if (!block) return { line: 1, inside: 0 };
    return { line: text().slice(0, startOf(block)).split("\n").length, inside: top - block.node.getBoundingClientRect().top };
  }

  function stand({ line, inside }: Spot): void {
    const block = blockAt(offsetOf(line))?.block;
    if (!block) return;
    if (!block.drawn) draw(block);
    const until = Date.now() + STAND_MS;
    const off = () => block.node.getBoundingClientRect().top - element.getBoundingClientRect().top + inside;
    let left = STAND_FRAMES;
    let stood = 0;
    const put = () => {
      if (!block.node.isConnected || (left < 0 && element.scrollTop < stood - 1)) return;
      element.scrollTop += off();
      stood = element.scrollTop;
      if (left-- > 0 || (off() > 1 && Date.now() < until)) requestAnimationFrame(put);
    };
    put();
  }

  function findTarget(leave: () => void): FindTarget {
    let hits: { block: Block; nth: number }[] = [];
    let pattern: RegExp | null = null;
    const drawnRanges = new Map<Block, Range[]>();
    const viewTop = () => element.getBoundingClientRect().top;
    const hidden = (block: Block) => !block.drawn || block === opened?.block;
    const rangesOf = (block: Block) => {
      const ranges = rangesIn(block.node, pattern!).filter((range) => !range.collapsed && range.getClientRects().length > 0);
      drawnRanges.set(block, ranges);
      return ranges;
    };
    const countIn = (block: Block) => {
      if (!hidden(block)) return rangesOf(block).length;
      if (block.read?.body !== block.body) block.read = { body: block.body, text: readText(plainText(block.body), block.kind) };
      return [...block.read.text.matchAll(pattern!)].filter(([found]) => found).length;
    };
    const rangeOf = ({ block, nth }: { block: Block; nth: number }) => drawnRanges.get(block)?.[nth] ?? null;
    return {
      scroller: element,
      search(next) {
        pattern = next;
        drawnRanges.clear();
        hits = blocks.flatMap((block) => (block.body ? Array.from({ length: countIn(block) }, (_, nth) => ({ block, nth })) : []));
        return hits.length;
      },
      nearest() {
        const top = viewTop();
        const bottoms = new Map<Block, number>();
        const index = hits.findIndex((hit) => {
          const range = rangeOf(hit);
          if (range) return range.getBoundingClientRect().top >= top;
          if (!bottoms.has(hit.block)) bottoms.set(hit.block, hit.block.node.getBoundingClientRect().bottom);
          return bottoms.get(hit.block)! > top;
        });
        return Math.max(0, index);
      },
      show(index) {
        const hit = hits[index]!;
        const { block } = hit;
        if (!block.drawn) {
          draw(block);
          const from = hits.findIndex((item) => item.block === block);
          const before = hits.filter((item) => item.block === block).length;
          const found = rangesOf(block).length;
          if (found > 0) hits.splice(from, before, ...Array.from({ length: found }, (_, nth) => ({ block, nth })));
          hit.nth = Math.min(hit.nth, Math.max(0, found - 1));
        }
        let left = STAND_FRAMES;
        const put = () => {
          const range = rangeOf(hit);
          if (range && !range.startContainer.isConnected) return;
          const box = (range ?? block.node).getBoundingClientRect();
          const top = box.top - viewTop();
          if (top < 0 || top > element.clientHeight - FIND_EDGE) element.scrollTop += top - element.clientHeight / 3;
          if (left-- > 0) requestAnimationFrame(put);
        };
        put();
      },
      ranges: (now) => ({ all: [...drawnRanges.values()].flat(), now: hits[now] ? rangeOf(hits[now]) : null }),
      picked: () => {
        const selection = getSelection();
        return selection && element.contains(selection.anchorNode) ? selection.toString() : "";
      },
      leave,
    };
  }

  function build(source: string): void {
    const spare = new Map<string, Block[]>();
    for (const block of blocks) {
      const key = keyOf(block);
      const same = spare.get(key);
      if (same) same.push(block);
      else spare.set(key, [block]);
    }
    const kept = new Set<Block>();
    const old = blocks;
    eol = eolOf(source);
    const parts = partsOf(source);
    const nextDefinitions = parts.filter((part) => part.kind === "def").map((part) => plainText(part.body)).join("\n");
    const redraw = nextDefinitions !== definitions;
    definitions = nextDefinitions;
    let ready = 0;
    blocks = parts.map((part) => {
      const same = spare.get(keyOf(part))?.shift();
      if (same) {
        kept.add(same);
        same.gap = part.gap;
        if (redraw && same.drawn && same !== opened?.block && same.body.includes("[")) draw(same);
        return same;
      }
      const block: Block = { ...part, node: h("div", { class: "live-block" }), drawn: false };
      byNode.set(block.node, block);
      if (ready < FIRST_CHARS) draw(block);
      else block.node.style.minHeight = `${part.body.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / LINE_CHARS)), 0) * LINE_PX}px`;
      ready += part.body.length;
      return block;
    });
    if (opened && !kept.has(opened.block)) {
      const held = opened.area === document.activeElement;
      opened = null;
      if (held) element.focus({ preventScroll: true });
    }
    for (const block of old) {
      if (kept.has(block)) continue;
      watcher.unobserve(block.node);
      byNode.delete(block.node);
      block.node.remove();
    }
    let cursor = element.firstChild;
    for (const { node } of blocks) {
      if (node === cursor) cursor = cursor.nextSibling;
      else element.insertBefore(node, cursor);
    }
    for (const block of blocks) if (!kept.has(block)) watcher.observe(block.node);
  }

  function steady(run: () => void): void {
    element.style.overflowAnchor = "none";
    run();
    requestAnimationFrame(() => (element.style.overflowAnchor = ""));
  }

  function blockAt(at: number): { block: Block; at: number } | null {
    let start = 0;
    let found: { block: Block; at: number } | null = null;
    for (const block of blocks) {
      if (start > at && found) break;
      if (block.body) found = { block, at: Math.max(0, Math.min(block.body.length, at - start)) };
      start += block.body.length + block.gap.length;
    }
    return found;
  }

  function stepOf(before: string, after: string): Step | null {
    if (before === after) return null;
    const most = Math.min(before.length, after.length);
    let head = 0;
    while (head < most && before[head] === after[head]) head += 1;
    let tail = 0;
    while (tail < most - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
    return { at: head, removed: before.slice(head, before.length - tail), added: after.slice(head, after.length - tail) };
  }

  function record(before: string, after: string): void {
    const step = stepOf(before, after);
    if (!step) return;
    past.push(step);
    if (past.length > HISTORY) past.shift();
    future.length = 0;
  }

  function settle(): void {
    if (!opened) return;
    const { block, before, fresh } = opened;
    const index = blocks.indexOf(block);
    let after: string;
    if (block.body.trim()) after = joined();
    else if (fresh) after = before;
    else {
      const previous = blocks[index - 1];
      if (previous && index === blocks.length - 1) previous.gap = block.gap;
      blocks.splice(index, 1);
      after = joined();
      blocks.splice(index, 0, block);
    }
    const live = text();
    opened = null;
    options.editing?.(false);
    record(before, after);
    build(after);
    if (blocks.includes(block)) draw(block);
    if (after !== live) options.changed(after);
  }

  function leave(): void {
    if (!opened) return;
    const { block } = opened;
    const start = startOf(block);
    const box = block.node.getBoundingClientRect();
    const top = element.getBoundingClientRect().top;
    const ratio = box.top < top ? (top - box.top) / Math.max(1, box.height) : 0;
    steady(() => {
      settle();
      const now = blockAt(start)?.block.node.getBoundingClientRect();
      if (!now) return;
      element.scrollTop += ratio > 0 ? now.top + ratio * now.height - top : now.top - box.top;
    });
  }

  function edit(block: Block, caret: number, pointer: number | null = null, before = text(), fresh = false, take = true): void {
    const area = h("textarea", { class: `live-area live-${block.kind}${block.depth ? ` live-h${block.depth}` : ""}`, rows: 1, spellcheck: "false", autocapitalize: "off", autocorrect: "off", "aria-label": tr("livedocument.source") });
    area.value = plainText(block.body);
    opened = { block, area, source: block.body, before, fresh, touched: false };
    area.addEventListener("input", () => {
      if (opened?.area !== area) return;
      opened.touched = true;
      block.body = withEndings(opened.source, area.value, eol);
      options.changed(text());
      finder?.look(area);
    });
    area.addEventListener("blur", () => {
      if (opened?.area === area && !pressed && document.hasFocus()) leave();
    });
    block.drawn = true;
    block.node.style.minHeight = "";
    block.node.replaceChildren(area);
    if (take) area.focus({ preventScroll: true });
    area.setSelectionRange(caret, caret);
    options.editing?.(true);
    const line = area.getBoundingClientRect().top + caretTops(area, [caret])[0]!;
    const view = element.getBoundingClientRect();
    if (pointer !== null) element.scrollTop += line + LINE_PX / 2 - pointer;
    else if (line < view.top + LINE_PX) element.scrollTop += line - view.top - LINE_PX * 2;
    else if (line > view.bottom - LINE_PX * 2) element.scrollTop += line - view.bottom + LINE_PX * 3;
  }

  const offsetIn = (block: Block, caret: number) => startOf(block) + (block.body.includes("\r") ? withEndings(block.body, plainText(block.body).slice(0, caret), eol).length : caret);

  function writing(): Writing | null {
    return opened && { from: offsetIn(opened.block, opened.area.selectionStart), to: offsetIn(opened.block, opened.area.selectionEnd) };
  }

  function write({ from, to }: Writing, take: boolean): void {
    if (opened || !editable()) return;
    const start = blockAt(from);
    if (!start) return;
    const { block } = start;
    const end = Math.min(block.body.length, to - startOf(block));
    const caretAt = (at: number) => plainText(block.body.slice(0, at)).length;
    edit(block, caretAt(start.at), null, text(), false, take);
    if (end > start.at) opened!.area.setSelectionRange(caretAt(start.at), caretAt(end));
  }

  function go(block: Block, caret: number, pointer: number | null = null): void {
    steady(() => {
      const start = offsetIn(block, caret);
      const from = opened && blocks.indexOf(opened.block) < blocks.indexOf(block) ? joined().length : null;
      settle();
      const spot = blockAt(from === null ? start : start + joined().length - from);
      if (spot) edit(spot.block, plainText(spot.block.body.slice(0, spot.at)).length, pointer);
    });
  }

  function append(pointer: number | null = null): void {
    steady(() => {
      settle();
      const before = joined();
      const last = blocks.at(-1);
      const block: Block = { kind: "paragraph", depth: 0, body: "", gap: "", carry: "", node: h("div", { class: "live-block" }), drawn: true };
      if (last) {
        const lines = last.gap.split("\n").length - 1;
        if (lines > 0) block.gap = eol;
        last.gap += eol.repeat(Math.max(0, 2 - lines));
      }
      blocks.push(block);
      byNode.set(block.node, block);
      if (last) last.node.after(block.node);
      else element.prepend(block.node);
      edit(block, 0, pointer, before, true);
    });
  }

  function merge(): void {
    if (!opened) return;
    const { block, before, area } = opened;
    const index = blocks.indexOf(block);
    const previous = blocks[index - 1];
    if (!previous?.body) return;
    if (!block.body.trim()) return go(previous, plainText(previous.body).length);
    const between = JOINED.has(previous.kind) && JOINED.has(block.kind) ? "" : previous.gap;
    const caret = plainText(previous.body + between).length;
    const source = previous.body + between + withEndings(opened.source, area.value, eol);
    steady(() => {
      opened = null;
      watcher.unobserve(block.node);
      byNode.delete(block.node);
      block.node.remove();
      blocks.splice(index, 1);
      previous.body = source;
      previous.gap = block.gap;
      edit(previous, caret, null, before);
      opened!.touched = true;
      options.changed(text());
    });
  }

  function travel(back: boolean): void {
    if (opened) leave();
    const step = (back ? past : future).pop();
    if (!step) return;
    const now = joined();
    const [from, to] = back ? [step.added, step.removed] : [step.removed, step.added];
    (back ? future : past).push(step);
    build(now.slice(0, step.at) + to + now.slice(step.at + from.length));
    element.focus({ preventScroll: true });
    blockAt(step.at)?.block.node.scrollIntoView({ block: "nearest" });
    options.changed(joined());
  }

  function caretIn(block: Block, x: number, y: number): number {
    const spot = document.caretPositionFromPoint(x, y);
    const body = plainText(block.body);
    if (!spot || !block.node.contains(spot.offsetNode)) return y > block.node.getBoundingClientRect().bottom ? body.length : 0;
    let shown = "";
    let at = 0;
    const range = document.createRange();
    range.setStart(block.node, 0);
    range.setEnd(spot.offsetNode, spot.offset);
    const walker = document.createTreeWalker(block.node, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      shown += "\n";
      if (node === spot.offsetNode) at = shown.length + spot.offset;
      else if (range.comparePoint(node, 0) <= 0) at = shown.length + node.data.length + 1;
      shown += node.data;
    }
    return Math.max(0, Math.min(body.length, sourceOffset(block.carry + body, shown, at, block.kind) - block.carry.length));
  }

  function press(event: MouseEvent): void {
    if (!editable()) return;
    const target = event.target as HTMLElement;
    const inside = target.closest(".live-block");
    const block = inside && byNode.get(inside);
    if (block?.body) return go(block, caretIn(block, event.clientX, event.clientY), event.clientY);
    const shown = written();
    const last = shown.at(-1);
    if (!last || event.clientY > last.node.getBoundingClientRect().bottom) return append();
    const near = shown.find((item) => item.node.getBoundingClientRect().bottom >= event.clientY) ?? last;
    go(near, caretIn(near, event.clientX, event.clientY));
  }

  function scrollTo(target: Element, block: ScrollLogicalPosition): void {
    target.scrollIntoView({ block });
    requestAnimationFrame(() => target.scrollIntoView({ block }));
  }

  function offsetOf(line: number): number {
    const source = text();
    let at = 0;
    for (let left = line - 1; left > 0; left -= 1) {
      const end = source.indexOf("\n", at);
      if (end < 0) break;
      at = end + 1;
    }
    return at;
  }

  function reveal({ anchor, needle, line }: { anchor?: string; needle?: string; line?: number }): void {
    if (line) {
      const spot = blockAt(offsetOf(line));
      if (!spot) return;
      if (!spot.block.drawn) draw(spot.block);
      const words = needle ? wordsOf(needle) : [];
      word = words.find((item) => hitsIn(spot.block.node, item).length > 0) ?? "";
      const hits = word ? hitsIn(spot.block.node, word) : [];
      if (word) showHits(blocks.filter((item) => item.drawn && item !== opened?.block).flatMap((item) => hitsIn(item.node, word)));
      scrollTo(hits[0]?.startContainer.parentElement ?? spot.block.node, hits.length > 0 ? "center" : "start");
      const inner = spot.block.body.slice(0, spot.at).split("\n").length - 1;
      if (hits.length === 0 && inner > 0) requestAnimationFrame(() => requestAnimationFrame(() => (element.scrollTop += (spot.block.node.getBoundingClientRect().height * inner) / spot.block.body.split("\n").length)));
      return;
    }
    if (anchor) {
      let name = anchor.replace(/^#/, "");
      try {
        name = decodeURIComponent(name);
      } catch {
        name = anchor.replace(/^#/, "");
      }
      const wanted = plainHeading(name);
      const heading = blocks.find((block) => block.kind === "heading" && [block.body, block.body.replace(/\]\([^)]*\)/g, "")].some((line) => plainHeading(line) === wanted));
      if (heading) scrollTo(heading.node, "start");
      return;
    }
    if (!needle) return;
    for (const wanted of wordsOf(needle)) {
      for (const block of blocks) {
        if (block.kind === "front" || block === opened?.block || !block.body.toLowerCase().includes(wanted)) continue;
        if (!block.drawn) draw(block);
        const first = hitsIn(block.node, wanted)[0];
        if (!first) continue;
        word = wanted;
        showHits(blocks.filter((item) => item.drawn && item !== opened?.block).flatMap((item) => hitsIn(item.node, wanted)));
        return scrollTo(first.startContainer.parentElement!, "center");
      }
    }
  }

  function arrow(area: HTMLTextAreaElement, up: boolean): boolean {
    const at = area.selectionStart;
    if (at !== area.selectionEnd || !opened) return false;
    const [here, edge] = caretTops(area, [at, up ? 0 : area.value.length]);
    if (here !== edge) return false;
    const index = blocks.indexOf(opened.block);
    const next = up ? blocks.slice(0, index).findLast((block) => block.body) : blocks.slice(index + 1).find((block) => block.body);
    if (!next) return false;
    const column = at - (area.value.slice(0, at).lastIndexOf("\n") + 1);
    const body = plainText(next.body);
    const start = up ? body.lastIndexOf("\n") + 1 : 0;
    const end = body.indexOf("\n", start);
    go(next, Math.min(start + column, end < 0 ? body.length : end));
    return true;
  }

  function key(event: KeyboardEvent): boolean {
    if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey) return false;
    const area = opened?.area === event.target ? opened.area : null;
    if (event.metaKey) {
      if (event.code === "KeyS" && !event.shiftKey) {
        options.save();
        return true;
      }
      if (event.code !== "KeyZ" || !editable()) return false;
      if (area && (event.shiftKey ? opened!.touched : area.value !== plainText(opened!.source))) return false;
      travel(!event.shiftKey);
      return true;
    }
    if (!area || event.shiftKey) return false;
    if (finder?.key(event.key)) return true;
    if (event.key === "Escape") {
      leave();
      element.focus({ preventScroll: true });
      return true;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") return arrow(area, event.key === "ArrowUp");
    if (event.key !== "Backspace" || area.selectionStart !== 0 || area.selectionEnd !== 0 || blocks[0] === opened!.block) return false;
    merge();
    return true;
  }

  element.addEventListener("keydown", (event) => {
    if (!key(event)) return;
    event.preventDefault();
    event.stopPropagation();
  });
  element.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || event.target === opened?.area) return;
    if (event.target === element && event.clientX >= element.getBoundingClientRect().left + element.clientWidth) return event.preventDefault();
    pressed = true;
    window.addEventListener(
      "mouseup",
      () =>
        setTimeout(() => {
          if (!pressed) return;
          pressed = false;
          if (opened && opened.area !== document.activeElement) leave();
        }),
      { once: true, capture: true },
    );
  });
  element.addEventListener("click", (event) => {
    if (!pressed) return;
    pressed = false;
    const target = event.target as HTMLElement;
    const link = target.closest<HTMLElement>("[data-doc], a[href]");
    if (link) event.preventDefault();
    const picked = !getSelection()!.isCollapsed;
    const ref = refs.get(target.closest(".live-ref")!);
    if (!picked && !link && !ref && !target.closest("summary")) return press(event);
    if (opened && opened.area !== document.activeElement) leave();
    if (picked) return;
    if (ref && !link) return ref.open(event);
    if (!link) return;
    const to = link.dataset.doc;
    const href = link.getAttribute("href") ?? "";
    if (!to) {
      if (/^(https?:|mailto:)/i.test(href)) bridge.openExternal(href);
    } else if (to.startsWith("#")) reveal({ anchor: to });
    else options.open(to);
  });

  function setText(next: string, nextLinks = links): void {
    const relinked = JSON.stringify(nextLinks) !== JSON.stringify(links);
    links = nextLinks;
    element.classList.toggle("locked", !editable());
    if (next !== text()) {
      past.length = 0;
      future.length = 0;
      build(next);
      if (opened) opened.before = next;
    }
    if (relinked) for (const block of blocks) if (block.drawn && block !== opened?.block) draw(block);
  }

  element.classList.toggle("locked", !editable());
  build(options.text);

  return {
    element,
    scroller: element,
    text,
    setText,
    focus(line = null) {
      if (line === null || !editable()) {
        if (opened) opened.area.focus({ preventScroll: true });
        else if (editable() && written().length === 0) append();
        else element.focus({ preventScroll: true });
        return;
      }
      const at = offsetOf(line);
      const spot = at === text().length && text().endsWith("\n") ? null : blockAt(at);
      if (spot) go(spot.block, plainText(spot.block.body.slice(0, spot.at)).length);
      else append();
    },
    reveal,
    mark,
    headings,
    lineAt,
    spot,
    stand,
    writing,
    write,
    undo() {
      const step = opened && stepOf(opened.before, text());
      return keepUndo("blocks", text(), step ? [...past, step] : past, step ? [] : future);
    },
    setUndo(kept) {
      const steps = takeUndo<Step>("blocks", text(), kept);
      if (!steps) return;
      past.splice(0, past.length, ...steps.past);
      future.splice(0, future.length, ...steps.future);
    },
    findTarget,
    link() {
      const area = opened?.area;
      if (!area) return;
      area.focus({ preventScroll: true });
      document.execCommand("insertText", false, "[[");
    },
    close() {
      opened = null;
      watcher.disconnect();
      showHits([]);
    },
  };
}
