import { tr } from "@handler/shared/i18n";
import { h } from "../../layers.js";
import type { Item } from "./transcript.js";
import { anchorKey, type Passage, type TranscriptView } from "./view.js";

const SKIP = ".ag-children, .ag-time, .ag-msg-actions, .ag-more, .ag-tool-tail, .ag-tool-name:not(.ag-shell-cmd), .ag-diff-no, .ag-diff-sign, .ag-result.muted, .ag-meta, .ag-tool-why, .ag-user-more, summary";
const INLINE = new Set(["A", "B", "CODE", "DEL", "EM", "I", "KBD", "MARK", "S", "SPAN", "STRONG", "SUB", "SUP", "U"]);
const INPUT_MS = 120;
const SLICE_MS = 12;

const found = new Highlight();
const chosen = new Highlight();
chosen.priority = 1;
CSS.highlights.set("ag-find", found);
CSS.highlights.set("ag-find-now", chosen);

export interface SavedConversationFind {
  query: string;
  caseSensitive: boolean;
  place: { key: string; inner: number; nth: number } | null;
  focused: boolean;
}

export interface ConversationFind {
  open(): void;
  opened(): boolean;
  refresh(): void;
  save(): SavedConversationFind | null;
  restore(saved: SavedConversationFind | null): void;
  dispose(): void;
}

interface Block {
  text: string;
  parts: { node: Text; at: number }[];
}

interface Counted {
  rev: number;
  text: string;
  pattern: RegExp | null;
  count: number;
}

interface Place {
  id: string;
  nth: number;
  at: number;
}

function blocksIn(root: HTMLElement): Block[] {
  const blocks = new Map<Element, Block>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => (node instanceof Element && node.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) continue;
    let owner = node.parentElement!;
    while (owner !== root && INLINE.has(owner.tagName)) owner = owner.parentElement!;
    const block = blocks.get(owner) ?? { text: "", parts: [] };
    block.parts.push({ node, at: block.text.length });
    block.text += node.data;
    blocks.set(owner, block);
  }
  return [...blocks.values()];
}

function spotsIn(root: HTMLElement, pattern: RegExp): StaticRange[] {
  return blocksIn(root).flatMap(({ text, parts }) =>
    [...text.matchAll(pattern)].map((match) => {
      const end = match.index + match[0].length;
      const first = parts.findLast((part) => part.at <= match.index)!;
      const last = parts.findLast((part) => part.at < end)!;
      return new StaticRange({ startContainer: first.node, startOffset: match.index - first.at, endContainer: last.node, endOffset: end - last.at });
    }),
  );
}

function rangeOf(spot: StaticRange): Range {
  const range = document.createRange();
  range.setStart(spot.startContainer, spot.startOffset);
  range.setEnd(spot.endContainer, spot.endOffset);
  return range;
}

export function rangesIn(root: HTMLElement, pattern: RegExp): Range[] {
  return spotsIn(root, pattern).map(rangeOf);
}

