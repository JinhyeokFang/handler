import { tr } from "@handler/shared/i18n";
import { on, patch } from "../../patch.js";
import { icon } from "./icons.js";
import { splitQuote } from "@handler/shared/quote";
import { sentAt } from "./times.js";
import type { Item, UserItem } from "./transcript.js";
import { el, fileName, splitMentions, type TranscriptView } from "./view.js";

const FLASH = "ag-flash";
const NEAR = 4;

export interface SentBar {
  element: HTMLElement;
  refresh(): void;
  step(delta: 1 | -1): void;
  dispose(): void;
}

export function isSent(item: Item): item is UserItem {
  return item.kind === "user" && !item.text.startsWith("[Request interrupted by user");
}

function lineOf(item: UserItem): string {
  const { text, paths } = splitMentions(splitQuote(item.text).text);
  const line = text.split("\n").find((part) => part.trim())?.trim();
  return line ?? (paths.length ? fileName(paths[0]!) : tr("chat.image_3", { images: item.images }));
}

export interface EarlierSent {
  above(): number | null;
  more(): boolean;
  page(): Promise<boolean>;
  all(): Promise<void>;
}

export function createSentBar(view: TranscriptView, closed: () => void, earlier: EarlierSent): SentBar {
  const element = el("div", "ag-sent");
  const now = el("button", "ag-sent-now");
  const list = el("div", "ag-sent-list");
  const find = el("input", "ag-sent-find");
  const rows = el("div", "ag-sent-rows");
  let sent: UserItem[] = [];
  let current: UserItem | null = null;
  let selected: UserItem | null = null;
  let frame = 0;
  let above: number | null = null;
  let climbing = false;
  let reading = false;

  const locate = (): UserItem | null => {
    const held = sent.find((item) => view.holds(item));
    if (held) return held;
    if (view.following) return sent.at(-1) ?? null;
    const line = view.element.scrollTop + view.element.clientHeight / 3;
    return sent.findLast((item) => view.topOf(item) <= line) ?? sent[0] ?? null;
  };

  const go = (item: UserItem) => {
    view.moveTo(item);
    const node = view.nodeOf(item);
    if (!node) return;
    node.classList.remove(FLASH);
    void node.offsetWidth;
    node.classList.add(FLASH);
    mark();
  };

  const climb = async () => {
    if (climbing) return;
    climbing = true;
    const first = sent[0];
    while (sent[0] === first && (await earlier.page()));
    climbing = false;
    if (sent[0] !== first) step(-1);
  };

  const step = (delta: 1 | -1) => {
    const held = sent.findIndex((item) => view.holds(item));
    const top = view.element.scrollTop;
    let next: UserItem | undefined;
    if (held >= 0) next = sent[held + delta];
    else if (view.following) next = delta < 0 ? sent.at(-1) : undefined;
    else if (delta < 0) next = sent.findLast((item) => view.topOf(item) < top - NEAR);
    else next = sent.find((item) => view.topOf(item) > top + NEAR);
    if (next) go(next);
    else if (delta > 0) view.scrollToEnd();
    else if (earlier.more()) void climb();
    else if (sent[0]) go(sent[0]);
  };

  const matching = () => {
    const wanted = find.value.normalize("NFC").trim().toLowerCase();
    return wanted ? sent.filter((item) => item.text.toLowerCase().includes(wanted)) : sent;
  };

  const renderRows = () => {
    const items = matching();
    if (!selected || !items.includes(selected)) selected = items.at(-1) ?? null;
    const hint = reading ? tr("chat.loading_the_earlier_conversation") : items.length ? null : tr("chat.no_results");
    patch(rows, [
      ...(hint ? [el("div", "ag-hint", hint)] : []),
      ...items.map((item) => {
        const row = el("button", `ag-sent-row${item === current ? " active" : ""}${item === selected ? " selected" : ""}`);
        row.type = "button";
        row.tabIndex = -1;
        row.dataset.key = item.id;
        row.append(el("span", "ag-sent-line", lineOf(item)), el("span", "ag-sent-time", sentAt(item.timestamp)));
        on(row, "click", () => choose(item));
        return row;
      }),
    ]);
    rows.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  };

  const outside = (event: Event) => {
    if (!element.contains(event.target as Node)) close(false);
  };

  const close = (refocus: boolean) => {
    if (list.hidden) return;
    list.hidden = true;
    now.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    if (refocus) closed();
  };

  const open = () => {
    list.hidden = false;
    now.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    find.value = "";
    selected = current;
    reading = earlier.more();
    if (reading) {
      void earlier.all().then(() => {
        reading = false;
        if (!list.hidden) renderRows();
      });
    }
    renderRows();
    rows.querySelector(".selected")?.scrollIntoView({ block: "center" });
    find.focus();
  };

  const choose = (item: UserItem) => {
    close(true);
    go(item);
  };

  const render = () => {
    element.hidden = sent.length === 0;
    if (!current) return;
    now.replaceChildren(el("span", "ag-sent-line", lineOf(current)), el("span", "ag-sent-time", above === null ? "" : `${above + sent.indexOf(current) + 1}/${above + sent.length}`), icon("list"));
    if (!list.hidden) renderRows();
  };

  const mark = () => {
    const next = locate();
    if (next === current) return;
    current = next;
    render();
  };

  const refresh = () => {
    const next = view.shown().filter(isSent);
    const count = earlier.above();
    if (count === above && next.length === sent.length && next.every((item, index) => item === sent[index])) return mark();
    above = count;
    sent = next;
    current = locate();
    render();
  };

  const onScroll = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      mark();
    });
  };

  const arrow = (delta: 1 | -1, path: string, title: string) => {
    const button = el("button", "ag-sent-step");
    button.type = "button";
    button.title = title;
    button.setAttribute("aria-label", title);
    button.append(icon(path));
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => step(delta));
    return button;
  };

  now.type = "button";
  now.title = tr("chat.messages_you_sent");
  now.setAttribute("aria-expanded", "false");
  now.addEventListener("mousedown", (event) => event.preventDefault());
  now.addEventListener("click", () => (list.hidden ? open() : close(true)));
  find.type = "text";
  find.placeholder = tr("chat.search_sent_messages_2");
  find.spellcheck = false;
  find.addEventListener("input", () => {
    selected = null;
    renderRows();
  });
  find.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const items = matching();
    if (event.key === "Escape") close(true);
    else if (event.key === "Enter" && selected) choose(selected);
    else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const at = items.indexOf(selected!) + (event.key === "ArrowUp" ? -1 : 1);
      selected = items[Math.max(0, Math.min(items.length - 1, at))] ?? null;
      renderRows();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });
  list.hidden = true;
  list.append(find, rows);
  element.hidden = true;
  element.append(arrow(-1, "up", tr("chat.previous_sent_message")), arrow(1, "down", tr("chat.next_sent_message")), now, list);
  view.element.addEventListener("scroll", onScroll);

  return {
    element,
    refresh,
    step,
    dispose() {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", outside, true);
    },
  };
}
