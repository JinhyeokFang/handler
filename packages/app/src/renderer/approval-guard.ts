import { boxOf, type ApprovalBox } from "./approval-box.js";
import { onPluginCovers, type Hider } from "./plugin-cover.js";
import { shownLook } from "./themes/index.js";

interface Surface {
  host: HTMLElement;
  pane: HTMLElement;
  texts: HTMLElement[];
  holds(top: Element): boolean;
}

const LOOK_MS = 500;
const KEEP_MS = 10_000;
const LEAST_STRENGTH = 0.5;
const LEAST_PX = 20;
const LEAST_SCALE = 0.5;
const MOST_LEAN = 0.3;
const MOST_LEAN_DEGREES = 17;
const MOST_TEXTS = 40;
const OWN = "#app, #layout, #layers, #toasts, #title-bar, .safe-bar, .mirror-stage, .part-inspect, .theme-scene";
const TEXTS = ".ag-choice-label, .ag-dialog-title, .ag-dialog-question, .ag-dialog-call, .ag-dialog-desc, .ag-dialog-reason, .ag-pre, .ag-diff-row, .ag-plan-body";
const REACH = "@layer handler-reach { *, *::before, *::after { pointer-events: auto !important; } }";
const STILL = "@layer handler-still { *, *::before, *::after { transition: none !important; animation: none !important; } }";

function withStyle<T>(text: string, run: () => T): T {
  const style = document.createElement("style");
  style.textContent = text;
  document.head.prepend(style);
  try {
    return run();
  } finally {
    style.remove();
  }
}

function surfaceOf(host: HTMLElement): Surface | null {
  const pane = host.closest<HTMLElement>(".pane-agent");
  if (!pane || pane.closest("[inert]")) return null;
  const box = boxOf(host);
  const within: ApprovalBox["root"] | HTMLElement = box?.root ?? host;
  const texts = [...within.querySelectorAll<HTMLElement>(box ? TEXTS : ".ag-choice, button")].slice(0, MOST_TEXTS);
  return { host, pane, texts, holds: (top) => (box ? top === host : host.contains(top)) };
}

function seen(element: Element, within: Element | null): boolean {
  if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
  let strength = 1;
  for (let at: Element | null = element; at && at !== within; at = at.parentElement) strength *= Number(getComputedStyle(at).opacity);
  const box = element.getBoundingClientRect();
  return strength >= LEAST_STRENGTH && box.width >= LEAST_PX && box.height >= LEAST_PX;
}

function amount(filter: string, name: string): number | null {
  const found = new RegExp(`${name}\\(([\\d.]+)`).exec(filter)?.[1];
  return found === undefined ? null : Number(found);
}

function dims(filter: string): boolean {
  if (filter === "none") return false;
  const least = (name: string, limit: number) => (amount(filter, name) ?? 1) < limit;
  return filter.includes("url(") || (amount(filter, "blur") ?? 0) > 1 || least("opacity", LEAST_STRENGTH) || least("contrast", LEAST_STRENGTH) || least("brightness", LEAST_STRENGTH) || (amount(filter, "brightness") ?? 1) > 2;
}

function turned(style: CSSStyleDeclaration): boolean {
  if (Math.abs(parseFloat(style.rotate) || 0) > MOST_LEAN_DEGREES || style.scale.includes("-")) return true;
  const { a, b, d } = new DOMMatrixReadOnly(style.transform === "none" ? "" : style.transform);
  return a < LEAST_SCALE || d < LEAST_SCALE || Math.abs(b) > MOST_LEAN;
}

function pseudos(element: Element): boolean {
  return ["::before", "::after"].some((pseudo) => !/^(none|normal)$/.test(getComputedStyle(element, pseudo).content));
}

function nameOf(element: Element | null): string {
  return element?.id || element?.getAttribute("class") || element?.tagName || "nothing";
}

function bent({ host, pane }: Surface): string[] {
  const found: string[] = [];
  let inPane = true;
  let depth = 0;
  for (let at = host.parentElement; at; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (dims(style.filter)) found.push(`filter ${depth}`);
    if (turned(style)) found.push(`turned ${depth}`);
    if (inPane && (style.maskImage !== "none" || style.mixBlendMode !== "normal")) found.push(`mixed ${depth}`);
    if (at === pane) inPane = false;
    depth += 1;
  }
  if (pseudos(host)) found.push("drawn on it");
  if (host.offsetWidth > 0 && host.getBoundingClientRect().width / host.offsetWidth < LEAST_SCALE) found.push("small");
  return found;
}

