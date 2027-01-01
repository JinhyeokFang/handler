import { tr } from "@handler/shared/i18n";
import { on } from "../../patch.js";
import { icon } from "./icons.js";
import { el } from "./view.js";

const GAP = 10;
const EDGE = 8;

export interface SealedPlace {
  float(element: HTMLElement): () => void;
  at(x: number, y: number): Element | null;
}

export interface SelectionMenu {
  show(x: number, y: number): void;
  dismiss(): boolean;
  dispose(): void;
}

export function createSelectionMenu(pane: HTMLElement, selected: () => string | null, repliable: () => boolean, onCopy: (text: string) => void, onReply: (text: string) => void, replyLabel = tr("chat.reply"), sealedIn: () => SealedPlace | null = () => null): SelectionMenu {
  const menu = el("div", "ag-select-menu");
  menu.hidden = true;
  menu.setAttribute("role", "menu");
  on(menu, "mousedown", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });

  let sink: (() => void) | null = null;
  let sealed: SealedPlace | null = null;
  const hide = () => {
    menu.hidden = true;
    sink?.();
    sink = sealed = null;
  };
  const choice = (name: string, label: string, run: (text: string) => void): HTMLButtonElement => {
    const button = el("button", "ag-select-choice");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.append(icon(name), el("span", undefined, label));
    on(button, "click", (event) => {
      event.stopPropagation();
      const text = selected();
      hide();
      window.getSelection()?.removeAllRanges();
      if (text?.trim()) run(text);
    });
    return button;
  };
  const reply = choice("reply", replyLabel, onReply);
  menu.append(choice("copy", tr("chat.copy"), onCopy), reply);
  pane.append(menu);

  const follow = () => {
    if (!menu.hidden && !selected()?.trim()) hide();
  };
  const outside = (event: MouseEvent) => {
    if (!menu.contains(sealed ? sealed.at(event.clientX, event.clientY) : (event.target as Node))) hide();
  };
  document.addEventListener("selectionchange", follow);
  window.addEventListener("mousedown", outside, true);
  pane.addEventListener("wheel", hide, { passive: true });

  return {
    show(x, y) {
      if (!selected()?.trim()) return;
      hide();
      sealed = sealedIn();
      if (sealed) {
        const off = sealed.float(menu);
        sink = () => {
          pane.append(menu);
          off();
        };
      }
      reply.hidden = !repliable();
      menu.hidden = false;
      const box = pane.getBoundingClientRect();
      const [left, above] = sealed ? [box.left, box.top] : [0, 0];
      const { offsetWidth: width, offsetHeight: height } = menu;
      const below = y - box.top + GAP;
      const top = below + height + EDGE <= box.height ? below : y - box.top - height - GAP;
      menu.style.left = `${left + Math.max(EDGE, Math.min(x - box.left - width / 2, box.width - width - EDGE))}px`;
      menu.style.top = `${above + Math.max(EDGE, top)}px`;
    },
    dismiss() {
      if (menu.hidden) return false;
      hide();
      window.getSelection()?.removeAllRanges();
      return true;
    },
    dispose() {
      document.removeEventListener("selectionchange", follow);
      window.removeEventListener("mousedown", outside, true);
      menu.remove();
    },
  };
}
