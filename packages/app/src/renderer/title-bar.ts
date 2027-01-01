import { osName } from "@handler/shared/os-name";
import { bridge } from "./bridge.js";
import { h } from "./layers.js";

export function drawTitleBar(): void {
  document.body.classList.add(`os-${osName}`);
  const menus = bridge.menuBar();
  if (menus.length === 0) return;
  document.body.classList.add("menu-in-window");
  const buttons = menus.map((label, index) => h("button", { class: "title-menu", type: "button", tabindex: "-1", "aria-haspopup": "menu", onclick: () => open(index) }, label));
  const open = async (index: number) => {
    const button = buttons[index]!;
    const { left, bottom } = button.getBoundingClientRect();
    button.classList.add("open");
    await bridge.openMenu(index, left, bottom);
    button.classList.remove("open");
  };
  for (const button of buttons) button.addEventListener("mousedown", (event) => event.preventDefault());
  document.body.prepend(h("header", { id: "title-bar" }, ...buttons));
}
