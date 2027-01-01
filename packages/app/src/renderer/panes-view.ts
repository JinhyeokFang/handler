import { nameOf } from "@handler/shared/talk/home";
import { tr } from "@handler/shared/i18n";
import { commandOutput } from "./panes/terminal.js";
import { sidePaneOf } from "./side/follow.js";
import { backTarget } from "./side/tab.js";
import { pickSessionFolder } from "./folders.js";
import type { LayoutNode, PaneInfo, PaneKind, SessionSnapshot, TabLayoutEvent } from "@handler/shared";
import type { CopyStatus } from "./copymode.js";
import { closePane, focusPane, newWorkspace, renamePane, split, toFileTab, toSide, zoom } from "./actions.js";
import { bridge } from "./bridge.js";
import { bridgeOf, machineOf } from "./far-panes.js";
import { focusedBrowser } from "./browser-view.js";
import { canCloneFrom, canClonePane, canMovePane, openCloneDialog } from "./clone.js";
import { contextMenu, focusLeft, h, type MenuItem } from "./layers.js";
import { createPaneRenderer, type PaneRenderer } from "./panes/registry.js";
import { keyText, prefixRhsLabel } from "./keys.js";
import { patch } from "./patch.js";
import { hasPart, livePart, part, steadyPart } from "./parts.js";
import { mountedElsewhere, placeholderFor } from "./pane-mounts.js";
import { pluginTextMenuItems } from "./plugin-host.js";
import { store } from "./store.js";
import { evenTiles, groupOf, joinPlan, roomNeeded, setRoom, setTileRatio, shapeOf, shownTabs, shownTile, sideAt, swapPlan, tabsIn, type Side, type Tile } from "./tab-pairs.js";

let area: HTMLElement;
let holder: HTMLElement;
let modeBar: HTMLElement;
export const renderers = new Map<string, PaneRenderer>();
const rightClickPassthrough = new Set<string>();

export function initPanes(paneArea: HTMLElement, hold: HTMLElement, bar: HTMLElement): void {
  area = paneArea;
  holder = hold;
  modeBar = bar;
  new ResizeObserver(([entry]) => setRoom(entry!.contentRect)).observe(area);
}

export function isRightClickPassthrough(paneId: string): boolean {
  return rightClickPassthrough.has(paneId);
}

const rendererKinds = new Map<string, PaneKind>();

export function rendererFor(paneId: string, kind?: PaneKind): PaneRenderer {
  let renderer = renderers.get(paneId);
  if (!renderer) {
    const info = store.pane(paneId);
    const made = kind ?? info?.kind ?? "terminal";
    renderer = createPaneRenderer(made, paneId, bridgeOf(paneId), info);
    rendererKinds.set(paneId, made);
    renderers.set(paneId, renderer);
    holder.appendChild(renderer.element);
  }
  return renderer;
}

export function disposeStaleRenderers(keep: Set<string>): void {
  for (const [paneId, renderer] of renderers) {
    const kind = store.pane(paneId)?.kind;
    if (!keep.has(paneId) || (kind && kind !== rendererKinds.get(paneId))) {
      renderer.dispose();
      renderer.element.remove();
      rendererKinds.delete(paneId);
      renderers.delete(paneId);
      rightClickPassthrough.delete(paneId);
    }
  }
}

function paneTitle(info: PaneInfo | undefined): string | null {
  if (!info) return null;
  if (info.label) return info.label;
  if (info.plugin?.title) return info.plugin.title;
  if (store.config.ui.show_agent_labels_on_pane_borders) return info.display_agent ?? info.agent ?? null;
  return null;
}

async function pasteInto(renderer: PaneRenderer): Promise<void> {
  const text = await bridge.readClipboard();
  const image = text ? null : await bridge.readClipboardImage();
  if (text) renderer.paste?.(text);
  else if (image) renderer.pasteFiles?.([new File([Uint8Array.from(atob(image.data), (ch) => ch.charCodeAt(0))], `clipboard.${image.extension}`)]);
  renderer.focus();
}

