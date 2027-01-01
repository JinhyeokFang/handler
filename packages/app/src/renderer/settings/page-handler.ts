import type { HerdrImportPreview } from "@handler/shared/herdr-import";
import { tr } from "@handler/shared/i18n";
import { shortenHome } from "../kit/call.js";
import { bridge } from "../bridge.js";
import { herdrPreview, openHerdrImport } from "../herdr-import.js";
import { h } from "../layers.js";
import { store } from "../store.js";
import { canonicalThemeName, THEME_NAMES } from "../theme.js";
import { handlerGroups, type HandlerItem } from "./handler-catalog.js";
import { loadIntegrations, type Integration } from "./integrations.js";
import type { Page, PageContext } from "./page.js";
import { errorText } from "./state.js";
import { badge, button, card, field, input, note, pathLine, searchBox, section, segmented, select, toggle } from "./ui.js";

const INTEGRATION_STATE: Record<string, [string, "good" | "warn" | "accent" | "plain"]> = {
  current: [tr("settings.installed"), "good"],
  outdated: [tr("settings.update_available"), "warn"],
  available: [tr("settings.available"), "accent"],
};

const NO_THEME = "";

export function handlerPage(ctx: PageContext, find: string, saved?: unknown): Page {
  const { state } = ctx;
  let query = (saved as { query: string } | undefined)?.query ?? find;
  let integrations: Integration[] | null = null;
  let herdr: HerdrImportPreview | null = null;
  const effective = new Map<string, string[]>();
  let busy = false;
  let disposed = false;
  const problems = new Map<string, string>();

  const readIntegrations = async () => {
    try {
      integrations = await loadIntegrations();
    } catch (error) {
      ctx.message(errorText(error), "bad");
    }
    if (!disposed) ctx.render();
  };

  const readHerdr = async () => {
    herdr = await herdrPreview().catch(() => null);
    if (!disposed) ctx.render();
  };

  const loadEffective = async () => {
    const methods = new Set(handlerGroups().flatMap(({ items }) => items.flatMap(({ emptyFrom }) => emptyFrom ?? [])));
    for (const method of methods) {
      const found = await bridge.request(method).catch(() => null);
      effective.set(method, (found as unknown as { folders?: { path: string }[] } | null)?.folders?.map(({ path }) => path) ?? []);
    }
    if (!disposed && methods.size > 0) ctx.render();
  };

  const pick = async (from: string | null, then: (path: string) => void) => {
    const path = await bridge.pickFolder(from);
    if (path) then(path);
  };

  const folderList = (item: HandlerItem, value: string[], set: (next: string[]) => void): HTMLElement => {
    const paths = value.length === 0 && item.emptyFrom ? (effective.get(item.emptyFrom) ?? []) : value;
    return h(
      "div",
      { class: "st-folders" },
      ...paths.map((path) => h("div", { class: "st-inline" }, h("code", { title: path }, shortenHome(path)), value.length > 0 ? button(tr("settings.remove"), () => set(value.filter((other) => other !== path))) : null)),
      button(tr("settings.add_folder"), () => void pick(paths.at(-1) ?? null, (path) => set([...new Set([...paths, path])]))),
    );
  };

  const install = async (row: Integration, method: "integration.install" | "integration.uninstall") => {
    busy = true;
    ctx.render();
    try {
      await bridge.request(method, { target: row.target });
      ctx.message(tr(method === "integration.install" ? "settings.integration_installed" : "settings.integration_removed", { name: row.label ?? row.target }));
    } catch (error) {
      ctx.message(errorText(error), "bad");
    }
    busy = false;
    await readIntegrations();
  };

  const control = (item: HandlerItem): HTMLElement => {
    const id = `${item.section}.${item.key}`;
    const value = state.configValue(item.section, item.key);
    const set = (next: unknown) => state.editConfig(item.section, item.key, next);
    if (item.kind === "bool") return toggle(value === true, item.label, set);
    if (item.kind === "enum") {
      const options = item.values!.map(([option, label]) => ({ value: option, label }));
      return options.length <= 4 ? segmented(options, String(value), set, item.label) : select(options, String(value), set, item.label);
    }
    if (item.kind === "folders") return folderList(item, value as string[], set);
    if (item.kind === "folder") {
      const path = value as string;
      return h("div", { class: "st-folders" }, path ? h("div", { class: "st-inline" }, h("code", { title: path }, shortenHome(path)), button(tr("settings.remove"), () => set(""))) : null, button(tr("settings.choose_folder"), () => void pick(path || null, set)));
    }
    if (item.kind === "text") return input(typeof value === "string" ? value : "", (next) => set(item.nullable && !next.trim() ? null : next.trim()), { placeholder: item.placeholder, label: item.label, width: 340 });
    return input(String(value), (next) => {
      const number = Number(next);
      const wrong = next.trim() === "" || !Number.isFinite(number) || (item.integer && !Number.isInteger(number)) || (item.min !== undefined && number < item.min) || (item.max !== undefined && number > item.max);
      if (wrong) {
        problems.set(id, tr(`settings.enter_${item.integer ? "integer" : "number"}${item.min !== undefined ? "_min" : ""}${item.max !== undefined ? "_max" : ""}`, { min: item.min ?? "", max: item.max ?? "" }));
        ctx.render();
      } else {
        problems.delete(id);
        set(number);
      }
    }, { label: item.label, width: 120 });
  };

  const row = (item: HandlerItem): HTMLElement => {
    const problem = problems.get(`${item.section}.${item.key}`);
    const parts = [item.help ?? "", item.restart ? tr("settings.applies_after_you_reopen_handler") : ""].filter(Boolean).join(" ");
    const changed = state.configPending(item.section, item.key) !== null;
    const sound = item.key === "done_path" ? "done" : item.key === "request_path" ? "request" : null;
    const element = control(item);
    return field(item.label, h("span", {}, parts, problem ? h("span", { class: "st-problem" }, ` ${problem}`) : null), sound ? h("div", { class: "st-inline" }, element, button(tr("settings.play"), () => bridge.playSound(sound, (state.configValue(item.section, item.key) as string | null) || null))) : element, changed);
  };

  const themeSelect = (key: "name", label: string): HTMLElement => {
    const value = state.configValue("theme", key);
    const current = typeof value === "string" ? (canonicalThemeName(value) ?? value) : NO_THEME;
    const options = [{ value: NO_THEME, label: tr("settings.not_set_2") }, ...THEME_NAMES.map((name) => ({ value: name, label: name }))];
    if (current && !options.some((option) => option.value === current)) options.push({ value: current, label: current });
    const pending = state.configPending("theme", key);
    return select(options, pending && pending.value === null ? NO_THEME : current, (next) => state.editConfig("theme", key, next === NO_THEME ? null : next), label);
  };

  const look = (): HTMLElement =>
    section(
      tr("settings.appearance"),
      card(
        field(tr("settings.theme"), tr("settings.selecting_a_theme_previews_its_colors"), themeSelect("name", tr("settings.theme")), state.configPending("theme", "name") !== null),
        field(tr("settings.accent_color"), tr("settings.enter_a_color_name_or_rrggbb"), input(String(state.configValue("ui", "accent")), (value) => state.editConfig("ui", "accent", value.trim() || null), { label: tr("settings.accent_color"), width: 160 }), state.configPending("ui", "accent") !== null),
      ),
    );

  const integrationSection = (): HTMLElement =>
    section(
      tr("settings.agent_integrations"),
      note(tr("settings.lets_agents_you_open_in_terminal")),
      integrations === null
        ? note(tr("settings.loading"))
        : card(
            ...integrations.map((item) => {
              const [text, tone] = INTEGRATION_STATE[item.state] ?? [tr("settings.not_on_this_computer"), "plain" as const];
              const action = item.state === "available" ? button(tr("settings.install"), () => void install(item, "integration.install"), { disabled: busy }) : item.state === "outdated" ? button(tr("settings.update"), () => void install(item, "integration.install"), { disabled: busy }) : null;
              const remove = item.state === "current" || item.state === "outdated" ? button(tr("settings.remove"), () => void install(item, "integration.uninstall"), { disabled: busy }) : null;
              return h("div", { class: "st-row" }, h("div", { class: "st-row-main" }, h("span", { class: "st-row-title" }, item.label ?? item.target, badge(text, tone))), h("span", { class: "st-row-actions always" }, action, remove));
            }),
          ),
    );

  const herdrSection = (found: HerdrImportPreview): HTMLElement =>
    section(null, card(field(tr("herdr_import.title"), tr("herdr_import.settings_row_help"), button(tr("herdr_import.import"), () => openHerdrImport(found, false, () => void readHerdr())))));

  void readIntegrations();
  void readHerdr();
  void loadEffective();

  return {
    render() {
      const locked = state.pendingConfigText() !== null;
      const needle = query.toLowerCase();
      const groups = handlerGroups().map((group) => ({ ...group, items: group.items.filter((item) => `${item.label} ${item.key} ${item.help ?? ""}`.toLowerCase().includes(needle)) })).filter((group) => group.items.length > 0);
      return [
        h("div", { class: "st-toolbar" }, searchBox(query, tr("settings.search_handler_settings"), (value) => {
          query = value;
          ctx.render();
        })),
        pathLine(store.configPayload!.path),
        locked ? note(tr("settings.youre_editing_config_toml_directly_changing"), "warn") : null,
        query ? null : look(),
        ...groups.map((group) => section(group.title, card(...group.items.map(row)))),
        query ? null : integrationSection(),
        query || !herdr ? null : herdrSection(herdr),
        query ? null : note(tr("settings.settings_written_as_tables_such_as")),
      ].filter((node) => node !== null);
    },
    refresh: () => {
      void readIntegrations();
      void readHerdr();
      void loadEffective();
    },
    save: () => ({ query }),
    dispose() {
      disposed = true;
    },
  };
}
