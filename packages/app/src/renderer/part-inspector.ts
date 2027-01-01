import { tr } from "@handler/shared/i18n";
import { BESIDE_ONLY_PARTS, type PluginPartName } from "@handler/shared/plugin-api";
import { bridge } from "./bridge.js";
import { h } from "./layers.js";
import { partOwners } from "./parts.js";
import { registerAppAction } from "./plugin-host.js";
import "./part-inspector.css";

let stop: (() => void) | null = null;

function sampleOf(name: string): string {
  const place = BESIDE_ONLY_PARTS.includes(name) ? "before" : "wrap";
  return [`api.registerPart("${name}", {`, `  place: "${place}",`, "  create({ props, original }) {", `    const element = api.ui.h("div", { class: "my-part" }${place === "wrap" ? ", original" : ', "…"'});`, "    return { element, update(props) {} };", "  },", "});"].join("\n");
}

function start(): void {
  const frame = h("div", { class: "part-inspect-frame" });
  const card = h("div", { class: "part-inspect-card" });
  const cover = h("div", { class: "part-inspect" }, frame, card);
  let found: { element: HTMLElement; name: string } | null = null;
  const look = (x: number, y: number) => {
    cover.style.pointerEvents = "none";
    const under = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-part], [data-part-box]");
    cover.style.pointerEvents = "";
    const name = under?.dataset.part ?? under?.dataset.partBox;
    found = under && name ? { element: under, name } : null;
    frame.hidden = card.hidden = !found;
    if (!found) return;
    const box = found.element.getBoundingClientRect();
    Object.assign(frame.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const owners = partOwners(found.name, found.element);
    card.replaceChildren(
      h("strong", {}, found.name),
      h("span", {}, owners.length > 0 ? tr("plugins.changed_by", { names: owners.join(", ") }) : tr("plugins.nothing_changes_this_part")),
      h("pre", {}, sampleOf(found.name as PluginPartName)),
      h("span", {}, tr("plugins.click_to_copy")),
    );
    const own = card.getBoundingClientRect();
    card.style.left = `${Math.max(8, Math.min(x + 16, innerWidth - own.width - 8))}px`;
    card.style.top = `${y + 20 + own.height > innerHeight ? Math.max(8, y - own.height - 12) : y + 20}px`;
  };
  cover.addEventListener("mousemove", (event) => look(event.clientX, event.clientY));
  cover.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    stop?.();
  });
  cover.addEventListener("click", () => {
    if (found) bridge.writeClipboard(sampleOf(found.name));
    stop?.();
  });
  document.body.append(cover);
  frame.hidden = card.hidden = true;
  stop = () => {
    cover.remove();
    stop = null;
  };
}

export function stopInspector(): boolean {
  if (!stop) return false;
  stop();
  return true;
}

export function toggleInspector(): void {
  if (!stopInspector()) start();
}

export function initPartInspector(): void {
  registerAppAction("handler.parts.inspect", toggleInspector, { screen: true, title: tr("plugins.inspect_parts"), words: "inspect part plugin" });
}