function paneMenu(paneId: string, x: number, y: number, messageUuid: string | null, terminalId: string, link: HTMLElement | null): void {
  const info = store.pane(paneId);
  const focused = store.focusedPaneId();
  const renderer = renderers.get(terminalId);
  const selected = renderer?.copySelection?.();
  const items: MenuItem[] = [];
  const linked = link && renderer?.linkPath?.(link);
  if (linked) items.push({ label: tr("side.open_in_a_tab"), action: () => toFileTab(paneId, linked.path, linked.line) });
  if (selected) items.push({ label: tr("window.copy"), action: () => bridge.writeClipboard(selected) }, ...pluginTextMenuItems(selected, terminalId));
  if (renderer?.pasteFiles) items.push({ label: tr("window.paste"), action: () => void pasteInto(renderer) });
  const output = commandOutput(terminalId);
  if (output) items.push({ label: tr("window.copy_command_output"), action: () => bridge.writeClipboard(output) });
  items.push({ label: tr("window.rename"), action: () => renamePane(paneId) });
  if (info?.label) items.push({ label: tr("window.remove_name"), action: () => void bridge.request("pane.rename", { pane_id: paneId, label: null }) });
  if (focused && focused !== paneId && store.pane(focused)?.tab_id === info?.tab_id) {
    items.push({ label: tr("window.swap_with_current_pane"), action: () => void bridge.request("pane.swap", { source_pane_id: focused, target_pane_id: paneId }) });
  }
  if (info?.kind === "agent") {
    if (canClonePane(paneId)) items.push({ label: tr("window.duplicate_session_2"), action: () => openCloneDialog({ paneId }) });
    if (canMovePane(paneId)) items.push({ label: tr("window.change_session_folder"), action: () => void pickSessionFolder(paneId) });
    if (messageUuid && canCloneFrom(paneId)) items.push({ label: tr("window.duplicate_from_here_2"), action: () => openCloneDialog({ paneId, messageUuid }) });
  }
  if (backTarget(store.snapshot, paneId)) items.push({ label: tr("window.move_to_the_side_panel"), action: () => toSide(paneId) });
  const passthrough = rightClickPassthrough.has(paneId);
  items.push(
    { label: tr("window.split_right"), action: () => split("right", paneId) },
    { label: tr("window.split_down"), action: () => split("down", paneId) },
    { label: tr("window.zoom"), action: () => zoom(paneId) },
    {
      label: passthrough ? tr("window.use_the_right_click_menu") : tr("window.pass_right_clicks_to_the_program"),
      action: () => {
        if (passthrough) rightClickPassthrough.delete(paneId);
        else rightClickPassthrough.add(paneId);
        void bridge.request("pane.input.set", { pane_id: paneId, right_click: passthrough ? "handler" : "pane" });
      },
    },
    { label: tr("window.close_pane"), action: () => closePane(paneId) },
  );
  contextMenu(x, y, items);
}

function startDividerDrag(event: MouseEvent, container: HTMLElement, node: Pick<Extract<LayoutNode, { type: "split" }>, "direction" | "ratio">, done: (ratio: number) => void): void {
  event.preventDefault();
  const first = container.children[0] as HTMLElement;
  const second = container.children[2] as HTMLElement;
  const rect = container.getBoundingClientRect();
  let ratio = node.ratio;
  const move = (e: MouseEvent) => {
    const raw = node.direction === "right" ? (e.clientX - rect.left) / rect.width : (e.clientY - rect.top) / rect.height;
    ratio = Math.min(0.95, Math.max(0.05, raw));
    first.style.flexGrow = String(ratio);
    second.style.flexGrow = String(1 - ratio);
  };
  const up = () => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    document.body.classList.remove("dragging", "drag-col", "drag-row");
    done(ratio);
  };
  document.body.classList.add("dragging", node.direction === "right" ? "drag-col" : "drag-row");
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
}

let pressed: { paneId: string; tabId: string; from: string; settled: SessionSnapshot | null } | null = null;

