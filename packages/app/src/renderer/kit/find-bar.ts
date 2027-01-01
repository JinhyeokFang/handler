import { formatNumber, tr } from "@handler/shared/i18n";
import { h } from "../layers.js";
import { rangesIn } from "../panes/agent/find.js";
import "../panes/terminal.css";

const INPUT_MS = 80;
const CHANGED_MS = 150;

const found = new Highlight();
const chosen = new Highlight();
chosen.priority = 1;
CSS.highlights.set("hx-find", found);
CSS.highlights.set("hx-find-now", chosen);

export interface FindTarget {
  readonly scroller: HTMLElement;
  search(pattern: RegExp): number;
  nearest(): number;
  show(index: number): void;
  ranges(now: number): { all: Range[]; now: Range | null };
  picked(): string;
  leave(): void;
  replace?(index: number, text: Replacement): void;
  replaceAll?(text: Replacement): void;
}

export type Replacement = (all: string, from: number, to: number) => string;

export interface SavedFindBar {
  query: string;
  other: string;
  replacing: boolean;
  caseSensitive: boolean;
  byPattern: boolean;
  now: number;
  focused: "find" | "replace" | null;
}

export interface FindBar {
  readonly opened: boolean;
  open(replacing?: boolean): void;
  refresh(): void;
  save(): SavedFindBar | null;
  restore(saved: SavedFindBar): void;
  settle(): void;
  dispose(): void;
}

function filled(template: string, match: RegExpExecArray): string {
  return template.replace(/\$(?:(\$)|(&)|(\d\d?)|<([^>]*)>)/g, (whole: string, dollar?: string, all?: string, digits?: string, name?: string) => {
    if (dollar) return "$";
    if (all) return match[0];
    if (name !== undefined) return match.groups ? (match.groups[name] ?? "") : whole;
    const used = Number(digits) < match.length ? digits! : digits![0]!;
    return Number(used) > 0 && Number(used) < match.length ? (match[Number(used)] ?? "") + digits!.slice(used.length) : whole;
  });
}

