import { tr } from "@handler/shared/i18n";
import { h } from "./layers.js";
import { SAFE_MODE } from "./themes/saved.js";
import "./safe-mode.css";

const SETTLED_MS = 2_000;

export { SAFE_MODE };

export function startingPlugins(): void {
  if (!SAFE_MODE) window.handler.pluginsStarting();
}

export function toldAlive(): void {
  if (!SAFE_MODE) setTimeout(() => window.handler.pluginsStarted(), SETTLED_MS);
}

export function initSafeMode(): void {
  if (!SAFE_MODE) return;
  const why = new URLSearchParams(location.search).get("why");
  const bar = h(
    "div",
    { class: "safe-bar", role: "status" },
    h("span", {}, why === "stopped" ? tr("plugins.safe_after_a_stop") : why === "covered" ? tr("plugins.safe_after_a_cover") : tr("plugins.safe_mode_is_on")),
    h("button", { type: "button", class: "st-button", onclick: () => window.handler.setSafeMode(false) }, tr("plugins.turn_all_on")),
    h("button", { type: "button", class: "st-button", onclick: () => bar.remove() }, tr("plugins.stay_in_safe_mode")),
  );
  document.getElementById("app")!.after(bar);
  const toasts = document.getElementById("toasts")!;
  new ResizeObserver(() => (toasts.style.bottom = `${bar.offsetHeight}px`)).observe(bar);
}