function focusedIn(layout: TabLayoutEvent): string {
  if (!pressed) return layout.focused_pane_id;
  const done = pressed.settled !== null && pressed.settled !== store.snapshot;
  if (done || layout.tab_id !== pressed.tabId || layout.focused_pane_id !== pressed.from || !store.pane(pressed.paneId)) pressed = null;
  return pressed?.paneId ?? layout.focused_pane_id;
}

function paintFocused(layout: TabLayoutEvent): void {
  const focused = focusedIn(layout);
  for (const pane of area.querySelectorAll<HTMLElement>(".pane")) pane.classList.toggle("focused", pane.dataset.paneId === focused);
}

function requestFocus(paneId: string): void {
  const layout = store.layout(store.focusedTab()?.tab_id);
  if (!layout || layout.tab_id !== store.pane(paneId)?.tab_id) return void focusPane(paneId);
  const mine = { paneId, tabId: layout.tab_id, from: layout.focused_pane_id, settled: null as SessionSnapshot | null };
  pressed = mine;
  paintFocused(layout);
  void focusPane(paneId).finally(() => {
    mine.settled = store.snapshot;
  });
}

function buildNode(node: LayoutNode, layout: TabLayoutEvent, path: string, mounted: PaneRenderer[]): HTMLElement {
  if (node.type === "split") {
    const container = h("div", { class: `split split-${node.direction}` });
    const first = buildNode(node.first, layout, `${path}0`, mounted);
    const second = buildNode(node.second, layout, `${path}1`, mounted);
    first.style.flexGrow = String(node.ratio);
    second.style.flexGrow = String(1 - node.ratio);
    const divider = h("div", { class: "divider" });
    if (store.config.ui.mouse_capture) divider.addEventListener("mousedown", (event) => startDividerDrag(event, container, node, (ratio) => void bridge.request("layout.set_split_ratio", { tab_id: layout.tab_id, path, ratio })));
    container.append(first, divider, second);
    return container;
  }
  const paneId = node.pane_id ?? "";
  const info = store.pane(paneId);
  const pane = h("div", { class: "pane", dataset: { paneId } });
  if (area.classList.contains("borders")) {
    pane.classList.add("has-title");
    const header = h("div", { class: "pane-title" }, h("span", { class: "pane-title-name" }), h("span", { class: "pane-title-place" }));
    fillHeader(header, paneId);
    header.addEventListener("mousedown", (event) => startPaneDrag(event, paneId));
    pane.append(titlePart(header, paneId));
  }
  const body = h("div", { class: "pane-body" });
  if (info?.restore_error) {
    body.append(
      h("div", { class: "pane-error" }, h("p", {}, info.restore_error), h("button", { type: "button", class: "st-button", onclick: () => void bridge.request("pane.restart", { pane_id: paneId }) }, tr("window.reopen"))),
    );
  } else {
    const renderer = rendererFor(paneId, info?.kind);
    if (info && renderer.update) renderer.update(info);
    if (mountedElsewhere(paneId)) body.appendChild(placeholderFor(paneId));
    else {
      body.appendChild(renderer.element);
      mounted.push(renderer);
    }
  }
  pane.append(body);
  pane.addEventListener("mousedown", () => {
    if (pressed || paneId !== store.focusedPaneId()) requestFocus(paneId);
  });
  pane.addEventListener("contextmenu", (event) => {
    if (event.defaultPrevented || !store.config.ui.mouse_capture) return;
    event.preventDefault();
    const target = event.target as HTMLElement;
    paneMenu(paneId, event.clientX, event.clientY, target.closest<HTMLElement>("[data-fork-uuid]")?.dataset.forkUuid ?? null, target.closest<HTMLElement>(".side-console")?.dataset.paneId ?? paneId, target.closest<HTMLElement>("[data-path]"));
  });
  return pane;
}

