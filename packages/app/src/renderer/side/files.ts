import { tr } from "@handler/shared/i18n";
import type { PluginView, PluginViewContext } from "../plugin-host.js";
import { ansiToFragment, diffFragment } from "../kit/ansi.js";
import { el, keyName, pluginJson } from "../kit/call.js";
import { iconButton } from "../kit/icons.js";
import "../kit/panel.css";
import { ENTRY, PLUGIN_ID } from "./follow.js";

const KEYS = tr("side.for_items_for_pages_for_versions");

interface Item {
  n: number;
  t: string;
  src: string;
  name: string;
  kind: "image" | "doc" | "diff" | "text" | "cmd";
  snap?: string;
  png?: string | null;
  cmd?: string;
}

interface SideState {
  history: string;
  items: Item[];
  size: number;
  redraw: number;
  nav: string[];
}

interface FileData {
  mime: string;
  data?: string;
  text?: string;
}

function versions(items: Item[], index: number): { same: number[]; v: number } {
  const src = items[index]!.src;
  const same = items.map((item, k) => (item.src === src ? k : -1)).filter((k) => k >= 0);
  return { same, v: same.indexOf(index) };
}

export interface FilesView extends PluginView {
  shown(visible: boolean): void;
  step(delta: -1 | 1): void;
  title(): string | null;
}

