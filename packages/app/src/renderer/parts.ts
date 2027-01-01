import { BESIDE_ONLY_PARTS, MIDDLE_ORDER, type Dispose, type PluginPart, type PluginPartName, type PluginPartPlace, type PluginPartProps, type PluginPartView } from "@handler/shared/plugin-api";
import { h } from "./layers.js";
import { planParts, type Placed } from "./part-order.js";
import { holdExtra, morph } from "./patch.js";
import { hostFor, reportPluginError } from "./plugin-host.js";
import "./parts.css";

interface Registered extends Placed {
  part: PluginPart;
  broken: boolean;
}

interface Made {
  release: Dispose;
  from: Registered;
  view: PluginPartView;
  slot: HTMLElement;
}

interface ShowOptions {
  steady?: boolean;
  screen?: boolean;
}

const registered = new Map<PluginPartName, Registered[]>();
const boxes = new Map<string, PartBox>();
const changedListeners = new Set<(name: PluginPartName) => void>();
const SWEEP_MS = 1_000;
let sweeping = false;
let settling = false;

function standIn(key: string): HTMLElement {
  return h("div", { class: "part-box", dataset: { key, own: key } });
}

class PartBox {
  readonly element: HTMLElement;
  private readonly park = h("div", { class: "part-park", inert: "" });
  private readonly made = new Map<Registered, Made>();
  private original: HTMLElement | null = null;
  private arranged = "";

  constructor(
    readonly name: PluginPartName,
    readonly key: string,
  ) {
    this.element = standIn(key);
    this.element.dataset.partBox = name;
  }

  show(props: PluginPartProps[PluginPartName], original: HTMLElement, { screen = false, steady = false }: ShowOptions): void {
    const before = this.original;
    this.original = before && before !== original && !steady && !original.isConnected ? morph(before, original) : original;
    if (before && before !== this.original) {
      holdExtra(before, [], []);
      before.remove();
    }
    const live = (registered.get(this.name) ?? []).filter((one) => !one.broken && this.wanted(one, props));
    const plan = planParts(live);
    const used = [plan.base, ...plan.wraps, ...plan.before, ...plan.after, ...plan.start, ...plan.end].filter((one): one is Registered => one !== null);
    for (const [one, made] of [...this.made]) if (!used.includes(one)) this.drop(one, made);
    let failed = false;
    for (const one of used) {
      const made = this.made.get(one);
      if (made) failed = !this.attempt(one, () => made.view.update?.(props as never)) || failed;
      else failed = !this.make(one, props) || failed;
    }
    if (failed) return this.show(props, this.original, { screen, steady });
    this.element.classList.toggle("screen", screen);
    this.element.hidden = this.original.classList.contains("hidden");
    this.arrange(plan);
  }

  private wanted(one: Registered, props: PluginPartProps[PluginPartName]): boolean {
    let answer = true;
    const fine = this.attempt(one, () => (answer = one.part.when?.(props as never) ?? true));
    return fine && answer;
  }

  private attempt(one: Registered, run: () => unknown): boolean {
    try {
      run();
      return true;
    } catch (error) {
      one.broken = true;
      const made = this.made.get(one);
      if (made) this.drop(one, made);
      reportPluginError(one.owner, `part ${this.name}`, error);
      queueMicrotask(() => changedListeners.forEach((listener) => listener(this.name)));
      return false;
    }
  }

  private make(one: Registered, props: PluginPartProps[PluginPartName]): boolean {
    const slot = h("div", { class: "part-slot" });
    const { host, release } = hostFor(one.owner);
    const fine = this.attempt(one, () => {
      const view = one.part.create({ name: this.name, props: props as never, original: slot, host });
      if (!(view?.element instanceof HTMLElement)) throw new Error("create must return { element }");
      view.element.dataset.partView = one.owner;
      this.made.set(one, { from: one, view, slot, release });
    });
    if (!fine) release();
    return fine;
  }

  private drop(one: Registered, { view, release }: Made): void {
    this.made.delete(one);
    this.arranged = "";
    try {
      view.dispose?.();
    } catch (error) {
      reportPluginError(one.owner, `part ${this.name}`, error);
    }
    release();
    view.element.remove();
  }

  private arrange({ base, wraps, before, after, start, end }: ReturnType<typeof planParts<Registered>>): void {
    const original = this.original!;
    const of = (one: Registered) => this.made.get(one)!;
    holdExtra(original, start.map((one) => of(one).view.element), end.map((one) => of(one).view.element));
    const all = [base, ...wraps, ...before, ...after];
    const shape = all.map((one) => (one ? `${one.owner} ${one.place} ${one.order}` : "-")).join("|");
    const home = base ? this.park : wraps[0] ? of(wraps[0]).slot : this.element;
    if (this.arranged === shape && original.parentElement === home) return;
    this.arranged = shape;
    let inner: HTMLElement = base ? of(base).view.element : original;
    for (const wrap of wraps) {
      const { slot, view } = of(wrap);
      if (inner.parentElement !== slot || slot.childNodes.length !== 1) slot.replaceChildren(inner);
      inner = view.element;
    }
    if (base) this.park.replaceChildren(original);
    this.element.replaceChildren(...before.map((one) => of(one).view.element), inner, ...after.map((one) => of(one).view.element), ...(base ? [this.park] : []));
  }