function sizeTiles(element: HTMLElement, tile: Tile): void {
  if (typeof tile === "string") return;
  const [first, second] = [element.firstElementChild, element.lastElementChild] as [HTMLElement, HTMLElement];
  if (element.dataset.ratio !== String(tile.ratio)) {
    element.dataset.ratio = String(tile.ratio);
    const least = tile.direction === "right" ? "minWidth" : "minHeight";
    first.style.flexGrow = String(tile.ratio);
    second.style.flexGrow = String(1 - tile.ratio);
    first.style[least] = `${roomNeeded(tile.first, tile.direction)}px`;
    second.style[least] = `${roomNeeded(tile.second, tile.direction)}px`;
  }
  sizeTiles(first, tile.first);
  sizeTiles(second, tile.second);
}

function buildTiles(tile: Tile, path: string, parts: Map<string, HTMLElement>): HTMLElement {
  if (typeof tile === "string") return parts.get(tile)!;
  const { direction } = tile;
  const [first, second] = [buildTiles(tile.first, `${path}0`, parts), buildTiles(tile.second, `${path}1`, parts)];
  const divider = h("div", { class: "divider" });
  const halves = h("div", { class: `split split-${direction} tab-halves` }, first, divider, second);
  if (!store.config.ui.mouse_capture) return halves;
  const tabId = tabsIn(tile)[0]!;
  divider.addEventListener("mousedown", (event) => {
    const before = Number(halves.dataset.ratio);
    halves.classList.add("resizing");
    startDividerDrag(event, halves, { direction, ratio: before }, (ratio) => {
      halves.classList.remove("resizing");
      if (ratio === before) return;
      const [one, two] = [first, second].map((part) => part.getBoundingClientRect()[direction === "right" ? "width" : "height"]) as [number, number];
      delete halves.dataset.ratio;
      setTileRatio(tabId, path, one / (one + two));
    });
  });
  divider.addEventListener("dblclick", () => evenTiles(tabId, path));
  return halves;
}

const WHOLE_EDGE_PX = 36;
const TILE_GAP_PX = 8;

interface TileAim {
  at(event: MouseEvent): (() => void) | null;
  clear(): void;
}

function aimTiles(tabId: string, marker: HTMLElement): TileAim {
  let last: { tab: string; side: Side | "center" } | null = null;
  const show = (box: DOMRect, side: Side | "center") => {
    const frame = marker.parentElement!.getBoundingClientRect();
    const across = side === "left" || side === "right" ? 0.5 : 1;
    const down = side === "up" || side === "down" ? 0.5 : 1;
    const left = box.left - frame.left + (side === "right" ? box.width / 2 : 0);
    const top = box.top - frame.top + (side === "down" ? box.height / 2 : 0);
    Object.assign(marker.style, { left: `${left}px`, top: `${top}px`, width: `${box.width * across}px`, height: `${box.height * down}px` });
    marker.classList.toggle("swap", side === "center");
    marker.classList.remove("hidden");
  };
  const clear = () => {
    last = null;
    marker.classList.add("hidden");
  };
  return {
    clear,
    at({ clientX, clientY }) {
      const shown = store.focusedTab()?.tab_id;
      const grouped = groupOf(shown) !== null;
      if (shown && grouped) {
        const box = area.getBoundingClientRect();
        const away: Record<Side, number> = { left: clientX - box.left, right: box.right - clientX, up: clientY - box.top, down: box.bottom - clientY };
        const side = (Object.keys(away) as Side[]).reduce((a, b) => (away[b] < away[a] ? b : a));
        const plan = away[side] < WHOLE_EDGE_PX ? joinPlan(tabId, shown, side, true) : null;
        if (plan) {
          last = null;
          show(box, side);
          return plan;
        }
      }
      const under = [...area.querySelectorAll<HTMLElement>("[data-tile-tab]")]
        .map((element) => ({ tab: element.dataset.tileTab!, box: element.getBoundingClientRect() }))
        .find(({ box }) => clientX >= box.left - TILE_GAP_PX && clientX <= box.right + TILE_GAP_PX && clientY >= box.top - TILE_GAP_PX && clientY <= box.bottom + TILE_GAP_PX);
      if (!under) {
        clear();
        return null;
      }
      const { tab, box } = under;
      const side = sideAt((clientX - box.left) / box.width, (clientY - box.top) / box.height, last?.tab === tab ? last.side : null, grouped);
      const plan = side === "center" ? swapPlan(tabId, tab) : joinPlan(tabId, tab, side);
      last = { tab, side };
      if (plan) show(box, side);
      else marker.classList.add("hidden");
      return plan;
    },
  };
}

