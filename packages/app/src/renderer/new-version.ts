import { tr } from "@handler/shared/i18n";
import { errorText } from "./kit/call.js";
import { bridge, type NewVersion } from "./bridge.js";
import { h, layerOfKind, pushLayer } from "./layers.js";
import { prefs } from "./prefs.js";
import { leads } from "./windows.js";

const KIND = "new-version";
const SEEN_PREF = "handler.new_version_seen";

export function initNewVersion(): void {
  bridge.onNewVersion((version, asked) => {
    if (asked || (leads() && prefs.getItem(SEEN_PREF) !== version.version)) openNewVersion(version);
  });
}

function openNewVersion({ version, current, notes, page, file }: NewVersion): void {
  if (layerOfKind(KIND)) return;
  let installing = false;
  const said = h("span", { role: "status" });
  const later = h("button", { class: "dialog-button", type: "button", onclick: () => layer.close() }, tr("window.new_version_later"));
  const go = h("button", { class: "dialog-button primary", type: "button", onclick: () => void (file ? install() : (bridge.openExternal(page), layer.close())) }, file ? tr("window.new_version_install") : tr("window.new_version_page"));
  const panel = h(
    "div",
    { class: "dialog onboarding new-version", role: "dialog", "aria-label": tr("window.new_version", { version }), tabindex: "-1" },
    h("div", { class: "task-title" }, tr("window.new_version", { version })),
    h("p", { class: "onboarding-intro" }, tr("window.new_version_now", { current })),
    notes.trim() ? h("pre", { class: "onboarding-body new-version-notes" }, notes.trim()) : null,
    h("div", { class: "onboarding-foot" }, said, h("div", { class: "herdr-import-actions" }, later, go)),
  );
  const stop = bridge.onVersionShare((share) => {
    if (installing) said.textContent = share < 1 ? tr("window.new_version_getting", { percent: Math.floor(share * 100) }) : tr("window.new_version_checking");
  });

  async function install(): Promise<void> {
    installing = true;
    go.disabled = later.disabled = true;
    said.textContent = tr("window.new_version_getting", { percent: 0 });
    const problem = await bridge.installNewVersion().catch((error: unknown) => errorText(error));
    installing = false;
    go.disabled = later.disabled = false;
    said.textContent = problem ?? "";
  }

  const layer = pushLayer({
    element: panel,
    kind: KIND,
    dismissOnBackdrop: false,
    onClose: () => {
      stop();
      prefs.setItem(SEEN_PREF, version);
    },
    focus: () => panel.focus(),
    handleKey(event) {
      if (event.key === "Escape") {
        if (!installing) layer.close();
        return true;
      }
      if (event.key !== "Enter") return false;
      (document.activeElement === later ? later : go).click();
      return true;
    },
  });
  requestAnimationFrame(() => panel.focus());
}
