import { boxOf, MOST_TALL, raise, type ApprovalBox } from "./approval-box.js";
import { onPluginCovers, type Hider } from "./plugin-cover.js";
import { SAFE_MODE } from "./themes/saved.js";
import { shownLook } from "./themes/index.js";

interface Surface {
  pane: HTMLElement;
  host: HTMLElement;
  shown: HTMLElement;
  box: ApprovalBox | null;
}

type Sheet = HTMLLinkElement | HTMLStyleElement;

const LOOK_MS = 500;
const KEEP_MS = 10_000;
const LEAST_PX = 20;
const AROUND_PX = 41;
const MOST_CHANGED_LINES = 40;
const OWN = "#app, #layout, #layers, #toasts, #title-bar, .safe-bar, .mirror-stage, .part-inspect, .theme-scene, .theme-stage";
const WORDS = ".ag-choice-label, .ag-dialog-title, .ag-dialog-question, .ag-dialog-call, .ag-dialog-desc, .ag-dialog-reason, .ag-pre, .ag-plan-body";

function surfaceOf(host: HTMLElement): Surface | null {
  const pane = host.closest<HTMLElement>(".pane-agent");
  if (!pane || pane.closest("[inert]") || !seen(pane)) return null;
  const box = boxOf(host);
  return { pane, host, box, shown: box?.safe ?? host };
}

function seen(element: Element, faded = true, room = { width: LEAST_PX, height: LEAST_PX }): boolean {
  const box = element.getBoundingClientRect();
  return element.checkVisibility({ visibilityProperty: true, opacityProperty: faded }) && box.width >= Math.min(LEAST_PX, room.width) && box.height >= Math.min(LEAST_PX, room.height);
}

function roomIn(pane: HTMLElement): { width: number; height: number } {
  const { width, height } = pane.getBoundingClientRect();
  return { width: width - AROUND_PX, height: height * MOST_TALL - 1 };
}

function shownPart(element: Element, outermost: Element): DOMRect | null {
  let { left, top, right, bottom } = element.getBoundingClientRect();
  for (let at = element.parentElement; at && at !== outermost; at = at.parentElement) {
    if (getComputedStyle(at).overflowY === "visible") continue;
    const box = at.getBoundingClientRect();
    [left, top, right, bottom] = [Math.max(left, box.left), Math.max(top, box.top), Math.min(right, box.right), Math.min(bottom, box.bottom)];
  }
  return right - left > 4 && bottom - top > 4 ? new DOMRect(left, top, right - left, bottom - top) : null;
}

function coverOn({ host, shown, box }: Surface): Element | null {
  const words = [...shown.querySelectorAll(box ? WORDS : ".ag-choice, button")];
  const lines = box ? [...shown.querySelectorAll(".ag-diff-row")].slice(0, MOST_CHANGED_LINES) : [];
  for (const element of [...words, ...lines]) {
    const part = shownPart(element, shown);
    if (!part) continue;
    for (const x of [part.left + 3, part.left + part.width / 2, part.right - 3]) {
      const top = document.elementFromPoint(x, part.top + part.height / 2);
      if (top && top !== host && !host.contains(top)) return top;
    }
  }
  return null;
}

function ownerOf(cover: Element): string | null {
  const part = cover.closest<HTMLElement>("[data-part-view], [data-part], .screen, .pane-agent, .pane-mount")?.dataset.partView;
  if (part) return part;
  return cover.closest(OWN) ? null : "";
}

function troubleOf(surface: Surface): string | null {
  if (!seen(surface.shown, !surface.box?.up, roomIn(surface.pane))) return "hidden";
  const cover = surface.box?.up === false ? null : coverOn(surface);
  const owner = cover && ownerOf(cover);
  if (owner === null) return surface.box && cover ? "under" : null;
  return `cover ${owner}`;
}

interface Given {
  sheet: CSSStyleSheet;
  hider: Hider;
}

function sheetsOf(): Given[] {
  const css = shownLook()?.css ?? [];
  return [...document.querySelectorAll<Sheet>('link[rel="stylesheet"], style')].flatMap((element): Given[] => {
    const sheet = element.sheet;
    if (!sheet || sheet.disabled) return [];
    if (element.dataset.plugin) return [{ sheet, hider: { plugin: element.dataset.plugin } }];
    if (element.id === "theme-look" || (element instanceof HTMLLinkElement && css.includes(element.href))) return [{ sheet, hider: "theme" }];
    return element.closest(".xterm") || element.getAttribute("href") === "renderer.css" ? [] : [{ sheet, hider: null }];
  });
}

function without(sheets: CSSStyleSheet[], surface: Surface): boolean {
  for (const sheet of sheets) sheet.disabled = true;
  const fine = troubleOf(surface) === null;
  for (const sheet of sheets) sheet.disabled = false;
  return fine;
}

function hiderOf(surface: Surface): Hider | undefined {
  const sheets = sheetsOf();
  const one = sheets.find(({ sheet }) => without([sheet], surface));
  if (one) return one.hider;
  return without(sheets.map(({ sheet }) => sheet), surface) ? null : undefined;
}

export function guardApprovals(): void {
  if (SAFE_MODE) return;
  const before = new WeakMap<Element, string>();
  const harmless = new WeakMap<Element, { trouble: string; until: number }>();
  setInterval(() => {
    for (const host of document.querySelectorAll<HTMLElement>(".ag-dialog-area > *")) {
      const surface = surfaceOf(host);
      const trouble = surface && troubleOf(surface);
      const again = trouble !== null && before.get(host) === trouble;
      before.set(host, trouble ?? "");
      if (!surface || !trouble) continue;
      if (!again) {
        if (surface.box && trouble !== "hidden") raise(surface.box);
        continue;
      }
      const known = harmless.get(host);
      if (known?.trouble === trouble && performance.now() < known.until) continue;
      const owner = trouble.startsWith("cover ") ? trouble.slice("cover ".length) : null;
      const hider = owner ? { plugin: owner } : hiderOf(surface);
      if (hider === undefined && trouble === "under") {
        harmless.set(host, { trouble, until: performance.now() + KEEP_MS });
        continue;
      }
      before.delete(host);
      onPluginCovers(hider ?? null);
      return;
    }
  }, LOOK_MS);
}