export function offerTiles(tabId: string): () => void {
  const marker = h("div", { class: "pane-drop-marker hidden" });
  const cover = h("div", { class: "tab-drop-cover" }, marker);
  const aim = aimTiles(tabId, marker);
  cover.addEventListener("dragover", (event) => {
    if (aim.at(event)) event.preventDefault();
  });
  cover.addEventListener("dragleave", aim.clear);
  cover.addEventListener("drop", (event) => {
    event.preventDefault();
    aim.at(event)?.();
  });
  area.after(cover);
  return () => cover.remove();
}

const gitByCwd = new Map<string, string | null>();

function paneFolder(info: PaneInfo | undefined): string | null {
  return info?.foreground_cwd ?? info?.cwd ?? null;
}

function borrowedName(tabId: string | undefined): boolean {
  const name = store.tab(tabId)?.auto_label;
  return !!name && !!store.snapshot?.panes.some((pane) => pane.tab_id === tabId && pane.plugin?.title === name);
}

function fillHeader(header: HTMLElement, paneId: string): void {
  const info = store.pane(paneId);
  const cwd = info?.plugin ? null : paneFolder(info);
  const folder = cwd ? nameOf(cwd) : "";
  const branch = cwd ? gitByCwd.get(cwd) : null;
  const known = paneTitle(info) ?? (!info?.plugin && shownTabs().length > 1 && !borrowedName(info?.tab_id) ? store.tabName(store.tab(info?.tab_id)) : null);
  const name = known ?? folder;
  const machine = machineOf(paneId);
  const place = [machine?.label, known ? folder : null, branch].filter(Boolean).join(" · ");
  header.closest(".pane")?.classList.toggle("offline", machine?.online === false);
  const title = [cwd, branch].filter(Boolean).join(" · ");
  if (header.title !== title) header.title = title;
  for (const [selector, text] of [[".pane-title-name", name], [".pane-title-place", place]] as const) {
    const part = header.querySelector(selector)!;
    if (part.textContent !== text) part.textContent = text;
  }
  header.classList.toggle("has-branch", !!branch);
  header.classList.toggle("nameless", !name && !place);
}

function titlePart(header: HTMLElement, paneId: string): HTMLElement {
  const text = (selector: string) => header.querySelector(selector)?.textContent ?? "";
  return part("pane.title", paneId, header, () => ({ paneId, title: text(".pane-title-name"), place: text(".pane-title-place") }));
}

export function updatePaneHeaders(): void {
  for (const header of area?.querySelectorAll<HTMLElement>(".pane-title") ?? []) {
    const paneId = header.closest<HTMLElement>(".pane")?.dataset.paneId;
    if (!paneId) continue;
    fillHeader(header, paneId);
    if (hasPart("pane.title")) titlePart(header, paneId);
  }
}

export async function refreshPaneGit(): Promise<void> {
  const cwds = new Set((store.snapshot?.panes ?? []).map((p) => paneFolder(p)).filter((c): c is string => !!c));
  let changed = false;
  const read = await Promise.all([...cwds].map(async (cwd) => ({ cwd, branch: (await bridge.gitInfo(cwd))?.branch ?? null })));
  for (const { cwd, branch } of read) {
    if (gitByCwd.get(cwd) !== branch) changed = true;
    gitByCwd.set(cwd, branch);
  }
  if (changed) updatePaneHeaders();
}

type DropSide = "center" | "left" | "right" | "up" | "down";

let cancelDrag: (() => void) | null = null;

export function cancelPaneDrag(): boolean {
  if (!cancelDrag) return false;
  cancelDrag();
  return true;
}