export function createFindBar(target: FindTarget, container: () => HTMLElement | null): FindBar {
  let pattern: RegExp | null = null;
  let total = 0;
  let now = -1;
  let caseSensitive = false;
  let byPattern = false;
  let opened = false;
  let swapped = "";
  let timer = 0;
  let frame = 0;
  let painted: Range[] = [];
  let paintedNow: Range | null = null;
  let owed: SavedFindBar | null = null;

  const field = (placeholder: string) => h("input", { class: "terminal-find-input", type: "text", spellcheck: "false", placeholder, dataset: { carried: "" } });
  const button = (label: string, title: string, action: () => void) => {
    const element = h("button", { class: "terminal-find-button", type: "button", title }, label);
    element.addEventListener("mousedown", (event) => event.preventDefault());
    element.addEventListener("click", action);
    return element;
  };
  const input = field(tr("common.find"));
  const other = field(tr("common.replace_with"));
  const count = h("span", { class: "terminal-find-count" });

  const erase = () => {
    for (const range of painted) found.delete(range);
    if (paintedNow) chosen.delete(paintedNow);
    painted = [];
    paintedNow = null;
  };

  const paint = () => {
    erase();
    if (!opened || !pattern || total === 0) return;
    const ranges = target.ranges(now);
    painted = ranges.all;
    paintedNow = ranges.now;
    for (const range of painted) found.add(range);
    if (paintedNow) chosen.add(paintedNow);
  };

  const label = () => {
    count.textContent = swapped ? swapped : !pattern ? "" : now >= 0 && total > 0 ? `${now + 1}/${formatNumber(total)}` : formatNumber(total);
    bar.classList.toggle("no-match", !swapped && !!input.value && total === 0);
  };

  const compile = (): RegExp | null => {
    if (!input.value) return null;
    const source = byPattern ? input.value : input.value.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    try {
      return new RegExp(source, caseSensitive ? "gm" : "gim");
    } catch {
      return null;
    }
  };

  const show = (index: number) => {
    swapped = "";
    now = index;
    if (now >= 0) target.show(now);
    label();
    paint();
  };

  const search = () => {
    window.clearTimeout(timer);
    pattern = compile();
    total = pattern ? target.search(pattern) : 0;
    show(total > 0 ? target.nearest() : -1);
  };

  const recount = () => {
    if (!opened || !pattern) return;
    total = target.search(pattern);
    now = total === 0 ? -1 : Math.min(Math.max(now, 0), total - 1);
    label();
    paint();
  };

  const step = (delta: 1 | -1) => {
    if (total > 0) show((now + delta + total) % total);
  };

  const replacement: Replacement = (all, from, to) => {
    if (!byPattern) return other.value;
    const exact = new RegExp(pattern!.source, pattern!.flags.replace("g", "y"));
    exact.lastIndex = from;
    const match = exact.exec(all);
    return match ? filled(other.value, match) : all.slice(from, to);
  };

  const swap = () => {
    const before = total;
    recount();
    if (!target.replace || now < 0 || total !== before) return;
    target.replace(now, replacement);
    total = target.search(pattern!);
    show(total === 0 ? -1 : target.nearest());
  };

  const swapAll = () => {
    recount();
    if (!target.replaceAll || total === 0) return;
    const before = total;
    target.replaceAll(replacement);
    total = target.search(pattern!);
    now = total === 0 ? -1 : 0;
    swapped = tr("common.replaced", { before });
    label();
    paint();
  };

  const follow = () => {
    if (!opened || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      paint();
    });
  };

  const mount = (place: HTMLElement) => {
    place.classList.add("hx-findable");
    if (bar.parentElement !== place) place.append(bar);
    opened = true;
    target.scroller.addEventListener("scroll", follow, { passive: true });
  };

  const showSecond = (shown: boolean) => {
    second.hidden = !shown;
    more.classList.toggle("active", shown);
  };

  const settle = () => {
    const place = owed && container();
    if (!owed || !place?.offsetParent) return;
    const from = owed;
    owed = null;
    input.value = from.query;
    other.value = from.other;
    ({ caseSensitive, byPattern } = from);
    caseButton.classList.toggle("active", caseSensitive);
    patternButton.classList.toggle("active", byPattern);
    showSecond(from.replacing && !!target.replace);
    mount(place);
    pattern = compile();
    total = pattern ? target.search(pattern) : 0;
    now = Math.min(from.now, total - 1);
    label();
    paint();
    if (from.focused && !document.hasFocus()) (from.focused === "replace" ? other : input).focus({ preventScroll: true });
  };

  const dispose = () => {
    opened = false;
    owed = null;
    target.scroller.removeEventListener("scroll", follow);
    window.clearTimeout(timer);
    cancelAnimationFrame(frame);
    frame = 0;
    bar.remove();
    erase();
  };

  const close = () => {
    if (!opened) return;
    dispose();
    target.leave();
  };

  const toggle = (label: string, title: string, flip: () => boolean) => {
    const element = button(label, title, () => {
      element.classList.toggle("active", flip());
      search();
    });
    return element;
  };

  const second = h("div", { class: "hx-find-row" }, other, button(tr("common.replace"), tr("common.replace_this_one_enter"), swap), button(tr("common.all"), tr("common.replace_all_enter"), swapAll));
  second.hidden = true;
  const more = button("⇄", tr("common.replace_f"), () => {
    showSecond(second.hidden);
    (second.hidden ? input : other).focus();
  });
  const caseButton = toggle("Aa", tr("common.match_case"), () => (caseSensitive = !caseSensitive));
  const patternButton = toggle(".*", tr("common.regular_expression"), () => (byPattern = !byPattern));
  const bar = h(
    "div",
    { class: "terminal-find hx-find" },
    h(
      "div",
      { class: "hx-find-row" },
      input,
      count,
      caseButton,
      patternButton,
      target.replace ? more : null,
      button("↑", tr("common.previous_result_enter"), () => step(-1)),
      button("↓", tr("common.next_result_enter"), () => step(1)),
      button("×", tr("common.close_esc"), close),
    ),
    target.replace ? second : null,
  );

  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(search, INPUT_MS);
  });
  bar.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === "Escape") close();
    else if (event.key === "Enter" && event.target === other) event.metaKey ? swapAll() : swap();
    else if (event.key === "Enter" && event.target === input) {
      if (compile()?.source !== pattern?.source) search();
      else step(event.shiftKey ? -1 : 1);
    } else if (event.metaKey && event.code === "KeyF") {
      if (event.altKey && target.replace && second.hidden) more.click();
      else input.select();
    } else return;
    event.preventDefault();
  });
  bar.addEventListener("mousedown", (event) => event.stopPropagation());

  return {
    get opened() {
      return opened && bar.isConnected;
    },
    open(replacing = false) {
      const place = container();
      if (!place) return;
      owed = null;
      const picked = target.picked();
      if (picked && !picked.includes("\n")) input.value = picked;
      mount(place);
      if (replacing && target.replace) showSecond(true);
      search();
      input.focus();
      input.select();
    },
    refresh() {
      if (!opened) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(recount, CHANGED_MS);
    },
    save() {
      if (owed) return owed;
      if (!opened || !bar.isConnected) return null;
      const active = document.activeElement;
      return { query: input.value, other: other.value, replacing: !second.hidden, caseSensitive, byPattern, now, focused: active === input ? "find" : active === other ? "replace" : null };
    },
    restore(saved) {
      owed = saved;
      settle();
    },
    settle,
    dispose,
  };
}

export function findInside(root: HTMLElement, scroller: HTMLElement, leave: () => void): FindTarget {
  let ranges: Range[] = [];
  const topOf = (range: Range) => range.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  return {
    scroller,
    search(pattern) {
      try {
        ranges = rangesIn(root, pattern).filter((range) => !range.collapsed && range.getClientRects().length > 0);
      } catch {
        ranges = [];
      }
      return ranges.length;
    },
    nearest: () => Math.max(0, ranges.findIndex((range) => topOf(range) >= 0)),
    show(index) {
      const top = topOf(ranges[index]!);
      if (top < 0 || top > scroller.clientHeight - 40) scroller.scrollTop += top - scroller.clientHeight / 3;
      const left = ranges[index]!.getBoundingClientRect().left - scroller.getBoundingClientRect().left;
      if (left < 0 || left > scroller.clientWidth - 40) scroller.scrollLeft += left - scroller.clientWidth / 3;
    },
    ranges: (now) => ({ all: ranges, now: ranges[now] ?? null }),
    picked: () => {
      const selection = getSelection();
      return selection && root.contains(selection.anchorNode) ? selection.toString() : "";
    },
    leave,
  };
}