export function createFiles(ctx: PluginViewContext, tabId: string): FilesView {
  const root = el("div", "pl-root");
  root.tabIndex = 0;
  const toolbar = el("div", "pl-toolbar");
  const bar = el("div", "pl-subtitle");
  const buttons = el("div", "pl-buttons");
  toolbar.append(bar, buttons);
  const notice = el("div", "pl-notice");
  const body = el("div", "pl-body");
  const footer = el("div", "pl-footer", KEYS);
  root.append(toolbar, notice, body, footer);

  let items: Item[] = [];
  let index = -1;
  let page = 0;
  let pages = 1;
  let known = { size: -1, redraw: 0, nav: "" };
  let mode: "item" | "list" | "diff" = "item";
  let listSel = 0;
  let disposed = false;
  let visible = false;
  let resume: (() => void) | null = null;
  let renderToken = 0;
  let lastWidth = 0;
  const files = new Map<string, Promise<FileData>>();
  const saved = ctx.saved as { size: number; index: number; page: number } | null;

  const call = <T>(args: string[]) => pluginJson<T>(ctx.host, PLUGIN_ID, ENTRY, args, { paneId: ctx.paneId });
  const file = (path: string) => {
    let found = files.get(path);
    if (!found) {
      found = call<FileData>(["file", path]);
      files.set(path, found);
    }
    return found;
  };

  const say = (text: string) => {
    notice.textContent = text;
  };

  const header = (extra = "") => {
    const item = items[index];
    if (!item) {
      bar.textContent = "";
      return;
    }
    const { same, v } = versions(items, index);
    const parts = [`${index + 1} / ${items.length}`, item.t.slice(5), item.name];
    if (same.length > 1) parts.push(tr("side.version_of", { v: v + 1, count: same.length }));
    if (extra) parts.push(extra);
    bar.textContent = parts.join("  ·  ");
  };

  const pageStep = () => Math.max(40, Math.floor(body.clientHeight * 0.92));

  const updatePages = () => {
    const max = body.scrollHeight - body.clientHeight;
    pages = max <= 1 ? 1 : Math.ceil(max / pageStep()) + 1;
    page = Math.min(page, pages - 1);
    header(pages > 1 ? tr("side.page_of", { page: page + 1, pages }) : "");
  };

  const scrollToPage = () => {
    const max = body.scrollHeight - body.clientHeight;
    body.scrollTop = page >= pages - 1 ? max : page * pageStep();
    header(pages > 1 ? tr("side.page_of", { page: page + 1, pages }) : "");
  };

  const showImage = async (item: Item, token: number) => {
    const data = await file(item.png!);
    if (token !== renderToken) return;
    const img = el("img", "pl-image");
    img.title = tr("side.click_to_see_the_actual_size");
    img.addEventListener("click", (event) => {
      const before = img.getBoundingClientRect();
      const x = (event.clientX - before.left) / before.width;
      const y = (event.clientY - before.top) / before.height;
      const actual = img.classList.toggle("actual");
      img.title = actual ? tr("side.click_to_fit_the_window") : tr("side.click_to_see_the_actual_size");
      const box = body.getBoundingClientRect();
      const now = img.getBoundingClientRect();
      body.scrollLeft += now.left + now.width * x - (box.left + box.width / 2);
      body.scrollTop += now.top + now.height * y - (box.top + box.height / 2);
      updatePages();
    });
    img.src = `data:${data.mime};base64,${data.data ?? ""}`;
    img.addEventListener("load", () => {
      if (token !== renderToken) return;
      const boxW = body.clientWidth;
      const boxH = body.clientHeight;
      const tall = item.kind === "doc" || (img.naturalHeight * boxW) / Math.max(1, img.naturalWidth) > boxH * 1.6;
      if (!tall) img.classList.add("fit");
      body.style.height = "";
      updatePages();
      scrollToPage();
    });
    body.replaceChildren(img);
  };

  const showText = async (item: Item, token: number) => {
    const pre = el("pre", "pl-pre");
    if (item.kind === "cmd") {
      pre.textContent = tr("side.this_command_left_no_output_open", { cmd: item.cmd ?? "" });
    } else {
      const data = await file(item.snap ?? item.src);
      if (token !== renderToken) return;
      pre.replaceChildren(item.kind === "diff" ? diffFragment(data.text ?? "") : ansiToFragment(data.text ?? ""));
    }
    body.replaceChildren(pre);
    updatePages();
    scrollToPage();
  };

  const render = () => {
    const token = ++renderToken;
    mode = "item";
    body.scrollTop = 0;
    toolbar.hidden = footer.hidden = items.length === 0;
    if (items.length === 0) {
      bar.textContent = "";
      body.replaceChildren(el("div", "view-empty", tr("side.no_files_here_yet_open_one")));
      return;
    }
    const item = items[index]!;
    header();
    const failed = (err: unknown) => {
      if (token === renderToken) body.replaceChildren(el("div", "pl-empty", tr("side.couldnt_open_it", { detail: err instanceof Error ? err.message : String(err) })));
    };
    if ((item.kind === "image" || item.kind === "doc") && item.png) void showImage(item, token).catch(failed);
    else void showText(item, token).catch(failed);
  };

  const showList = () => {
    mode = "list";
    renderToken += 1;
    bar.textContent = tr("side.list_to_select_enter_to_open");
    const rows = items.map((item, k) => {
      const { same, v } = versions(items, k);
      const row = el("div", `pl-row${k === listSel ? " selected" : ""}`);
      row.append(el("span", "pl-tag", String(k + 1)), el("span", "pl-main", item.name), el("span", "pl-detail", item.t.slice(5)));
      if (same.length > 1) row.append(el("span", "pl-tag", `v${v + 1}/${same.length}`));
      row.addEventListener("click", () => {
        index = k;
        page = 0;
        render();
      });
      return row;
    });
    body.replaceChildren(...rows);
    rows[listSel]?.scrollIntoView({ block: "center" });
  };

  const showDiff = async () => {
    const { same, v } = versions(items, index);
    const item = items[index]!;
    if (v === 0 || item.kind === "image" || item.kind === "cmd") {
      say(tr("side.theres_no_earlier_version_or_this"));
      return;
    }
    const before = items[same[v - 1]!]!;
    mode = "diff";
    const token = ++renderToken;
    const out = await call<{ text: string }>(["diff", before.snap ?? before.src, item.snap ?? item.src, `v${v}-${item.name}`, `v${v + 1}-${item.name}`]);
    if (token !== renderToken) return;
    const pre = el("pre", "pl-pre");
    pre.replaceChildren(ansiToFragment(out.text));
    body.replaceChildren(pre);
    body.scrollTop = 0;
    page = 0;
    updatePages();
  };

  const move = (dir: -1 | 1) => {
    if (items.length === 0) return;
    if (dir < 0 && index === 0) {
      say(items.length === 1 ? tr("side.this_is_the_first_item_its") : tr("side.this_is_the_first_item"));
      return;
    }
    if (dir > 0 && index === items.length - 1) {
      say(tr("side.this_is_the_last_latest_item"));
      return;
    }
    say("");
    index += dir;
    page = 0;
    render();
  };

  const apply = (state: SideState, first: boolean) => {
    const nav = state.nav.join(" ");
    const navChanged = !first && nav !== known.nav;
    if (state.size !== known.size) {
      const n = items.length;
      items = state.items;
      const back = first && saved?.size === state.size && saved.index < items.length ? saved : null;
      index = back?.index ?? (first ? items.length - 1 : Math.min(n, items.length - 1));
      page = back?.page ?? 0;
      render();
    } else if (state.redraw !== known.redraw) {
      render();
    }
    known = { size: state.size, redraw: state.redraw, nav };
    if (navChanged && state.nav[0] === "prev") move(-1);
    if (navChanged && state.nav[0] === "next") move(1);
  };

  const press = (key: string) => () => {
    handleKey(new KeyboardEvent("keydown", { key }));
    root.focus();
  };
  buttons.append(
    iconButton("prev", tr("side.previous_item"), "←", press("ArrowLeft")),
    iconButton("next", tr("side.next_item"), "→", press("ArrowRight")),
    iconButton("diff", tr("side.compare_with_the_previous_version"), "d", press("d")),
    iconButton("list", tr("side.list"), "L", press("L")),
    iconButton("open", tr("side.open"), "o", press("o")),
    iconButton("latest", tr("side.latest"), "G", press("G")),
  );

  const untilShown = () =>
    new Promise<void>((resolve) => {
      if (visible) resolve();
      else resume = resolve;
    });

  const loop = async () => {
    await untilShown();
    try {
      apply(await call<SideState>(["list", tabId]), true);
    } catch (err) {
      say(tr("side.couldnt_read_the_history", { detail: err instanceof Error ? err.message : String(err) }));
    }
    while (!disposed) {
      await untilShown();
      try {
        const state = await call<SideState>(["wait", tabId, String(known.size), String(known.redraw), known.nav, "25"]);
        if (!disposed) apply(state, false);
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  };
  void loop();

  const handleKey = (event: KeyboardEvent): boolean => {
    const key = keyName(event);
    if (mode === "list") {
      if (key === "up" || key === "k") listSel = Math.max(0, listSel - 1);
      else if (key === "down" || key === "j") listSel = Math.min(items.length - 1, listSel + 1);
      else if (key === "enter") {
        index = listSel;
        page = 0;
        render();
        return true;
      } else if (key === "esc" || key === "L" || key === "q") {
        render();
        return true;
      } else return true;
      showList();
      return true;
    }
    if (mode === "diff" && key === "esc") {
      render();
      return true;
    }
    if (key === "q") {
      ctx.close();
      return true;
    }
    if (items.length === 0) return ["left", "right", "up", "down"].includes(key);
    if (key === "left" || key === "h" || key === "p") move(-1);
    else if (key === "right" || key === "l" || key === "n") move(1);
    else if (key === "down" || key === "j" || key === "space" || key === "pgdn") {
      if (page >= pages - 1) say(tr("side.this_is_the_last_page_use"));
      else {
        page += 1;
        scrollToPage();
      }
    } else if (key === "up" || key === "k" || key === "b" || key === "pgup") {
      if (page === 0) say(tr("side.this_is_the_first_page_use"));
      else {
        page -= 1;
        scrollToPage();
      }
    } else if (key === "[" || key === "]") {
      const { same, v } = versions(items, index);
      index = same[key === "[" ? Math.max(0, v - 1) : Math.min(same.length - 1, v + 1)]!;
      page = 0;
      render();
    } else if (key === "G") {
      index = items.length - 1;
      page = 0;
      render();
    } else if (key === "L") {
      listSel = index;
      showList();
    } else if (key === "enter") {
      render();
    } else if (key === "d") {
      void showDiff();
    } else if (key === "o") {
      const item = items[index]!;
      void ctx.host.bridge.openPath(item.png ?? item.snap ?? item.src, null, null).then(say, (error: unknown) => say(error instanceof Error ? error.message : String(error)));
    } else return false;
    return true;
  };

  return {
    element: root,
    step: move,
    title: () => items[index]?.name ?? null,
    shown(next) {
      visible = next;
      if (!visible) return;
      resume?.();
      resume = null;
    },
    focus() {
      root.focus();
    },
    layout() {
      const width = root.clientWidth;
      if (width > 0 && Math.abs(width - lastWidth) > 20) {
        lastWidth = width;
        void call(["winsz", tabId, String(Math.round(width * window.devicePixelRatio)), String(Math.round(root.clientHeight * window.devicePixelRatio))]).catch(() => undefined);
      }
      if (mode === "item" && items.length > 0) updatePages();
    },
    handleKey,
    save: () => (items.length > 0 ? { size: known.size, index, page } : saved),
    dispose() {
      disposed = true;
      resume?.();
      renderToken += 1;
      root.remove();
    },
  };
}