function startPaneDrag(event: MouseEvent, paneId: string): void {
  if (event.button !== 0 || !store.config.ui.mouse_capture) return;
  const startX = event.clientX;
  const startY = event.clientY;
  let dragging = false;
  let drop: { paneId: string; side: DropSide } | null = null;
  const marker = h("div", { class: "pane-drop-marker hidden" });
  const source = area.querySelector<HTMLElement>(`.pane[data-pane-id="${paneId}"]`);
  const tabId = store.pane(paneId)?.tab_id;
  const aim = tabId && shownTabs().length > 1 && store.panesInLayout(store.layout(tabId)?.root).length === 1 ? aimTiles(tabId, marker) : null;
  let dropTile: (() => void) | null = null;
  const move = (e: MouseEvent) => {
    if (!dragging && Math.hypot(e.clientX - startX, e.clientY - startY) < 5) return;
    if (!dragging) {
      dragging = true;
      document.body.classList.add("pane-dragging");
      source?.classList.add("drag-source");
      area.appendChild(marker);
    }
    if (aim) {
      dropTile = aim.at(e);
      return;
    }
    const target = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>(".pane");
    const targetId = target?.dataset.paneId;
    if (!target || !targetId || targetId === paneId || store.pane(targetId)?.tab_id !== store.pane(paneId)?.tab_id) {
      drop = null;
      marker.classList.add("hidden");
      return;
    }
    const rect = target.getBoundingClientRect();
    const fx = (e.clientX - rect.left) / rect.width;
    const fy = (e.clientY - rect.top) / rect.height;
    const edges: [DropSide, number][] = [["left", fx], ["right", 1 - fx], ["up", fy], ["down", 1 - fy]];
    const [nearest, distance] = edges.reduce((a, b) => (b[1] < a[1] ? b : a));
    const side: DropSide = distance < 0.25 ? nearest : "center";
    drop = { paneId: targetId, side };
    const box = area.getBoundingClientRect();
    let { left, top, width, height } = rect;
    if (side === "left" || side === "right") width /= 2;
    if (side === "right") left += width;
    if (side === "up" || side === "down") height /= 2;
    if (side === "down") top += height;
    Object.assign(marker.style, { left: `${left - box.left}px`, top: `${top - box.top}px`, width: `${width}px`, height: `${height}px` });
    marker.classList.toggle("swap", side === "center");
    marker.classList.remove("hidden");
  };
  const finish = (apply: boolean) => {
    window.removeEventListener("mousemove", move, true);
    window.removeEventListener("mouseup", up, true);
    cancelDrag = null;
    document.body.classList.remove("pane-dragging");
    source?.classList.remove("drag-source");
    marker.remove();
    if (apply) dropTile?.();
    if (!apply || !dragging || !drop) return;
    if (drop.side === "center") void bridge.request("pane.swap", { source_pane_id: paneId, target_pane_id: drop.paneId });
    else void bridge.request("pane.dock", { pane_id: paneId, target_pane_id: drop.paneId, side: drop.side });
  };
  const up = () => finish(true);
  window.addEventListener("mousemove", move, true);
  window.addEventListener("mouseup", up, true);
  cancelDrag = () => finish(false);
}

function findNode(node: LayoutNode, paneId: string): LayoutNode | null {
  if (node.type === "pane") return node.pane_id === paneId ? node : null;
  return findNode(node.first, paneId) ?? findNode(node.second, paneId);
}

let lastSignature = "";
const lastElements = new Map<string, HTMLElement>();

function layoutSignature(root: LayoutNode, layout: TabLayoutEvent, showBorders: boolean): string {
  const panes = store.panesInLayout(root).map((paneId) => {
    const info = store.pane(paneId);
    return [paneId, info?.kind ?? null, info?.restore_error ?? null];
  });
  return JSON.stringify([layout.tab_id, root, showBorders, panes]);
}

function mountedInPlace(ids: string[]): boolean {
  if (ids.length !== lastElements.size) return false;
  return ids.every((paneId) => {
    const element = renderers.get(paneId)?.element;
    if (mountedElsewhere(paneId)) return !!area.querySelector(`.pane[data-pane-id="${paneId}"] .pane-elsewhere`);
    return !!element && element === lastElements.get(paneId) && area.contains(element);
  });
}

