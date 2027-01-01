import css from "handler:approval-css";
import { onApprovalColors } from "./approval-colors.js";
import { loadApprovalFonts, MONO_FAMILY } from "./approval-fonts.js";
import { safeText, safeVar } from "./safe-vars.js";
import { approvalSheet } from "./themes/approval-sheet.js";

interface Dialog {
  readonly element: HTMLElement;
}

interface Place {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ApprovalBox {
  host: HTMLElement;
  root: ShadowRoot;
  safe: HTMLElement;
  up: boolean;
  natural: number;
  measured: string;
  place: string;
  stale: boolean;
}

const SEALED = ".ag-permission, .ag-plan, .ag-trust";
const OPEN = new URLSearchParams(location.search).has("open-approvals");
const FIXED: Record<string, string> = { all: "initial", display: "flex", "flex-direction": "column", flex: "0 1 auto", "min-height": "0", direction: "ltr", "unicode-bidi": "normal" };
const SIDE_PX = 20;
const BELOW_PX = 12;
const WIDEST_PX = 976;
const NARROWEST_PX = 40;
export const MOST_TALL = 0.72;
const LEAST_WIDE = 0.5;
const LEAST_TALL = 0.35;
const REMEASURE_MS = 1_000;
const boxes = new WeakMap<EventTarget, ApprovalBox>();
const live = new Set<ApprovalBox>();
const base = new CSSStyleSheet();
const chosen = new CSSStyleSheet();
let roomFor: (pane: HTMLElement) => boolean = () => true;
let turning = false;
let measuredAt = 0;
base.replaceSync(safeText(css).replaceAll(":root", ".ag-safe").replaceAll("@container ag-pane", "@container ").replaceAll("approval-mono", MONO_FAMILY));
chosen.insertRule(".ag-safe {}");

onApprovalColors((name, value) => (chosen.cssRules[0] as CSSStyleRule).style.setProperty(safeVar(name), value));

void loadApprovalFonts().then(() => live.forEach((box) => (box.stale = true)));

export function setApprovalRoom(run: typeof roomFor): void {
  roomFor = run;
}

function within(place: Place, pane: DOMRect): boolean {
  return place.left >= pane.left - 2 && place.top >= pane.top - 2 && place.left + place.width <= pane.right + 2 && place.top + place.height <= pane.bottom + 2;
}

const leastIn = (pane: DOMRect) => Math.min(pane.width, NARROWEST_PX);

function placeIn(pane: DOMRect, slot: DOMRect, natural: number): Place {
  const given: Place = { left: slot.left, top: slot.top, width: slot.width, height: slot.height };
  if (within(given, pane) && given.width >= Math.max(leastIn(pane), pane.width * LEAST_WIDE - SIDE_PX * 2) && given.height >= Math.min(natural - 2, pane.height * LEAST_TALL)) return given;
  const width = Math.min(Math.max(pane.width - SIDE_PX * 2, leastIn(pane)), WIDEST_PX);
  const height = Math.min(natural, pane.height * MOST_TALL);
  return { left: pane.left + (pane.width - width) / 2, top: pane.bottom - BELOW_PX - height, width, height };
}

function measure(box: ApprovalBox, width: number, pane: DOMRect): void {
  const key = `${Math.round(width)} ${Math.round(pane.width)} ${Math.round(pane.height)}`;
  if (!box.stale && box.measured === key) return;
  box.stale = false;
  box.measured = key;
  box.safe.style.width = `${width}px`;
  box.safe.style.height = "auto";
  box.natural = box.safe.getBoundingClientRect().height;
  box.place = "";
  box.host.style.setProperty("height", `${box.natural}px`, "important");
}

function lower(box: ApprovalBox): void {
  if (!box.up) return;
  box.up = false;
  box.place = "";
  box.measured = "";
  if (box.safe.matches(":popover-open")) box.safe.hidePopover();
  box.safe.classList.remove("up");
  for (const name of ["left", "top", "width", "height", "zoom"]) box.safe.style.removeProperty(name);
  box.host.style.setProperty("height", "auto", "important");
}

export function raise(box: ApprovalBox): void {
  if (!box.up) return;
  const inner = box.root.activeElement as HTMLElement | null;
  if (box.safe.matches(":popover-open")) box.safe.hidePopover();
  box.safe.showPopover();
  if (inner && box.root.activeElement !== inner) inner.focus({ preventScroll: true });
}

function settle(box: ApprovalBox): void {
  const { host, safe } = box;
  const pane = host.closest<HTMLElement>(".pane-agent");
  const room = pane?.getBoundingClientRect();
  const shown = pane && room && room.width > 0 && room.right > 0 && room.bottom > 0 && room.left < innerWidth && room.top < innerHeight && pane.checkVisibility({ visibilityProperty: true });
  if (!shown || !host.checkVisibility() || !roomFor(pane)) return lower(box);
  if (!box.up) {
    box.up = true;
    safe.classList.add("up");
  }
  if (!safe.matches(":popover-open")) safe.showPopover();
  const zoom = host.currentCSSZoom;
  if (Math.abs(safe.currentCSSZoom - 1) > 0.01) safe.style.zoom = String(1 / zoom);
  measure(box, Math.min(Math.max(host.getBoundingClientRect().width || room.width, leastIn(room)), room.width), room);
  const { left, top, width, height } = placeIn(room, host.getBoundingClientRect(), box.natural);
  const place = `${left} ${top} ${width} ${height}`;
  if (place === box.place) return;
  box.place = place;
  Object.assign(safe.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
}

function turn(): void {
  const now = performance.now();
  const again = now - measuredAt > REMEASURE_MS;
  if (again) measuredAt = now;
  for (const box of live) {
    if (!box.host.isConnected) {
      lower(box);
      live.delete(box);
      continue;
    }
    if (again) box.stale = true;
    settle(box);
  }
  turning = live.size > 0;
  if (turning) requestAnimationFrame(turn);
}

export function watchApproval(element: Element): void {
  const box = boxes.get(element);
  if (!box) return;
  live.add(box);
  settle(box);
  if (turning) return;
  turning = true;
  requestAnimationFrame(turn);
}

export function sealed<D extends Dialog>(dialog: D, accent: string | null = null): D {
  const { element } = dialog;
  if (!element.matches(SEALED)) return dialog;
  const host = document.createElement("div");
  const kind = ["permission", "plan", "trust"].find((each) => element.classList.contains(`ag-${each}`))!;
  host.className = `ag-sealed ag-sealed-${kind}`;
  for (const [name, value] of Object.entries(FIXED)) host.style.setProperty(name, value, "important");
  const root = host.attachShadow({ mode: OPEN ? "open" : "closed", delegatesFocus: true });
  const safe = document.createElement("div");
  safe.className = "ag-safe agent-text";
  safe.popover = "manual";
  if (accent) safe.style.setProperty(safeVar("--ag-accent"), accent);
  safe.append(element);
  root.append(safe);
  root.adoptedStyleSheets = [base, chosen, approvalSheet()];
  const box: ApprovalBox = { host, root, safe, up: false, natural: 0, measured: "", place: "", stale: true };
  const mark = () => {
    host.classList.toggle("ag-sealed-four", element.querySelectorAll(".ag-choice").length >= 4);
    host.classList.toggle("ag-sealed-noted", element.querySelector(".ag-note:not([hidden])") !== null);
    host.classList.toggle("ag-sealed-editing", element.querySelector(".ag-plan-editor:not([hidden])") !== null);
    box.stale = true;
  };
  mark();
  new MutationObserver(mark).observe(element, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
  for (const editor of element.querySelectorAll("textarea")) new ResizeObserver(() => (box.stale = true)).observe(editor);
  boxes.set(host, box);
  return { ...dialog, element: host };
}

interface SealedPick {
  text: string;
  float(element: HTMLElement): () => void;
  at(x: number, y: number): Element | null;
}

export function sealedPick(pane: Element): SealedPick | null {
  for (const box of live) {
    if (!pane.contains(box.host) || box.root.activeElement?.matches("input, textarea")) continue;
    const text = (box.root as ShadowRoot & { getSelection?(): Selection | null }).getSelection?.()?.toString();
    if (text) return { text, float: (element) => floatIn(box, element), at: (x, y) => box.root.elementFromPoint(x, y) };
  }
  return null;
}

function floatIn({ root }: ApprovalBox, element: HTMLElement): () => void {
  const layer = document.createElement("div");
  layer.className = "ag-safe agent-text floating";
  layer.popover = "manual";
  layer.append(element);
  root.append(layer);
  layer.showPopover();
  return () => layer.remove();
}

export function boxOf(element: EventTarget | null): ApprovalBox | null {
  return (element && boxes.get(element)) ?? null;
}

export function innerTarget<T extends EventTarget>(target: T | null): T | null {
  return ((boxOf(target)?.root.activeElement as unknown as T | undefined) ?? null) || target;
}
