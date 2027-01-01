import { blocksHandover } from "./layers.js";
import { popupState, restorePopup, type PopupState } from "./overlays.js";
import { renderers, rendererFor } from "./panes-view.js";
import { openPluginScreen, pluginScreenStates, restorePluginScreens } from "./plugin-screens.js";
import { restoreSections, sectionStates } from "./plugin-sections.js";
import { showScreen } from "./screens.js";
import { restoreSettings, settingsBusy, settingsSettled, settingsState, type SettingsViewState } from "./settings/index.js";
import { prefs } from "./prefs.js";
import { store, type ScreenName } from "./store.js";

const SETTLE_LIMIT_MS = 8000;
const INPUT_EVENTS = ["keydown", "input", "wheel", "mousedown", "mouseup", "compositionstart", "compositionupdate"] as const;

export interface WindowState {
  view: { workspaceId: string; tabId: string } | null;
  screen?: ScreenName | null;
  dashboard?: boolean;
  settings?: SettingsViewState | null;
  pluginScreens?: Record<string, unknown>;
  pluginSections?: Record<string, unknown>;
  popup?: PopupState | null;
  previousPane: string | null;
  scrolls: Record<string, number>;
  panes: Record<string, unknown>;
}

let lastInput = 0;
let pressed = false;

for (const type of INPUT_EVENTS) {
  window.addEventListener(
    type,
    () => {
      lastInput = Date.now();
      if (type === "mousedown") pressed = true;
      if (type === "mouseup") pressed = false;
    },
    { capture: true, passive: true },
  );
}

const SCROLLERS = [".sidebar-list", ".tab-scroll", ".dash-scroll"];

function scrollers(): Map<string, HTMLElement> {
  const found = new Map<string, HTMLElement>();
  for (const selector of SCROLLERS) document.querySelectorAll<HTMLElement>(selector).forEach((element, index) => found.set(`${selector} ${index}`, element));
  return found;
}

function unsavedText(): boolean {
  return [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("#panes textarea, #panes input:not([type=checkbox]):not([type=radio])")].some(
    (field) => field.value !== "" && field.offsetParent !== null && !field.closest(".ag-composer, .xterm, .live-area, [data-carried]"),
  );
}

function limited(work: Promise<unknown>, ms: number): Promise<unknown> {
  return Promise.race([work.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, ms))]);
}

function frames(count: number): Promise<unknown> {
  const drawn = new Promise<void>((resolve) => {
    const step = (left: number) => (left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
    step(count);
  });
  return limited(drawn, 500);
}

export function createHandover(render: () => void) {
  let restoredOnce = false;
  return {
    lastInputAt(): number {
      return pressed || blocksHandover() || settingsBusy() || unsavedText() ? Date.now() : lastInput;
    },
    capture(): WindowState {
      const panes: Record<string, unknown> = {};
      for (const [paneId, renderer] of renderers) {
        const saved = renderer.saveView?.() ?? null;
        if (saved !== null) panes[paneId] = saved;
      }
      const scrolls: Record<string, number> = {};
      for (const [key, element] of scrollers()) if (element.scrollTop || element.scrollLeft) scrolls[key] = key.startsWith(".tab-scroll") ? element.scrollLeft : element.scrollTop;
      return { view: store.view, screen: store.screen, settings: settingsState(), pluginScreens: pluginScreenStates(), pluginSections: sectionStates(), popup: popupState(), previousPane: store.previousPane, scrolls, panes };
    },
    async restore(state: WindowState): Promise<void> {
      prefs.reread();
      const { view } = state;
      if (view && store.tab(view.tabId)?.workspace_id === view.workspaceId) {
        store.followDaemon = false;
        store.view = view;
      }
      store.previousPane = state.previousPane;
      restoreSettings(state.settings);
      restorePluginScreens(state.pluginScreens);
      restoreSections(state.pluginSections);
      if (state.screen?.startsWith("plugin:")) openPluginScreen(state.screen.slice("plugin:".length));
      else showScreen(state.screen ?? (state.dashboard ? "dashboard" : null));
      render();
      const known = new Set(store.snapshot?.panes.map((pane) => pane.pane_id));
      for (const { side } of store.snapshot?.tabs ?? []) if (side?.console_pane_id) known.add(side.console_pane_id);
      for (const paneId of known) {
        const saved = state.panes[paneId];
        if (saved !== undefined) rendererFor(paneId, store.pane(paneId)?.kind ?? "terminal").restoreView?.(saved);
        else if (restoredOnce) renderers.get(paneId)?.restoreView?.(null);
      }
      restoredOnce = true;
      restorePopup(state.popup);
      await limited(Promise.all([settingsSettled(), ...[...renderers.values()].map((renderer) => renderer.settled?.())]), SETTLE_LIMIT_MS);
      await limited(document.fonts.ready, 1000);
      for (const [key, element] of scrollers()) {
        const at = state.scrolls[key];
        if (at === undefined) continue;
        if (key.startsWith(".tab-scroll")) element.scrollLeft = at;
        else element.scrollTop = at;
      }
      await frames(3);
    },
  };
}
