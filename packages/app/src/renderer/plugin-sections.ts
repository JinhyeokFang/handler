import { tr } from "@handler/shared/i18n";
import type { PluginDashboard, PluginSectionSlot, PluginSectionView } from "@handler/shared/plugin-api";
import { h } from "./layers.js";
import { patch } from "./patch.js";
import { brokenPart, guarded, hostFor, onSectionsChanged, reportPluginError, sectionsOf, type RegisteredSection } from "./plugin-host.js";
import "./plugin-sections.css";

interface Mounted {
  release(): void;
  entry: RegisteredSection;
  view: PluginSectionView;
  frame: HTMLElement;
}

function headOf({ section }: RegisteredSection, view: PluginSectionView): (Node | null)[] {
  if (section.bare) return [];
  return [h("h2", {}, section.title), view.side?.() ?? null];
}

const saved = new Map<string, unknown>();
const places = new Set<SectionPlace>();

export class SectionPlace {
  readonly element = document.createElement("div");
  private mounted: Mounted[] = [];
  private shown = false;
  private readonly unlisten: () => void;

  constructor(
    private readonly slot: PluginSectionSlot,
    private readonly visible: () => boolean,
    private readonly options: { holds?(entry: RegisteredSection): boolean; dashboard?: Omit<PluginDashboard, "reveal" | "showPage">; reveal?(key: string): void; showPage?(pluginId: string, id: string): void } = {},
  ) {
    this.element.className = `plugin-sections plugin-sections-${slot}`;
    this.element.dataset.key = this.element.dataset.own = `plugin-sections-${slot}`;
    places.add(this);
    this.unlisten = onSectionsChanged(() => this.arrange());
    this.arrange();
  }

  render(query = ""): void {
    for (const { entry, view, frame } of this.mounted) {
      view.render?.(query);
      patch(frame.firstElementChild!, headOf(entry, view));
    }
  }

  setShown(visible: boolean): void {
    if (visible === this.shown) return;
    this.shown = visible;
    for (const { view } of this.mounted) view.shown?.(visible);
  }

  dispose(): void {
    this.unlisten();
    places.delete(this);
    for (const { view } of this.mounted) view.dispose?.();
    this.mounted = [];
  }

  states(): [string, unknown][] {
    return this.mounted.map(({ entry, view }) => [entry.key, view.save?.()]);
  }

  restore(keys: Set<string>): void {
    for (const old of this.mounted.filter(({ entry }) => keys.has(entry.key))) {
      this.mounted = this.mounted.filter((known) => known !== old);
      old.view.dispose?.();
    }
    this.arrange();
  }

  frameOf(key: string): HTMLElement | null {
    return this.mounted.find(({ entry }) => entry.key === key)?.frame ?? null;
  }

  private arrange(): void {
    const entries = sectionsOf(this.slot).filter((entry) => this.options.holds?.(entry) ?? true);
    for (const old of this.mounted) {
      if (entries.includes(old.entry)) continue;
      saved.set(old.entry.key, old.view.save?.());
      old.view.dispose?.();
      old.release();
      old.frame.remove();
    }
    this.mounted = entries.map((entry) => this.mounted.find((known) => known.entry === entry) ?? this.mount(entry));
    this.element.replaceChildren(...this.mounted.map(({ frame }) => frame));
    this.element.hidden = this.mounted.length === 0;
  }

  private mount(entry: RegisteredSection): Mounted {
    const { section, pluginId, key, slot } = entry;
    const { host, release } = hostFor(pluginId);
    let made: PluginSectionView;
    try {
      made = section.create({
        host,
        slot,
        saved: saved.get(key) ?? null,
        changed: () => this.render(),
        visible: this.visible,
        dashboard: this.options.dashboard ? { ...this.options.dashboard, reveal: () => this.options.reveal?.(key), showPage: (id: string) => this.options.showPage?.(pluginId, id) } : null,
      });
    } catch (error) {
      release();
      reportPluginError(pluginId, `section ${section.id}`, error);
      made = { element: brokenPart(tr("plugins.couldnt_be_shown_because_of_a")) };
    }
    const view = guarded(pluginId, made);
    const head = h("div", { class: "plugin-section-head", hidden: section.bare ? "" : undefined }, ...headOf(entry, view));
    const frame = document.createElement("section");
    frame.className = "plugin-section";
    frame.append(head, view.element);
    if (this.shown) view.shown?.(true);
    return { entry, view, frame, release };
  }
}

export function sectionStates(): Record<string, unknown> {
  return Object.fromEntries([...saved, ...[...places].flatMap((place) => place.states())].filter(([, state]) => state !== undefined));
}

export function restoreSections(states: Record<string, unknown> | undefined): void {
  for (const [key, state] of Object.entries(states ?? {})) saved.set(key, state);
  const keys = new Set(Object.keys(states ?? {}));
  if (keys.size > 0) for (const place of places) place.restore(keys);
}
