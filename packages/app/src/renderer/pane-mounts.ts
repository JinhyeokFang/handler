import { tr } from "@handler/shared/i18n";
import type { PluginPaneMount } from "@handler/shared/plugin-api";
import { h } from "./layers.js";

interface Mount {
  element: HTMLElement;
}

interface Rooms {
  place(paneId: string): { element: HTMLElement; layout(): void; focus(): void } | null;
  park(element: HTMLElement): void;
  changed(): void;
  focusPane(paneId: string): void;
}

const mounts = new Map<string, Mount[]>();
let rooms: Rooms;

export function initPaneMounts(value: Rooms): void {
  rooms = value;
}

export function mountedElsewhere(paneId: string): boolean {
  return mounts.has(paneId);
}

export function mountedPaneIds(): string[] {
  return [...mounts].flatMap(([paneId, list]) => (list.at(-1)!.element.isConnected ? [paneId] : []));
}

export function placeholderFor(paneId: string): HTMLElement {
  const button = h("button", { type: "button", class: "st-button" }, tr("plugins.go_to_the_pane"));
  button.addEventListener("click", () => rooms.focusPane(paneId));
  return h("div", { class: "pane-elsewhere" }, h("p", {}, tr("plugins.shown_in_another_place")), button);
}

function settle(paneId: string): void {
  const top = mounts.get(paneId)?.at(-1);
  const renderer = rooms.place(paneId);
  if (!top || !renderer) return;
  if (renderer.element.parentElement !== top.element) top.element.replaceChildren(renderer.element);
  requestAnimationFrame(() => top.element.isConnected && renderer.layout());
}

export function settlePaneMounts(): void {
  for (const paneId of mounts.keys()) settle(paneId);
}

export function mountPane(paneId: string): PluginPaneMount {
  const mount: Mount = { element: h("div", { class: "pane-mount", dataset: { paneId } }) };
  mount.element.addEventListener("mousedown", () => rooms.focusPane(paneId));
  mounts.set(paneId, [...(mounts.get(paneId) ?? []), mount]);
  settle(paneId);
  rooms.changed();
  return {
    element: mount.element,
    focus: () => rooms.place(paneId)?.focus(),
    dispose() {
      const list = mounts.get(paneId);
      if (!list?.includes(mount)) return;
      const left = list.filter((other) => other !== mount);
      if (left.length > 0) mounts.set(paneId, left);
      else mounts.delete(paneId);
      mount.element.remove();
      const pane = rooms.place(paneId)?.element;
      if (left.length > 0) settle(paneId);
      else if (pane?.parentElement === mount.element) rooms.park(pane);
      rooms.changed();
    },
  };
}
