import { agentDisplayName } from "@handler/shared/agent-names";
import { herdrImportLeft, type HerdrImportPicks, type HerdrImportPreview, type HerdrImportResult, type HerdrImportValues } from "@handler/shared/herdr-import";
import { tr } from "@handler/shared/i18n";
import { errorText, shortenHome } from "./kit/call.js";
import { bridge } from "./bridge.js";
import { h, layerOfKind, pushLayer, showToast } from "./layers.js";
import { prefs } from "./prefs.js";
import { badge, card } from "./settings/ui.js";
import { store } from "./store.js";

const KIND = "herdr-import";
const OFFERED_PREF = "handler.herdr_import";

export async function herdrPreview(): Promise<HerdrImportPreview | null> {
  const { preview } = (await bridge.request("import.herdr.preview")) as unknown as { preview: HerdrImportPreview };
  return herdrImportLeft(preview) ? preview : null;
}

export async function offerHerdrImport(then: () => void): Promise<void> {
  const preview = prefs.getItem(OFFERED_PREF) === null ? await herdrPreview().catch(() => null) : null;
  if (!preview) return then();
  openHerdrImport(preview, true, () => {
    prefs.setItem(OFFERED_PREF, "1");
    then();
  });
}

export function openHerdrImport(preview: HerdrImportPreview, offered: boolean, onClose: () => void): void {
  if (layerOfKind(KIND)) return;
  const picks: HerdrImportPicks = {
    settings: preview.settings.count > 0,
    keys: preview.keys.count > 0,
    workspaces: preview.workspaces.flatMap(({ key, imported }) => (imported ? [] : [key])),
    agents: true,
    plugins: preview.plugins.flatMap(({ id, state }) => (state === "new" ? [id] : [])),
  };
  let importing = false;
  const body = h("div", { class: "onboarding-body herdr-import-body" });
  const foot = h("div", { class: "onboarding-foot" });
  const intro = h("p", { class: "onboarding-intro" }, tr("herdr_import.intro"));
  const title = h("div", { class: "task-title" }, tr("herdr_import.title"));
  const panel = h("div", { class: "dialog onboarding", role: "dialog", "aria-label": tr("herdr_import.title"), tabindex: "-1" }, title, intro, body, foot);

  const start = h("button", { class: "dialog-button primary", type: "button", onclick: () => void run() }, tr("herdr_import.import"));
  const skip = h("button", { class: "dialog-button", type: "button", onclick: () => layer.close() }, tr(offered ? "herdr_import.skip" : "settings.cancel"));

  const refresh = () => {
    start.disabled = !picks.settings && !picks.keys && picks.workspaces.length === 0 && picks.plugins.length === 0;
  };

  const row = (name: string, details: string, on: boolean, change: ((on: boolean) => void) | null, mark: HTMLElement | null = null): HTMLElement => {
    const box = h("input", { type: "checkbox", disabled: change === null });
    box.checked = on;
    box.addEventListener("change", () => {
      change?.(box.checked);
      refresh();
    });
    return h("label", { class: `st-row herdr-import-row${change ? "" : " off"}` }, box, h("div", { class: "st-row-main" }, h("span", { class: "st-row-title" }, name, mark), details ? h("span", { class: "st-row-sub" }, details) : null));
  };

  const inList = (list: string[], value: string) => (on: boolean) => {
    if (on) list.push(value);
    else list.splice(list.indexOf(value), 1);
  };

  const values = (part: HerdrImportValues, name: string, count: string, change: (on: boolean) => void) => (part.count > 0 ? [row(name, count, true, change)] : []);

  const teams = () =>
    preview.workspaces.map(({ key, label, cwd, session, tabs, imported }) => {
      const agents = [...new Set(tabs.flatMap((tab) => tab.agents))].map(agentDisplayName);
      const size = tr("herdr_import.team_size", { tabs: tabs.length, panes: tabs.reduce((sum, tab) => sum + tab.panes, 0) });
      const details = [size, ...agents, ...(session ? [tr("herdr_import.session", { name: session })] : []), shortenHome(cwd)].join(" · ");
      return row(label, details, !imported, imported ? null : inList(picks.workspaces, key), imported ? badge(tr("herdr_import.already")) : null);
    });

  const plugins = () =>
    preview.plugins.map(({ id, name, version, enabled, state, reason }) => {
      const mark = state === "present" ? badge(tr("herdr_import.already")) : state === "broken" ? badge(tr("herdr_import.broken"), "warn") : enabled ? null : badge(tr("herdr_import.disabled"));
      return row(name, reason ?? version, state === "new", state === "new" ? inList(picks.plugins, id) : null, mark);
    });

  const block = (name: string, rows: HTMLElement[]) => (rows.length > 0 ? [h("h3", {}, name), card(...rows)] : []);

  function paint(): void {
    const general = [
      ...values(preview.settings, tr("herdr_import.settings"), tr("herdr_import.values", { count: preview.settings.count }), (on) => (picks.settings = on)),
      ...values(preview.keys, tr("herdr_import.keys"), tr("herdr_import.key_values", { count: preview.keys.count }), (on) => (picks.keys = on)),
    ];
    const withAgents = preview.workspaces.some(({ imported, tabs }) => !imported && tabs.some((tab) => tab.agents.length > 0));
    body.replaceChildren(
      ...(general.length > 0 ? [card(...general)] : []),
      ...block(tr("herdr_import.teams"), [...teams(), ...(withAgents ? [row(tr("herdr_import.agents"), tr("herdr_import.agents_help"), true, (on) => (picks.agents = on))] : [])]),
      ...block(tr("herdr_import.plugins"), plugins()),
    );
    foot.replaceChildren(h("span", {}, offered ? tr("herdr_import.later") : ""), h("div", { class: "herdr-import-actions" }, skip, start));
    refresh();
  }

  function showResult({ settings, keys, workspaces, agents, plugins: added, left }: HerdrImportResult): void {
    const names = new Map(preview.plugins.map(({ id, name }) => [id, name]));
    const brought = [
      ...(workspaces.length > 0 ? [tr("herdr_import.brought_teams", { names: workspaces.map(({ label }) => label).join(", ") })] : []),
      ...(agents > 0 ? [tr("herdr_import.brought_agents", { count: agents })] : []),
      ...(settings > 0 ? [tr("herdr_import.brought_settings", { count: settings })] : []),
      ...(keys > 0 ? [tr("herdr_import.brought_keys", { count: keys })] : []),
      ...(added.length > 0 ? [tr("herdr_import.brought_plugins", { names: added.map((id) => names.get(id)).join(", ") })] : []),
    ];
    const line = (text: string, sub: string | null) => h("div", { class: "st-row" }, h("div", { class: "st-row-main" }, h("span", { class: "st-row-title" }, text), sub === null ? null : h("span", { class: "st-row-sub" }, sub)));
    title.textContent = tr("herdr_import.done");
    intro.remove();
    body.replaceChildren(card(...brought.map((text) => line(text, null))), ...block(tr("herdr_import.left"), left.map(({ what, why }) => line(what, why))));
    const close = h("button", { class: "dialog-button primary", type: "button", onclick: () => layer.close() }, tr("herdr_import.close"));
    foot.replaceChildren(h("span"), close);
    close.focus();
  }

  async function run(): Promise<void> {
    importing = true;
    for (const control of panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button")) control.disabled = true;
    start.textContent = tr("herdr_import.importing");
    try {
      const { result } = (await bridge.request("import.herdr.run", { ...picks })) as unknown as { result: HerdrImportResult };
      importing = false;
      showResult(result);
    } catch (error) {
      layer.close();
      showToast({ title: tr("herdr_import.title"), body: errorText(error), position: store.config.ui.toast.handler.position });
    }
  }

  const layer = pushLayer({
    element: panel,
    kind: KIND,
    dismissOnBackdrop: false,
    onClose,
    focus: () => panel.focus(),
    handleKey(event) {
      if (event.key === "Escape" && !offered) {
        if (!importing) layer.close();
        return true;
      }
      if (event.key === "Tab") {
        const stops = [...panel.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)")];
        const at = stops.indexOf(document.activeElement as HTMLElement);
        stops[at < 0 ? (event.shiftKey ? stops.length - 1 : 0) : (at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
        return true;
      }
      if (event.key !== "Enter") return false;
      if (document.activeElement instanceof HTMLButtonElement && panel.contains(document.activeElement)) document.activeElement.click();
      else if (!start.disabled && start.isConnected) start.click();
      return true;
    },
  });
  paint();
  requestAnimationFrame(() => panel.focus());
}
