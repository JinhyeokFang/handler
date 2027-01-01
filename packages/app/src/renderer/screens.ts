import { onRequest } from "./bridge.js";
import "./screens.css";
import { store, type ScreenName } from "./store.js";

export interface Screen {
  view: HTMLElement;
  render(): void;
  opened(from: ScreenName | null): void;
  closed?(): void;
  dismiss?(): void;
  find?(): void;
  capture?(event: KeyboardEvent): boolean;
  key(event: KeyboardEvent): boolean;
}

type Hooks = {
  render(): void;
  restoreFocus(): void;
};

const LEAVING = new Set([
  "pane.focus",
  "pane.focus_direction",
  "pane.split",
  "tab.focus",
  "tab.create",
  "workspace.focus",
  "workspace.create",
  "agent.focus",
  "agent.ui.open",
  "worktree.create",
  "worktree.open",
  "plugin.pane.open",
  "side.tab",
  "side.back",
]);

const screens = new Map<ScreenName, Screen>();
let hooks: Hooks;

export function initScreens(value: Hooks): void {
  hooks = value;
  onRequest((method, params) => {
    if (LEAVING.has(method) && params?.focus !== false) closeScreen();
  });
}

export function registerScreen(name: ScreenName, screen: Screen): void {
  screen.view.tabIndex = -1;
  screens.set(name, screen);
}

export function forgetScreen(name: ScreenName): void {
  screens.delete(name);
}

export function currentScreen(): Screen | undefined {
  return store.screen === null ? undefined : screens.get(store.screen);
}

export function openScreen(name: ScreenName): void {
  if (store.screen === name || !screens.has(name)) return;
  const from = store.screen;
  const previous = currentScreen();
  (document.activeElement as HTMLElement | null)?.blur();
  store.screen = name;
  previous?.closed?.();
  hooks.render();
  const screen = screens.get(name)!;
  screen.view.focus();
  screen.opened(from);
}

export function closeScreen(): void {
  const screen = currentScreen();
  if (!screen) return;
  if (screen.view.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  store.screen = null;
  screen.closed?.();
  hooks.render();
  requestAnimationFrame(() => hooks.restoreFocus());
}

export function dismissScreen(): void {
  const screen = currentScreen();
  if (screen?.dismiss) screen.dismiss();
  else closeScreen();
}

export function toggleScreen(name: ScreenName): void {
  if (store.screen === name) dismissScreen();
  else openScreen(name);
}

export function showScreen(name: ScreenName | null): void {
  if (name === null) closeScreen();
  else openScreen(name);
}

export function renderScreens(): void {
  document.body.classList.toggle("screen-open", store.screen !== null);
  for (const [name, screen] of screens) screen.view.classList.toggle("hidden", store.screen !== name);
  currentScreen()?.render();
}