  focus(): boolean {
    for (const { from, view } of this.made.values()) {
      if (from.place !== "replace") continue;
      if (view.focus) view.focus();
      else view.element.focus();
      return true;
    }
    return false;
  }

  get replaced(): boolean {
    return [...this.made.keys()].some(({ place }) => place === "replace");
  }

  owners(): string[] {
    return [...this.made.keys()].map(({ owner, place }) => `${owner} (${place})`);
  }

  end(putBack: boolean): void {
    for (const [one, made] of [...this.made]) this.drop(one, made);
    if (this.original) holdExtra(this.original, [], []);
    if (putBack && this.original && this.element.parentNode) this.element.replaceWith(this.original);
    else this.element.remove();
  }
}

const boxKey = (name: PluginPartName, key: string) => `part ${name} ${key}`;

export function hasPart(name: PluginPartName): boolean {
  return registered.has(name);
}

function sweepSoon(): void {
  if (sweeping) return;
  sweeping = true;
  setTimeout(() => {
    sweeping = false;
    for (const [key, box] of boxes) {
      if (box.element.isConnected || box.element.closest(".pane-mount")) continue;
      boxes.delete(key);
      box.end(true);
    }
    if (boxes.size > 0) sweepSoon();
  }, SWEEP_MS);
}

export function endPart(name: PluginPartName, key: string): void {
  const full = boxKey(name, key);
  const box = boxes.get(full);
  boxes.delete(full);
  box?.end(false);
}

function settleSoon(): void {
  if (settling) return;
  settling = true;
  queueMicrotask(() => {
    settling = false;
    for (const [key, { element }] of boxes) {
      if (element.isConnected) continue;
      const empty = [...document.querySelectorAll<HTMLElement>(".part-box")].find((found) => found !== element && found.dataset.key === key);
      empty?.replaceWith(element);
    }
  });
}

export function part<N extends PluginPartName>(name: N, key: string, original: HTMLElement, props: () => PluginPartProps[N], options: ShowOptions = {}): HTMLElement {
  original.dataset.part = name;
  const full = boxKey(name, key);
  let box = boxes.get(full);
  if (!registered.has(name)) {
    if (!box) return original;
    const active = document.activeElement as HTMLElement | null;
    const typing = active !== null && original.contains(active);
    boxes.delete(full);
    box.end(options.steady === true);
    if (typing && document.activeElement !== active) active.focus({ preventScroll: true });
    return original;
  }
  if (!box) {
    box = new PartBox(name, full);
    boxes.set(full, box);
  }
  const placed = box.element.isConnected;
  const active = document.activeElement as HTMLElement | null;
  const typing = active !== null && original.contains(active);
  if (options.steady && !box.element.contains(original)) original.replaceWith(box.element);
  box.show(props(), original, options);
  if (typing && document.activeElement !== active && !box.focus()) active.focus({ preventScroll: true });
  sweepSoon();
  if (options.steady || !placed) return box.element;
  settleSoon();
  return standIn(full);
}

export function livePart<N extends PluginPartName>(name: N, key: string, original: HTMLElement, props: () => PluginPartProps[N]): HTMLElement {
  const shown = part(name, key, original, props);
  return boxes.get(boxKey(name, key))?.element ?? shown;
}

export function steadyPart<N extends PluginPartName>(name: N, key: string, element: HTMLElement, props: () => PluginPartProps[N], screen = false): void {
  part(name, key, element, props, { steady: true, screen });
}

export function focusPart(name: PluginPartName, key: string): boolean {
  return boxes.get(boxKey(name, key))?.focus() ?? false;
}

export function partReplaced(name: PluginPartName, key: string): boolean {
  return boxes.get(boxKey(name, key))?.replaced ?? false;
}

export function partOwners(name: string, element: Element): string[] {
  const around = element.closest(`.part-box[data-part-box="${name}"]`);
  return [...boxes.values()].find((box) => box.name === name && box.element === around)?.owners() ?? [];
}

export function registerPart(owner: string, name: PluginPartName, given: PluginPart): Dispose {
  const place: PluginPartPlace = given.place ?? "replace";
  if (BESIDE_ONLY_PARTS.includes(name) && place !== "before" && place !== "after") throw new Error(`${name} can only have parts before or after it`);
  const one: Registered = { owner, place, order: given.order ?? MIDDLE_ORDER, part: given, broken: false };
  registered.set(name, [...(registered.get(name) ?? []), one]);
  refreshPart(name);
  return () => {
    const left = (registered.get(name) ?? []).filter((other) => other !== one);
    if (left.length > 0) registered.set(name, left);
    else registered.delete(name);
    refreshPart(name);
  };
}

export function refreshPart(name: PluginPartName): void {
  for (const listener of [...changedListeners]) listener(name);
}

export function onPartsChanged(listener: (name: PluginPartName) => void): Dispose {
  changedListeners.add(listener);
  return () => changedListeners.delete(listener);
}