function shownPart(element: HTMLElement, host: HTMLElement): DOMRect | null {
  let { left, top, right, bottom } = element.getBoundingClientRect();
  for (let at = element.parentElement; at && at !== host; at = at.parentElement) {
    if (getComputedStyle(at).overflowY === "visible") continue;
    const box = at.getBoundingClientRect();
    [left, top, right, bottom] = [Math.max(left, box.left), Math.max(top, box.top), Math.min(right, box.right), Math.min(bottom, box.bottom)];
  }
  return right - left > 4 && bottom - top > 4 ? new DOMRect(left, top, right - left, bottom - top) : null;
}

function paints(element: Element): boolean {
  const style = getComputedStyle(element);
  const alpha = /^rgba\(.*,\s*([\d.]+)\)$/.exec(style.backgroundColor)?.[1];
  return style.backgroundImage !== "none" || element instanceof HTMLImageElement || (alpha === undefined ? true : Number(alpha) > LEAST_STRENGTH) || [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== "");
}

function ownerOf(cover: Element): string | null {
  const part = cover.closest<HTMLElement>("[data-part-view], [data-part], .screen, .pane-agent, .pane-mount")?.dataset.partView;
  if (part) return part;
  return cover.closest(OWN) ? null : "";
}

function inView(element: Element): boolean {
  const { left, top, width, height } = element.getBoundingClientRect();
  const [x, y] = [left + width / 2, top + height / 2];
  return x > 0 && y > 0 && x < innerWidth && y < innerHeight;
}

function covers({ host, pane, texts, holds }: Surface): string[] {
  const points = texts.flatMap((element) => {
    const box = shownPart(element, host);
    return box ? [box.left + 3, box.left + box.width / 2, box.right - 3].map((x) => [x, box.top + box.height / 2] as const) : [];
  });
  if (points.length === 0) return ["nothing to see"];
  const near = (each: Element) => pane.contains(each) || each.contains(host);
  const found = new Set<string>();
  const open: (readonly [number, number])[] = [];
  for (const [x, y] of points) {
    const top = document.elementFromPoint(x, y);
    const owner = top && !holds(top) ? ownerOf(top) : null;
    if (owner !== null) found.add(`cover ${owner}`);
    else if (!top) inView(pane) && found.add("out of the window");
    else if (near(top)) {
      if (!holds(top)) found.add(`under ${nameOf(top)}`);
      open.push([x, y]);
    }
  }
  withStyle(REACH, () => {
    for (const [x, y] of open) {
      const stack = document.elementsFromPoint(x, y);
      for (const each of stack.slice(0, Math.max(stack.findIndex(holds), 0))) {
        if (pseudos(each) && (near(each) || each.parentElement === document.body)) found.add(`drawn on ${nameOf(each)}`);
        if (!paints(each)) continue;
        const owner = ownerOf(each);
        if (owner !== null) found.add(`cover ${owner}`);
        else if (near(each)) found.add(`under ${nameOf(each)}`);
      }
    }
  });
  return [...found];
}

function troubles(surface: Surface): string[] {
  const { host, pane } = surface;
  if (!seen(pane, null)) return [];
  if (!seen(host, pane)) return ["hidden", ...bent(surface)];
  return [...bent(surface), ...covers(surface)];
}

function hiderIn(surface: Surface): Hider | undefined {
  const before = troubles(surface);
  for (const sheet of document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>('link[rel="stylesheet"], style')) {
    const plugin = sheet.dataset.plugin;
    const themed = sheet.id === "theme-look" || (sheet instanceof HTMLLinkElement && (shownLook()?.css.includes(sheet.href) ?? false));
    if ((!plugin && !themed) || sheet.disabled) continue;
    sheet.disabled = true;
    const now = troubles(surface);
    sheet.disabled = false;
    if (before.some((each) => !now.includes(each))) return plugin ? { plugin } : "theme";
  }
  return undefined;
}

function hiderOf(surface: Surface, found: string[]): Hider | undefined {
  const owner = found.find((each) => each.startsWith("cover "))?.slice("cover ".length);
  if (owner) return { plugin: owner };
  const hider = hiderIn(surface) ?? withStyle(STILL, () => hiderIn(surface));
  if (hider !== undefined) return hider;
  return owner === "" || found.includes("hidden") ? null : undefined;
}

export function guardApprovals(): void {
  const before = new WeakMap<Element, string>();
  const harmless = new WeakMap<Element, { found: string; until: number }>();
  setInterval(() => {
    for (const host of document.querySelectorAll<HTMLElement>(".ag-dialog-area > *")) {
      const surface = surfaceOf(host);
      const found = surface ? troubles(surface) : [];
      const now = found.join("|");
      const again = now !== "" && before.get(host) === now;
      before.set(host, now);
      const known = harmless.get(host);
      if (!surface || !again || (known?.found === now && performance.now() < known.until)) continue;
      const hider = hiderOf(surface, found);
      if (hider === undefined) {
        harmless.set(host, { found: now, until: performance.now() + KEEP_MS });
        continue;
      }
      before.delete(host);
      onPluginCovers(hider);
      return;
    }
  }, LOOK_MS);
}
