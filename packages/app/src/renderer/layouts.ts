import { tr } from "@handler/shared/i18n";
import { MIDDLE_ORDER, type Dispose, type PluginLayout, type PluginLayoutPart, type PluginLayoutView } from "@handler/shared/plugin-api";
import { h } from "./layers.js";
import { mountPane } from "./pane-mounts.js";
import { registerAppAction, hostFor, reportPluginError } from "./plugin-host.js";
import { prefs } from "./prefs.js";
import { store } from "./store.js";
import "./layouts.css";

interface Given {
  owner: string;
  layout: PluginLayout;
}

interface Shown {
  given: Given;
  view: PluginLayoutView;
  taken: Map<PluginLayoutPart, { element: HTMLElement; mark: Comment }>;
  mounts: Dispose[];
}

const PLAIN_KEY = "handler.layout.plain";
const ELEMENTS: Record<PluginLayoutPart, string> = { sidebar: "sidebar", tabs: "tabs", panes: "pane-wrap", main: "main" };
const all: Given[] = [];
const broken = new WeakSet<PluginLayout>();
let shown: Shown | null = null;
let changed: () => void = () => undefined;

function wanted(): Given | null {
  if (prefs.getItem(PLAIN_KEY) === "on") return null;
  return [...all].filter(({ layout }) => !broken.has(layout)).sort((a, b) => (a.layout.order ?? MIDDLE_ORDER) - (b.layout.order ?? MIDDLE_ORDER) || a.owner.localeCompare(b.owner)).at(-1) ?? null;
}

const own = new Map<PluginLayoutPart, HTMLElement>();

function outermost(name: PluginLayoutPart): HTMLElement {
  const element = own.get(name) ?? document.getElementById(ELEMENTS[name])!;
  own.set(name, element);
  return element.closest<HTMLElement>(`.part-box[data-part-box="${name}"]`) ?? element;
}

function put(given: Given): void {
  const taken: Shown["taken"] = new Map();
  const mounts: Dispose[] = [];
  const part = (name: PluginLayoutPart) => {
    const before = taken.get(name);
    if (before) return before.element;
    const element = outermost(name);
    const mark = document.createComment(name);
    element.replaceWith(mark);
    taken.set(name, { element, mark });
    return element;
  };
  const ownMount = (paneId: string) => {
    const mount = mountPane(paneId);
    mounts.push(mount.dispose);
    return mount;
  };
  const { host, release } = hostFor(given.owner);
  mounts.push(release);
  try {
    const view = given.layout.create({ host, part, mountPane: ownMount });
    if (!(view?.element instanceof HTMLElement)) throw new Error("create must return { element }");
    view.element.dataset.partView = given.owner;
    const frame = h("div", { class: "layout-frame", id: "layout" }, view.element);
    document.getElementById("app")!.before(frame);
    document.body.classList.add("own-layout");
    document.body.classList.toggle("layout-without-main", !taken.has("main"));
    shown = { given, view, taken, mounts };
  } catch (error) {
    restore(taken, mounts);
    fail(given, error);
  }
}

function restore(taken: Shown["taken"], mounts: Dispose[]): void {
  for (const dispose of mounts) dispose();
  for (const [name, { mark }] of [...taken].reverse()) mark.replaceWith(outermost(name));
}

function fail({ owner, layout }: Given, error: unknown): void {
  broken.add(layout);
  reportPluginError(owner, `layout ${layout.id}`, error);
  queueMicrotask(arrange);
}

function takeDown(): void {
  if (!shown) return;
  const { given, view, taken, mounts } = shown;
  shown = null;
  try {
    view.dispose?.();
  } catch (error) {
    reportPluginError(given.owner, `layout ${given.layout.id}`, error);
  }
  restore(taken, mounts);
  document.getElementById("layout")?.remove();
  document.body.classList.remove("own-layout", "layout-without-main");
}

function arrange(): void {
  const next = wanted();
  if (next?.layout === shown?.given.layout) return;
  takeDown();
  if (next) put(next);
  changed();
}

export function renderLayout(): void {
  if (!shown) return;
  document.body.classList.toggle("layout-screen", store.screen !== null && !shown.taken.has("main"));
  try {
    shown.view.render?.();
  } catch (error) {
    const { given } = shown;
    takeDown();
    fail(given, error);
  }
}

export function registerLayout(owner: string, layout: PluginLayout): Dispose {
  const given = { owner, layout };
  all.push(given);
  arrange();
  return () => {
    const at = all.indexOf(given);
    if (at >= 0) all.splice(at, 1);
    arrange();
  };
}

export function layoutOwner(): string | null {
  return shown?.given.owner ?? null;
}

export function initLayouts(afterChange: () => void): void {
  changed = afterChange;
  registerAppAction(
    "handler.layout.toggle",
    () => {
      prefs.setItem(PLAIN_KEY, prefs.getItem(PLAIN_KEY) === "on" ? "" : "on");
      arrange();
    },
    { screen: true, title: tr("plugins.switch_layout"), words: "layout" },
  );
}
