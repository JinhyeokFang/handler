import { tr } from "@handler/shared/i18n";
import type { Terminal } from "@xterm/xterm";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { h } from "../layers.js";
import { FOUND } from "../theme.js";

const HIGHLIGHT_LIMIT = 5000;

const decorations = () => ({ matchBackground: FOUND.all, matchOverviewRuler: FOUND.all, activeMatchBackground: FOUND.now, activeMatchColorOverviewRuler: FOUND.now });

export interface SavedFind {
  query: string;
  caseSensitive: boolean;
  focused: boolean;
}

export interface TerminalFind {
  open(): void;
  save(): SavedFind | null;
  restore(saved: SavedFind | null): void;
}

export function createTerminalFind(term: Terminal, container: HTMLElement): TerminalFind {
  const search = new SearchAddon({ highlightLimit: HIGHLIGHT_LIMIT });
  term.loadAddon(search);
  let caseSensitive = false;
  let opened = false;
  const input = h("input", { class: "terminal-find-input", type: "text", spellcheck: "false", placeholder: tr("terminal.find"), dataset: { carried: "" } });
  const count = h("span", { class: "terminal-find-count" });
  const button = (label: string, title: string, action: () => void) => {
    const el = h("button", { class: "terminal-find-button", type: "button", title }, label);
    el.addEventListener("mousedown", (event) => event.preventDefault());
    el.addEventListener("click", action);
    return el;
  };
  const options = (incremental: boolean): ISearchOptions => ({ caseSensitive, incremental, decorations: decorations() });
  const refresh = () => {
    if (input.value) {
      search.findPrevious(input.value, options(true));
      return;
    }
    search.clearDecorations();
    term.clearSelection();
    count.textContent = "";
  };
  const step = (direction: "previous" | "next") => {
    if (!input.value) return;
    if (direction === "previous") search.findPrevious(input.value, options(false));
    else search.findNext(input.value, options(false));
  };
  const hide = () => {
    opened = false;
    bar.remove();
    search.clearDecorations();
  };
  const close = () => {
    hide();
    term.focus();
  };
  const caseButton = button("Aa", tr("terminal.match_case"), () => {
    caseSensitive = !caseSensitive;
    caseButton.classList.toggle("active", caseSensitive);
    search.clearDecorations();
    refresh();
  });
  const bar = h(
    "div",
    { class: "terminal-find" },
    input,
    count,
    caseButton,
    button("↑", tr("terminal.previous_result_enter"), () => step("previous")),
    button("↓", tr("terminal.next_result_shift_enter"), () => step("next")),
    button("×", tr("terminal.close_esc"), close),
  );
  search.onDidChangeResults(({ resultIndex, resultCount }) => {
    if (!input.value) return;
    const total = resultCount >= HIGHLIGHT_LIMIT ? `${HIGHLIGHT_LIMIT}+` : String(resultCount);
    count.textContent = resultIndex >= 0 ? `${resultIndex + 1}/${total}` : total;
    bar.classList.toggle("no-match", resultCount === 0);
  });
  input.addEventListener("input", refresh);
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") step(event.shiftKey ? "next" : "previous");
    else if (event.key === "Escape") close();
    else if (event.metaKey && event.code === "KeyF") input.select();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  return {
    open() {
      if (!opened) {
        opened = true;
        container.append(bar);
        term.clearSelection();
        refresh();
      }
      input.focus();
      input.select();
    },
    save: () => (opened ? { query: input.value, caseSensitive, focused: document.activeElement === input } : null),
    restore(saved) {
      if (!saved) {
        if (bar.contains(document.activeElement)) close();
        else if (opened) hide();
        return;
      }
      ({ caseSensitive } = saved);
      caseButton.classList.toggle("active", caseSensitive);
      if (input.value !== saved.query) input.value = saved.query;
      if (!opened) container.append(bar);
      opened = true;
      search.clearDecorations();
      if (saved.query) search.findPrevious(saved.query, options(true));
      else count.textContent = "";
      if (saved.focused) input.focus();
    },
  };
}
