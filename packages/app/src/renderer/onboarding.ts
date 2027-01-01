import { tr } from "@handler/shared/i18n";
import { errorText } from "./kit/call.js";
import type { AgentUiProvider } from "@handler/shared";
import { loadAgents } from "./agents.js";
import { bridge } from "./bridge.js";
import { LANGUAGES } from "./language.js";
import { h, layerOfKind, pushLayer, showToast } from "./layers.js";
import { loadIntegrations, type Integration } from "./settings/integrations.js";
import { badge, button, card, field, segmented } from "./settings/ui.js";
import { store } from "./store.js";
import { canonicalThemeName, THEME_NAMES, themeColors } from "./theme.js";

const KIND = "onboarding";
const OWN_COLORS = "";

export function openOnboarding(): void {
  if (layerOfKind(KIND)) return;
  let integrations: Integration[] | null = null;
  let providers: AgentUiProvider[] = [];
  let installing: string | null = null;
  const body = h("div", { class: "onboarding-body" });
  const start = h("button", { class: "dialog-button primary", type: "button", onclick: () => void finish() }, tr("onboarding.start"));
  const panel = h(
    "div",
    { class: "dialog onboarding", role: "dialog", "aria-label": tr("onboarding.title"), tabindex: "-1" },
    h("div", { class: "task-title" }, tr("onboarding.title")),
    h("p", { class: "onboarding-intro" }, tr("onboarding.intro")),
    body,
    h("div", { class: "onboarding-foot" }, h("span", {}, tr("onboarding.change_later")), start),
  );

  const say = (error: unknown) => showToast({ title: tr("onboarding.not_saved"), body: errorText(error), position: store.config.ui.toast.handler.position });
  const write = (section: string | null, key: string, value: unknown) => bridge.writeConfig(section, key, value).then(paint, say);

  const languages = () =>
    segmented([{ value: "auto", label: tr("settings.follow_macos_language") }, ...LANGUAGES.map(({ tag, name }) => ({ value: tag, label: name }))], store.config.ui.language, (value) => void write("ui", "language", value), tr("settings.app_language"));

  const themes = () => {
    const { theme } = store.config;
    const current = theme.name ? (canonicalThemeName(theme.name) ?? theme.name) : OWN_COLORS;
    return h(
      "div",
      { class: "onboarding-themes", role: "radiogroup", "aria-label": tr("settings.theme") },
      ...[OWN_COLORS, ...THEME_NAMES].map((name) => {
        return h(
          "button",
          { type: "button", role: "radio", class: `onboarding-theme${name === current ? " on" : ""}`, "aria-checked": String(name === current), dataset: { theme: name }, onclick: () => void write("theme", "name", name || null) },
          h("span", { class: "onboarding-colors" }, ...themeColors(store.config, name || null, store.configPayload!.systemAccent).map((color) => h("i", { style: { background: color } }))),
          name || tr("onboarding.handler_colors"),
        );
      }),
    );
  };

  const defaults = () => {
    const current = store.config.agents.default;
    return h(
      "div",
      { class: "onboarding-themes", role: "radiogroup", "aria-label": tr("onboarding.default_agent") },
      ...providers.map(({ agent, name, view }) =>
        h(
          "button",
          { type: "button", role: "radio", class: `onboarding-theme onboarding-agent${agent === current ? " on" : ""}`, "aria-checked": String(agent === current), dataset: { agent }, onclick: () => void write("agents", "default", agent) },
          name,
          view === "missing" ? h("span", { class: "onboarding-missing" }, tr("onboarding.not_installed")) : null,
        ),
      ),
    );
  };

  const install = async (target: string) => {
    installing = target;
    paint();
    await bridge.request("integration.install", { target }).catch(say);
    installing = null;
    await load();
  };

  const agents = (): Node => {
    if (integrations === null) return h("p", { class: "onboarding-note" }, tr("settings.loading"));
    const found = integrations.filter((item) => item.state !== "missing");
    if (found.length === 0) return h("p", { class: "onboarding-note" }, tr("onboarding.no_agents"));
    return card(
      ...found.map((item) =>
        h(
          "div",
          { class: "st-row", dataset: { target: item.target } },
          h("div", { class: "st-row-main" }, h("span", { class: "st-row-title" }, item.label ?? item.target)),
          item.state === "current" ? badge(tr("settings.installed"), "good") : button(tr(item.state === "outdated" ? "settings.update" : "settings.install"), () => void install(item.target), { disabled: installing !== null }),
        ),
      ),
    );
  };

  function paint(): void {
    const { scrollTop } = body;
    const label = document.activeElement?.closest<HTMLElement>("[data-theme], [data-value], [data-agent]");
    const wanted = label && body.contains(label) ? (label.dataset.agent !== undefined ? `[data-agent="${label.dataset.agent}"]` : label.dataset.theme === undefined ? `[data-value="${label.dataset.value}"]` : `[data-theme="${label.dataset.theme}"]`) : null;
    body.replaceChildren(
      card(field(tr("settings.app_language"), null, languages())),
      ...(providers.length > 0 ? [h("h3", {}, tr("onboarding.default_agent")), h("p", { class: "onboarding-note" }, tr("settings.default_agent_help")), defaults()] : []),
      h("h3", {}, tr("settings.theme")),
      themes(),
      h("h3", {}, tr("settings.agent_integrations")),
      h("p", { class: "onboarding-note" }, tr("onboarding.integrations_help")),
      agents(),
    );
    body.scrollTop = scrollTop;
    if (wanted) body.querySelector<HTMLElement>(wanted)?.focus({ preventScroll: true });
  }

  async function load(): Promise<void> {
    [integrations, providers] = await Promise.all([loadIntegrations().catch(() => []), loadAgents(null).catch(() => [])]);
    const ready = providers.find(({ view }) => view === "chat");
    if (ready && providers.find(({ agent }) => agent === store.config.agents.default)?.view === "missing") await write("agents", "default", ready.agent);
    if (panel.isConnected) paint();
  }

  async function finish(): Promise<void> {
    start.disabled = true;
    try {
      await bridge.writeConfig(null, "onboarding", false);
      layer.close();
    } catch (error) {
      start.disabled = false;
      say(error);
    }
  }

  const layer = pushLayer({
    element: panel,
    kind: KIND,
    carried: true,
    dismissOnBackdrop: false,
    focus: () => panel.focus(),
    handleKey(event) {
      const target = event.target as HTMLElement | null;
      if (event.key === "Tab") {
        const stops = [...panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        const at = stops.indexOf(document.activeElement as HTMLButtonElement);
        stops[at < 0 ? (event.shiftKey ? stops.length - 1 : 0) : (at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
        return true;
      }
      if ((event.key === "Enter" || event.key === " ") && target instanceof HTMLButtonElement && panel.contains(target)) {
        target.click();
        return true;
      }
      if (event.key !== "Enter") return false;
      void finish();
      return true;
    },
  });
  paint();
  void load();
  requestAnimationFrame(() => panel.focus());
}
