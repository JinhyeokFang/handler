import { tr } from "@handler/shared/i18n";
import { icon } from "./icons.js";
import { el } from "./view.js";

export interface Lightbox {
  element: HTMLElement;
  readonly open: boolean;
  show(image: HTMLImageElement): void;
  close(): void;
  key(event: KeyboardEvent): boolean;
}

export function createLightbox(pictures: () => HTMLImageElement[], closed: () => void): Lightbox {
  const element = el("div", "ag-lightbox");
  const stage = el("div", "ag-lightbox-stage");
  const big = el("img");
  const count = el("span", "ag-lightbox-count");
  let sources: string[] = [];
  let at = 0;

  const render = () => {
    big.src = sources[at]!;
    stage.classList.remove("actual");
    big.title = tr("chat.click_to_see_the_actual_size");
    count.textContent = `${at + 1} / ${sources.length}`;
    nav.hidden = sources.length < 2;
  };
  const step = (delta: 1 | -1) => {
    at = Math.max(0, Math.min(sources.length - 1, at + delta));
    render();
  };
  const arrow = (delta: 1 | -1, title: string) => {
    const button = el("button", `ag-lightbox-step${delta < 0 ? " back" : ""}`);
    button.type = "button";
    button.title = title;
    button.setAttribute("aria-label", title);
    button.append(icon("chevron"));
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      step(delta);
    });
    return button;
  };
  const close = () => {
    if (element.hidden) return;
    element.hidden = true;
    big.removeAttribute("src");
    closed();
  };

  const nav = el("div", "ag-lightbox-nav");
  nav.append(arrow(-1, tr("chat.previous_image")), count, arrow(1, tr("chat.next_image")));
  nav.addEventListener("click", (event) => event.stopPropagation());
  big.addEventListener("click", (event) => {
    event.stopPropagation();
    const actual = stage.classList.toggle("actual");
    big.title = actual ? tr("chat.click_to_fit_the_window") : tr("chat.click_to_see_the_actual_size");
  });
  element.addEventListener("click", close);
  element.tabIndex = -1;
  element.hidden = true;
  stage.append(big);
  element.append(stage, nav);

  return {
    element,
    get open() {
      return !element.hidden;
    },
    show(image) {
      const shown = pictures();
      at = Math.max(0, shown.indexOf(image));
      sources = shown.length ? shown.map((each) => each.src) : [image.src];
      element.hidden = false;
      render();
      element.focus();
    },
    close,
    key(event) {
      if (event.key === "Escape" || event.key === " ") close();
      else if (event.key === "ArrowLeft") step(-1);
      else if (event.key === "ArrowRight") step(1);
      else return false;
      return true;
    },
  };
}
