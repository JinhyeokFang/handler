import { tr } from "@handler/shared/i18n";
import type { PluginScreen, PluginScreenView } from "@handler/shared/plugin-api";
import { ICONS } from "./icons.js";
import { brokenPart, guarded, hostFor, onPluginScreensChanged, pluginScreens, reportPluginError } from "./plugin-host.js";
import { closeScreen, dismissScreen, forgetScreen, openScreen, registerScreen } from "./screens.js";
import { store, type PluginScreenName } from "./store.js";
import "./plugin-screens.css";

interface Shown {
  screen: PluginScreen;
  frame: HTMLElement;
  view: PluginScreenView | null;
}

const DASHBOARD = "dashboard";

const shown = new Map<string, Shown>();
const saved = new Map<string, unknown>();
const lastInGroup = new Map<string, string>();
let area: HTMLElement;
let wanted: { key: string; params: unknown } | null = null;
let params: unknown = null;
let dashboardKey: (key: string, event: KeyboardEvent) => boolean = () => false;

export function iconMarkup(name: string | undefined): string {
  if (name?.startsWith("<svg")) return name;
  return (ICONS as Record<string, string>)[name ?? ""] ?? ICONS.bolt;
}

export function screenNameOf(key: string): PluginScreenName {
  return `plugin:${key}`;
}

function viewOf(key: string, entry: Shown, pluginId: string): PluginScreenView {
  if (entry.view) return entry.view;
  const { host, release } = hostFor(pluginId);
  let made: PluginScreenView;
  try {
    made = entry.screen.create({ host, saved: saved.get(key) ?? null, close: closeScreen });
  } catch (error) {
    release();
    reportPluginError(pluginId, `screen ${entry.screen.id}`, error);
    made = { element: brokenPart(tr("plugins.a_plugin_error_occurred_while_opening", { detail: error instanceof Error ? error.message : String(error) })) };
  }
  entry.view = guarded(pluginId, made);
  entry.frame.replaceChildren(entry.view.element);
  return entry.view;
}

function add(key: string, screen: PluginScreen, pluginId: string): void {
  const frame = document.createElement("section");
  frame.className = "screen plugin-screen hidden";
  frame.dataset.plugin = pluginId;
  area.append(frame);
  const entry: Shown = { screen, frame, view: null };
  shown.set(key, entry);
  const view = () => viewOf(key, entry, pluginId);
  registerScreen(screenNameOf(key), {
    view: frame,
    render: () => view().render?.(),
    opened: () => {
      const given = params;
      params = null;
      view().opened?.(given);
    },
    closed: () => entry.view?.closed?.(),
    dismiss: () => {
      const current = view();
      if (current.dismiss) current.dismiss();
      else closeScreen();
    },
    find: () => view().find?.(),
    capture: (event) => view().capture?.(event) === true,
    key: (event) => {
      if (view().handleKey?.(event) === true) return true;
      if (groupOfScreen(key) === DASHBOARD && !(event.target as HTMLElement).closest("select") && dashboardKey(key, event)) return true;
      if (event.key !== "Escape") return false;
      closeScreen();
      return true;
    },
  });
}

function remove(key: string, entry: Shown): void {
  const name = screenNameOf(key);
  if (entry.view) saved.set(key, entry.view.save?.());
  if (store.screen === name) {
    wanted = { key, params: null };
    closeScreen();
  }
  forgetScreen(name);
  entry.view?.dispose?.();
  entry.frame.remove();
  shown.delete(key);
}

function arrange(): void {
  const now = new Map(pluginScreens().map((entry) => [entry.key, entry]));
  for (const [key, entry] of [...shown]) if (now.get(key)?.screen !== entry.screen) remove(key, entry);
  for (const [key, { screen, pluginId }] of now) if (!shown.has(key)) add(key, screen, pluginId);
  if (wanted && store.screen === null && shown.has(wanted.key)) openPluginScreen(wanted.key, wanted.params);
}

export function initPluginScreens(element: HTMLElement): void {
  area = element;
  onPluginScreensChanged(arrange);
  window.addEventListener("mousedown", () => (wanted = null), true);
  window.addEventListener("keydown", () => (wanted = null), true);
}

export function openPluginScreen(key: string, given: unknown = null): void {
  const entry = shown.get(key);
  if (!entry) {
    wanted = { key, params: given };
    return;
  }
  wanted = null;
  lastInGroup.set(groupOfScreen(key), key);
  const name = screenNameOf(key);
  if (store.screen === name) {
    entry.view?.opened?.(given);
    return;
  }
  params = given;
  openScreen(name);
}

export function togglePluginScreen(key: string): void {
  const screen = pluginScreens().find((entry) => entry.key === key);
  if (!screen) return;
  const group = groupOfScreen(key);
  if (groupNow() === group && (key === group || store.screen === screenNameOf(key))) dismissScreen();
  else {
    const last = lastInGroup.get(group);
    openPluginScreen(key === group && last && shown.has(last) ? last : key);
  }
}

export function openLastOfDashboard(): void {
  const last = lastInGroup.get(DASHBOARD);
  if (last && shown.has(last)) openPluginScreen(last);
  else openScreen(DASHBOARD);
}

export function onDashboardKey(run: typeof dashboardKey): void {
  dashboardKey = run;
}

export function dashboardOpened(): void {
  lastInGroup.delete(DASHBOARD);
}

export function groupOfScreen(key: string): string {
  const screens = pluginScreens();
  const entry = screens.find((known) => known.key === key);
  const group = entry?.screen.group;
  if (!group || group === DASHBOARD) return group || key;
  const first = group.includes("/") ? group : `${entry.pluginId}/${group}`;
  return screens.find((known) => known.key === first)?.screen.group === DASHBOARD ? DASHBOARD : first;
}

export function groupNow(): string | null {
  return store.screen?.startsWith("plugin:") ? groupOfScreen(store.screen.slice("plugin:".length)) : store.screen;
}

export function pluginScreenStates(): Record<string, unknown> {
  return Object.fromEntries([...saved, ...[...shown].flatMap(([key, { view }]) => (view ? [[key, view.save?.()] as const] : []))].filter(([, state]) => state !== undefined));
}

export function restorePluginScreens(states: Record<string, unknown> | undefined): void {
  for (const [key, state] of Object.entries(states ?? {})) saved.set(key, state);
}
