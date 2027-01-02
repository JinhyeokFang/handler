import { tr } from "@handler/shared/i18n";
import type { PaneInfo } from "@handler/shared";
import type { PluginTabState } from "@handler/shared/plugin-api";
import type { HandlerBridge } from "../bridge.js";
import { createPluginView, onPluginViewsChanged, pluginViewFactory, type PluginView, type PluginViewFactory } from "../plugin-host.js";
import { showToast } from "../layers.js";
import { store } from "../store.js";
import { appFocused } from "../windows.js";
import type { PaneRenderer } from "./registry.js";

const KEEP_MS = 500;
const USED = ["keydown", "input", "change", "click", "wheel", "drop"] as const;
const KNOWN = 8;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function createPluginPaneRenderer(paneId: string, bridge: HandlerBridge, info: PaneInfo | undefined): PaneRenderer {
  const element = document.createElement("div");
  element.className = "pane-plugin";
  element.tabIndex = -1;
  let view: PluginView | null = null;
  let made: PluginViewFactory | null = null;
  let latest = info;
  let saved: unknown = null;
  let visible = false;
  let used = false;
  let stale = false;
  let warned = false;
  let timer = 0;
  let told: PluginTabState = { title: info?.plugin?.title ?? null, badge: info?.plugin?.badge ?? null };
  let known = [JSON.stringify(info?.plugin?.kept ?? null)];

  const keep = () => {
    window.clearTimeout(timer);
    timer = 0;
    const now = view?.tab?.();
    if (!now) return;
    const params: Record<string, unknown> = {};
    if (!same(now.title, told.title)) params.title = now.title ?? null;
    if (!same(now.badge, told.badge)) params.badge = now.badge ?? null;
    const kept = JSON.stringify(now.kept ?? null);
    if (used && kept !== known.at(-1)) params.kept = now.kept ?? null;
    if (Object.keys(params).length === 0) return;
    const before = { told, known };
    told = { title: now.title, badge: now.badge };
    if ("kept" in params) known = [...known, kept].slice(-KNOWN);
    bridge.request("plugin.pane.keep", { pane_id: paneId, ...params }).then(
      (answer) => {
        const { fits } = answer as unknown as { fits: boolean };
        if (!fits && !warned) showToast({ title: tr("plugins.the_tab_is_too_large_to_keep"), body: tr("plugins.what_was_kept_before_comes_back"), position: store.config.ui.toast.handler.position });
        warned = !fits;
      },
      (error: unknown) => {
        ({ told, known } = before);
        console.error(`plugin pane ${paneId}: keep`, error);
      },
    );
  };
  const keepSoon = () => {
    if (!timer) timer = window.setTimeout(keep, KEEP_MS);
  };
  const touched = () => {
    used = true;
    keepSoon();
  };
  for (const type of USED) element.addEventListener(type, touched, { capture: true, passive: true });

  const mount = (pane: PaneInfo) => {
    latest = pane;
    if (view || !pane.plugin) return;
    made = pluginViewFactory(pane.plugin);
    view = createPluginView(pane.plugin, { paneId, popupId: null }, () => void bridge.request("plugin.pane.close", { pane_id: paneId }), saved ?? pane.plugin.kept ?? null, touched);
    element.appendChild(view.element);
    if (view.tab) keepSoon();
  };
  const remount = () => {
    stale = false;
    if (!latest || !view) return;
    const focused = element.contains(document.activeElement);
    view.dispose();
    view = null;
    element.replaceChildren();
    mount(latest);
    const now = view as PluginView | null;
    if (visible) now?.shown?.(true);
    if (element.isConnected) now?.layout?.();
    if (focused) now?.focus();
  };
  const follow = (pane: PaneInfo) => {
    if (!view?.tab || timer) return;
    const kept = JSON.stringify(pane.plugin?.kept ?? null);
    if (known.includes(kept) || (appFocused() && element.contains(document.activeElement))) return;
    known = [...known, kept].slice(-KNOWN);
    saved = pane.plugin?.kept ?? null;
    used = false;
    if (visible) remount();
    else stale = true;
  };
  if (info) mount(info);
  const unsubscribe = onPluginViewsChanged(() => {
    if (!latest?.plugin || !view || pluginViewFactory(latest.plugin) === made) return;
    saved = view.save?.() ?? view.tab?.()?.kept ?? saved;
    remount();
  });

  return {
    element,
    screen() {},
    output() {},
    layout() {
      view?.layout?.();
    },
    focus() {
      if (view) view.focus();
      else element.focus();
    },
    update(pane) {
      mount(pane);
      view?.update?.(pane);
      follow(pane);
    },
    shown(next) {
      if (visible === next) return;
      visible = next;
      if (next && stale) remount();
      else view?.shown?.(next);
      if (!next) keep();
    },
    keep,
    handleKey(event) {
      return view?.handleKey?.(event) ?? false;
    },
    get find() {
      const target = view;
      return target?.find ? () => target.find!() : undefined;
    },
    copySelection() {
      return view?.copySelection?.() ?? null;
    },
    holdsFocus() {
      return view?.holdsFocus?.() ?? false;
    },
    saveView() {
      return view?.save?.() ?? saved;
    },
    restoreView(next) {
      if (next === null || JSON.stringify(next) === JSON.stringify(view?.save?.() ?? saved)) return;
      saved = next;
      remount();
    },
    dispose() {
      window.clearTimeout(timer);
      unsubscribe();
      view?.dispose();
      element.remove();
    },
  };
}