export function createFind(view: TranscriptView, container: HTMLElement, closed: () => void, readAll: () => Promise<void> | null): ConversationFind {
  const known = new Map<string, Counted>();
  const details = new Set<HTMLDetailsElement>();
  let passages: Passage[] = [];
  let counts: (number | null)[] = [];
  let left: number[] = [];
  let seeking = false;
  let slice = 0;
  let total = 0;
  let pattern: RegExp | null = null;
  let searched = "";
  let caseSensitive = false;
  let opened = false;
  let reading = false;
  let now: Place | null = null;
  let owed: SavedConversationFind["place"] = null;
  let painted: StaticRange[] = [];
  let paintedNow: StaticRange | null = null;
  let timer = 0;
  let frame = 0;

  const input = h("input", { class: "terminal-find-input", type: "text", spellcheck: "false", placeholder: tr("chat.find_2"), dataset: { carried: "" } });
  const count = h("span", { class: "terminal-find-count" });
  const button = (label: string, title: string, action: () => void) => {
    const element = h("button", { class: "terminal-find-button", type: "button", title }, label);
    element.addEventListener("mousedown", (event) => event.preventDefault());
    element.addEventListener("click", action);
    return element;
  };

  const countOf = (passage: Passage): number => {
    if (!pattern) return 0;
    const { item } = passage;
    let entry = known.get(item.id);
    if (!entry || entry.rev !== item.rev) {
      const root = passage.text === null ? view.rootOf(passage) : null;
      entry = { rev: item.rev, text: passage.text?.() ?? (root ? blocksIn(root).map((block) => block.text).join("\n") : ""), pattern: null, count: 0 };
      known.set(item.id, entry);
    }
    if (entry.pattern !== pattern) {
      entry.pattern = pattern;
      entry.count = 0;
      for (const _ of entry.text.matchAll(pattern)) entry.count += 1;
    }
    return entry.count;
  };

  const counted = ({ item }: Passage): number | null => {
    if (!pattern) return 0;
    const entry = known.get(item.id);
    return entry?.rev === item.rev && entry.pattern === pattern ? entry.count : null;
  };

  const fill = (index: number): number => {
    const ready = counts[index] ?? null;
    if (ready !== null) return ready;
    const value = countOf(passages[index]!);
    counts[index] = value;
    total += value;
    return value;
  };

  const nearest = (indexes: number[]): number[] => {
    const [from, to] = now ? [now.at, now.at] : view.visibleRange();
    const at = (index: number) => passages[index]!.at;
    const held = indexOfNow();
    return [
      ...indexes.filter((index) => index === held),
      ...indexes.filter((index) => index !== held && at(index) >= from && at(index) <= to),
      ...indexes.filter((index) => index !== held && at(index) < from).reverse(),
      ...indexes.filter((index) => index !== held && at(index) > to),
    ];
  };

  const work = () => {
    window.clearTimeout(slice);
    slice = 0;
    const until = performance.now() + SLICE_MS;
    let hit = -1;
    let done = 0;
    while (done < left.length && hit < 0 && performance.now() < until) {
      const index = left[done]!;
      done += 1;
      if (fill(index) > 0 && seeking) hit = index;
    }
    left = left.slice(done);
    if (left.length) slice = window.setTimeout(work, 0);
    if (hit >= 0) {
      seeking = false;
      show(hit, hit === indexOfNow() ? Math.min(now!.nth, counts[hit]! - 1) : 0);
      return;
    }
    if (!left.length) seeking = false;
    label();
    if (!left.length) paint();
  };

  const recount = () => {
    passages = view.passages();
    counts = passages.map(counted);
    total = counts.reduce<number>((sum, value) => sum + (value ?? 0), 0);
    if (now) now.at = passages[indexOfNow()]?.at ?? now.at;
    const missing = counts.flatMap((value, index) => (value === null ? [index] : []));
    left = seeking ? nearest(missing) : missing;
    work();
  };

  const indexOfNow = (): number => (now ? passages.findIndex((passage) => passage.item.id === now!.id) : -1);

  const currentSpot = (): StaticRange | null => {
    const passage = passages[indexOfNow()];
    const root = passage && view.rootOf(passage);
    if (!root || !pattern) return null;
    const spots = spotsIn(root, pattern);
    return spots[Math.min(now!.nth, spots.length - 1)] ?? null;
  };

  const erase = () => {
    for (const range of painted) found.delete(range);
    if (paintedNow) chosen.delete(paintedNow);
    painted = [];
    paintedNow = null;
  };

  const paint = () => {
    erase();
    if (!opened || !pattern) return;
    painted = view.near().flatMap((node) => [node, ...node.querySelectorAll<HTMLElement>(".ag-children > *")].flatMap((root) => spotsIn(root, pattern!)));
    for (const range of painted) found.add(range);
    paintedNow = currentSpot();
    if (paintedNow) chosen.add(paintedNow);
  };

  const label = () => {
    const index = indexOfNow();
    const before = index < 0 ? 0 : counts.slice(0, index).reduce<number>((sum, value) => sum + (value ?? 0), 0) + Math.min(now!.nth, (counts[index] ?? 0) - 1) + 1;
    count.textContent = !pattern ? "" : `${before > 0 && !left.length ? `${before}/${total}` : total}${reading || left.length ? "…" : ""}`;
    count.title = reading ? tr("chat.loading_the_earlier_conversation") : "";
    bar.classList.toggle("no-match", !!pattern && total === 0 && !reading && !left.length);
  };

  const show = (index: number, nth: number) => {
    const passage = passages[index]!;
    now = { id: passage.item.id, nth, at: passage.at };
    view.unfold(passage.folds);
    if (passage.item.kind === "user") view.openMessage(passage.item, true);
    for (let node = view.rootOf(passage); node && node !== view.element; node = node.parentElement) {
      if (!(node instanceof HTMLDetailsElement) || node.open) continue;
      node.open = true;
      details.add(node);
    }
    const spot = currentSpot();
    if (spot) view.moveToRange(passage.top, rangeOf(spot));
    else view.moveTo(passage.top);
    label();
    paint();
  };

  const compile = () => {
    window.clearTimeout(timer);
    searched = input.value;
    pattern = searched ? new RegExp(searched.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), caseSensitive ? "g" : "gi") : null;
  };

  const search = () => {
    compile();
    owed = null;
    if (!pattern) now = null;
    seeking = !!pattern;
    recount();
  };

  const step = (delta: 1 | -1) => {
    window.clearTimeout(timer);
    if (searched !== input.value) return search();
    if (total === 0) return;
    seeking = false;
    let index = indexOfNow();
    let nth = index < 0 ? -1 : Math.min(now!.nth, fill(index) - 1) + delta;
    if (index < 0) index = delta > 0 ? 0 : passages.length - 1;
    while (nth < 0 || nth >= fill(index)) {
      index = (index + delta + passages.length) % passages.length;
      nth = delta > 0 ? 0 : fill(index) - 1;
    }
    show(index, nth);
  };

  const hide = () => {
    const last: Item | undefined = passages[indexOfNow()]?.top;
    opened = false;
    window.clearTimeout(timer);
    window.clearTimeout(slice);
    left = [];
    seeking = false;
    cancelAnimationFrame(frame);
    frame = 0;
    bar.remove();
    erase();
    for (const node of details) node.open = false;
    const folded = view.refold() || details.size > 0;
    details.clear();
    known.clear();
    passages = [];
    counts = [];
    now = null;
    owed = null;
    if (folded && last) view.keepInView(last);
  };

  const close = () => {
    hide();
    closed();
  };

  const placeOf = (): SavedConversationFind["place"] => {
    const index = indexOfNow();
    const key = index < 0 ? null : anchorKey(passages[index]!.top);
    return key ? { key, inner: index - passages.findIndex((passage) => passage.top === passages[index]!.top), nth: now!.nth } : null;
  };

  const placeAt = (saved: SavedConversationFind["place"]): Place | null => {
    if (!saved) return null;
    const all = view.passages();
    const first = all.findIndex((passage) => anchorKey(passage.top) === saved.key);
    const passage = first < 0 ? undefined : all[first + saved.inner];
    return passage && passage.top === all[first]!.top ? { id: passage.item.id, nth: saved.nth, at: passage.at } : null;
  };

  const caseButton = button("Aa", tr("chat.match_case"), () => {
    caseSensitive = !caseSensitive;
    caseButton.classList.toggle("active", caseSensitive);
    search();
  });
  const bar = h("div", { class: "terminal-find" }, input, count, caseButton, button("↑", tr("chat.previous_result_enter"), () => step(-1)), button("↓", tr("chat.next_result_enter"), () => step(1)), button("×", tr("chat.close_esc"), close));

  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(search, INPUT_MS);
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") step(event.shiftKey ? -1 : 1);
    else if (event.key === "Escape") close();
    else if (event.metaKey && event.code === "KeyF") input.select();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  view.element.addEventListener("scroll", () => {
    if (!opened || !pattern || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      paint();
    });
  });

  return {
    open() {
      if (!opened) {
        opened = true;
        container.append(bar);
        const read = readAll();
        reading = !!read;
        search();
        void read?.then(() => {
          reading = false;
          if (!opened) return;
          if (pattern && !now) search();
          else label();
        });
      }
      input.focus();
      input.select();
    },
    opened: () => opened,
    save() {
      if (!opened) return null;
      const place = placeOf() ?? owed;
      return { query: input.value, caseSensitive, place, focused: document.activeElement === input };
    },
    restore(saved) {
      if (!saved) {
        if (bar.contains(document.activeElement)) close();
        else if (opened) hide();
        return;
      }
      input.value = saved.query;
      ({ caseSensitive } = saved);
      caseButton.classList.toggle("active", caseSensitive);
      if (!opened) container.append(bar);
      opened = true;
      compile();
      seeking = false;
      now = placeAt(saved.place);
      owed = now ? null : saved.place;
      const read = readAll();
      reading = !!read;
      recount();
      void read?.then(() => {
        reading = false;
        if (!opened) return;
        if (!now && owed) {
          now = placeAt(owed);
          owed = null;
          paint();
        }
        label();
      });
      if (saved.focused && !document.hasFocus()) input.focus({ preventScroll: true });
    },
    refresh() {
      if (!opened || !pattern) return;
      recount();
      if (left.length) paint();
    },
    dispose() {
      window.clearTimeout(timer);
      window.clearTimeout(slice);
      cancelAnimationFrame(frame);
      erase();
    },
  };
}