function parkRenderers(): void {
  for (const renderer of renderers.values()) {
    if (renderer.element.parentElement === holder || renderer.element.closest(".popup-frame, .side-console, .pane-mount")) continue;
    holder.appendChild(renderer.element);
  }
}

function tellShown(): void {
  for (const renderer of renderers.values()) renderer.shown?.((store.screen === null && area.contains(renderer.element)) || renderer.element.closest(".pane-mount") !== null);
}

export function renderPanes(force = false): void {
  if (!store.snapshot || !store.configPayload) return;
  paintPanes(force);
  tellShown();
  steadyPart("panes", "", area.parentElement!, () => ({ tabId: store.focusedTab()?.tab_id ?? null }));
}

window.addEventListener("handler:keep-panes", (event) => {
  for (const paneId of (event as CustomEvent<string[]>).detail) renderers.get(paneId)?.keep?.();
});

function paintPanes(force: boolean): void {
  const cfg = store.config.ui;
  const tab = store.focusedTab();
  const layout = store.layout(tab?.tab_id);
  const shown = shownTile();
  if (!layout || !shown) {
    parkRenderers();
    const start = hasPart("start") ? livePart("start", "", h("div", { class: "pane-start" }), () => ({ newTeam: newWorkspace })) : null;
    if (!start) area.replaceChildren();
    else if (area.firstChild !== start) area.replaceChildren(start);
    lastSignature = "";
    lastElements.clear();
    renderModeBar();
    return;
  }
  const { tile, path } = shown;
  const tabIds = tabsIn(tile);
  const layouts = tabIds.map((tabId) => store.layout(tabId) ?? layout);
  const paneCount = layouts.reduce((count, { root }) => count + store.panesInLayout(root).length, 0);
  const showBorders = paneCount > 1 ? cfg.pane_borders !== "off" : cfg.pane_borders === "always" && cfg.pane_outer_borders;
  area.classList.toggle("borders", showBorders);
  area.classList.toggle("gaps", cfg.pane_gaps && showBorders);
  area.classList.toggle("outer-borders", cfg.pane_outer_borders);
  area.classList.toggle("no-scrollbars", !cfg.pane_scrollbars);
  area.classList.toggle("dim-inactive", cfg.dim_inactive_panes && paneCount > 1 && tabIds.length === 1 && !sidePaneOf(store.snapshot, tab?.tab_id));
  const roots = layouts.map((shown) => (shown.zoomed ? (findNode(shown.root, shown.focused_pane_id) ?? shown.root) : shown.root));
  const paneIds = roots.flatMap((root) => store.panesInLayout(root));
  const signature = [shapeOf(tile), path, ...roots.map((root, at) => layoutSignature(root, layouts[at]!, showBorders))].join(" ");
  if (!force && signature === lastSignature && mountedInPlace(paneIds)) {
    sizeTiles(area.firstElementChild as HTMLElement, tile);
    updatePaneHeaders();
    paintFocused(layout);
    requestAnimationFrame(() => focusIfAway(focusedIn(layout)));
    renderModeBar();
    return;
  }
  parkRenderers();
  area.replaceChildren();
  const mounted: PaneRenderer[] = [];
  const parts = new Map(roots.map((root, at) => [tabIds[at]!, buildNode(root, layouts[at]!, "", mounted)]));
  for (const [tabId, part] of parts) part.dataset.tileTab = tabId;
  const tiles = buildTiles(tile, path, parts);
  sizeTiles(tiles, tile);
  area.appendChild(tiles);
  paintFocused(layout);
  lastSignature = signature;
  lastElements.clear();
  for (const paneId of paneIds) {
    const element = renderers.get(paneId)?.element;
    if (element) lastElements.set(paneId, element);
  }
  requestAnimationFrame(() => {
    for (const renderer of mounted) renderer.layout();
    focusIfAway(focusedIn(layout));
  });
  renderModeBar();
}

