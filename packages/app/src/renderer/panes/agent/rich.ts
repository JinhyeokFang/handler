import { tr } from "@handler/shared/i18n";
import { on } from "../../patch.js";
import { icon } from "./icons.js";

function copyButton(title: string, run: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ag-block-copy";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.append(icon("copy"));
  on(button, "mousedown", (event) => event.preventDefault());
  on(button, "click", (event) => {
    event.stopPropagation();
    run();
  });
  return button;
}

function framed(className: string, ...children: HTMLElement[]): HTMLElement {
  const frame = document.createElement("div");
  frame.className = className;
  frame.append(...children);
  return frame;
}

export function copyable(block: HTMLElement, title: string, copy: (text: string) => void): HTMLElement {
  const text = block.textContent ?? "";
  return framed("ag-block", block, copyButton(title, () => copy(text.replace(/\n+$/, ""))));
}

function cellsOf(table: HTMLTableElement): string {
  return [...table.rows].map((row) => [...row.cells].map((cell) => (cell.textContent ?? "").replace(/\s+/g, " ").trim()).join("\t")).join("\n");
}

export function dressBlocks(root: HTMLElement, copy: (text: string) => void): void {
  for (const pre of root.querySelectorAll<HTMLElement>("pre")) {
    const place = document.createComment("");
    pre.replaceWith(place);
    place.replaceWith(copyable(pre, tr("chat.copy_code"), copy));
  }
  for (const table of root.querySelectorAll<HTMLTableElement>("table")) {
    const text = cellsOf(table);
    const place = document.createComment("");
    table.replaceWith(place);
    place.replaceWith(framed("ag-block ag-block-table", framed("ag-block-scroll", table), copyButton(tr("chat.copy_table_pastes_straight_into_a"), () => copy(text))));
  }
}
