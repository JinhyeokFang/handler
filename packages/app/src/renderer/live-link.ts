import { tr } from "@handler/shared/i18n";
import { h } from "./layers.js";
import { caretTops, type LiveLink } from "./live-document.js";

const OPENING = /\[\[([^\[\]\n]*)$/;
const BELOW = 26;

export interface LinkFinder {
  look(area: HTMLTextAreaElement): void;
  key(name: string): boolean;
}

export function createLinkFinder(host: HTMLElement, find: (query: string) => LiveLink[], current: (area: HTMLTextAreaElement) => boolean): LinkFinder {
  const box = h("div", { class: "live-links", role: "listbox" });
  let area: HTMLTextAreaElement | null = null;
  let rows: LiveLink[] = [];
  let at = 0;

  function close(): void {
    area = null;
    box.remove();
  }

  function choose(row: LiveLink): void {
    if (!area) return;
    const typed = OPENING.exec(area.value.slice(0, area.selectionStart));
    const field = area;
    close();
    if (!typed) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(typed.index, field.selectionStart);
    document.execCommand("insertText", false, row.text);
  }

  function paint(): void {
    box.replaceChildren(
      ...(rows.length === 0 ? [h("p", { class: "dash-empty" }, tr("livelink.no_results"))] : []),
      ...rows.map((row, index) => h("button", { class: `live-link-row${index === at ? " selected" : ""}`, type: "button", tabindex: "-1", role: "option", onclick: () => choose(row) }, h("span", {}, row.title), h("span", { class: "live-link-note" }, row.note))),
    );
    box.children[at]?.scrollIntoView({ block: "nearest" });
  }

  box.addEventListener("mousedown", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  box.addEventListener("click", (event) => event.stopPropagation());

  return {
    look(field) {
      const typed = OPENING.exec(field.value.slice(0, field.selectionStart));
      if (!typed) return close();
      area = field;
      rows = find(typed[1]!.trim());
      at = 0;
      const line = field.getBoundingClientRect().top + caretTops(field, [typed.index])[0]! - host.getBoundingClientRect().top + host.scrollTop;
      box.style.top = `${line + BELOW}px`;
      field.addEventListener("blur", close, { once: true });
      host.append(box);
      paint();
    },
    key(name) {
      if (!area || !current(area)) return false;
      if (name === "Escape") close();
      else if (rows.length === 0) return false;
      else if (name === "ArrowDown" || name === "ArrowUp") {
        at = (at + (name === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
        paint();
      } else if (name === "Enter" || name === "Tab") choose(rows[at]!);
      else return false;
      return true;
    },
  };
}