function usingPlugin(paneId: string): boolean {
  const active = document.activeElement;
  const mount = active?.closest<HTMLElement>(".pane-mount");
  if (mount) return mount.dataset.paneId === paneId || mount.closest(".mirror-stage") !== null;
  return !!active?.matches("input, textarea, select, [contenteditable]") && !active.closest("#panes") && active.closest("[data-part-view]") !== null;
}

function focusIfAway(paneId: string): void {
  if (store.screen || focusedBrowser() || usingPlugin(paneId)) return;
  if ((store.mode !== "terminal" && document.activeElement === document.body) || modeBar.contains(document.activeElement)) return;
  const focused = renderers.get(paneId);
  if (focused && !focused.holdsFocus?.() && !focused.element.contains(document.activeElement) && !document.querySelector(".layer-backdrop, .context-menu")) focused.focus();
}

export function focusCurrentPane(): void {
  if (store.screen || focusedBrowser()) return;
  const layout = store.layout(store.focusedTab()?.tab_id);
  const renderer = layout && renderers.get(focusedIn(layout));
  if (renderer && !focusLeft(renderer.element)) renderer.focus();
}

export function renderModeBar(copyStatus?: CopyStatus): void {
  if (!modeBar || !store.keymap) return;
  drawModeBar(copyStatus);
  steadyPart("mode-bar", "", modeBar, () => ({ mode: store.mode }));
}

function drawModeBar(copyStatus?: CopyStatus): void {
  const mode = store.mode;
  if (mode === "terminal") {
    modeBar.classList.add("hidden");
    modeBar.replaceChildren();
    return;
  }
  const km = store.keymap!;
  const name = (text: string, extra = "") => h("span", { class: `mode-name${extra}` }, text);
  const hint = (keys: string, label: string) => h("span", { class: "mode-hint" }, h("kbd", {}, keys), h("span", {}, label));
  const parts: HTMLElement[] = [];
  if (mode === "prefix") {
    parts.push(
      name(tr("window.commands")),
      hint("Esc", tr("window.cancel")),
      hint(keyText(km.prefixLabel), tr("window.type_as_is")),
      hint(keyText(prefixRhsLabel(km.actions.get("workspace_picker"))), tr("window.browse")),
      hint(keyText(prefixRhsLabel(km.actions.get("help"))), tr("window.shortcuts")),
    );
  } else if (mode === "navigate") {
    parts.push(name(tr("window.browse_2")), hint("Esc", tr("window.exit")), hint("↑/↓", tr("window.workspace_2")), hint("Tab", tr("window.pane")), hint(keyText(prefixRhsLabel(km.actions.get("help"))), tr("window.shortcuts")));
  } else if (mode === "resize") {
    parts.push(name(tr("window.resize"), " resize"), hint("h/l", tr("window.width")), hint("j/k", tr("window.height")), hint("Esc", tr("window.done")));
  } else if (mode === "copy" && copyStatus) {
    if (copyStatus.prompt !== null) {
      parts.push(name(tr("window.copy_mode")), h("span", { class: "mode-key" }, copyStatus.direction), copyStatus.prompt, hint("Enter", tr("window.find")), hint("Esc", tr("window.cancel")));
    } else {
      const match = copyStatus.current !== null ? ` ${copyStatus.current + 1}/${copyStatus.total}` : copyStatus.query ? " 0/0" : "";
      const clean = !copyStatus.query && !copyStatus.selecting;
      parts.push(
        name(tr("window.copy_mode")),
        hint("h/j/k/l w/b/e { }", tr("window.move")),
        hint("/ ?", tr("window.find")),
        hint("n/N", tr("window.next_previous", { match })),
        hint("v/Space", copyStatus.selecting ? tr("window.selecting") : tr("window.select")),
        hint("y/Enter", tr("window.copy")),
        hint(clean ? "q/Esc" : "Esc", clean ? tr("window.exit") : tr("window.deselect_q_to_exit")),
      );
    }
  } else {
    return;
  }
  patch(modeBar, parts);
  modeBar.classList.remove("hidden");
}
