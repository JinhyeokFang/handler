import { tr } from "@handler/shared/i18n";
import type { ClaudePlugin } from "@handler/shared";
import type { PluginManifestSetting, PluginSettingValue } from "@handler/shared/plugin-api";
import { bridge } from "../bridge.js";
import { h } from "../layers.js";
import { pluginLacksTool } from "../plugin-host.js";
import { pluginProblem, syncPlugins } from "../plugin-loader.js";
import { store } from "../store.js";
import type { Page, PageContext } from "./page.js";
import { errorText, SCOPE_LABEL, type EditableScope } from "./state.js";
import { badge, card, empty, field, input, note, pathLine, section, segmented, select, toggle } from "./ui.js";

interface HandlerPlugin {
  plugin_id: string;
  name?: string;
  version?: string;
  description?: string | null;
  enabled: boolean;
  manifest_path?: string;
  settings?: PluginManifestSetting[];
  warnings?: string[];
  missing_tools?: string[];
}

export function pluginsPage(ctx: PageContext, _find: string, saved?: unknown): Page {
  const { state } = ctx;
  let scope: EditableScope = (saved as { scope: EditableScope } | undefined)?.scope ?? "user";
  let handlerPlugins: HandlerPlugin[] | null = null;
  let values = new Map<string, Record<string, PluginSettingValue>>();
  let problem: string | null = null;
  let disposed = false;

  const load = async () => {
    try {
      const plugins = ((await bridge.request("plugin.list")) as unknown as { plugins: HandlerPlugin[] }).plugins;
      const withSettings = plugins.filter((plugin) => plugin.enabled && plugin.settings?.length);
      values = new Map(await Promise.all(withSettings.map(async ({ plugin_id }) => [plugin_id, ((await bridge.request("plugin.settings.get", { plugin_id })) as unknown as { values: Record<string, PluginSettingValue> }).values] as const)));
      handlerPlugins = plugins;
      problem = null;
      if (plugins.some((plugin) => plugin.enabled && pluginLacksTool(plugin.plugin_id) !== !!plugin.missing_tools?.length)) void syncPlugins();
    } catch (error) {
      problem = errorText(error);
    }
    if (!disposed) ctx.render();
  };

  const claudeRow = (plugin: ClaudePlugin): HTMLElement => {
    const path = ["enabledPlugins", plugin.key];
    const effective = state.effective(path);
    const on = effective?.value === true;
    const parts = [plugin.skills ? tr("settings.skills_2", { skills: plugin.skills }) : "", plugin.hooks ? tr("settings.hooks_3", { hooks: plugin.hooks }) : "", plugin.mcp ? `MCP ${plugin.mcp}` : "", plugin.agents ? tr("settings.agents", { agents: plugin.agents }) : ""].filter(Boolean).join(" · ");
    return h(
      "div",
      { class: `st-row${on ? "" : " off"}` },
      h("div", { class: "st-row-main", title: plugin.path ?? undefined }, h("span", { class: "st-row-title" }, plugin.key, plugin.version ? h("span", { class: "st-time" }, plugin.version) : null), h("span", { class: "st-row-sub" }, [plugin.description, parts].filter(Boolean).join(" · "))),
      effective ? badge(SCOPE_LABEL[effective.scope], "plain", state.path(effective.scope)) : badge(tr("settings.not_set_3")),
      h("span", { class: "st-row-actions always" }, toggle(on, tr("settings.turn_on_or_off", { key: plugin.key }), (next) => {
        state.edit(scope, { op: "set", path, value: next });
        const applied = state.effective(path);
        if (applied && applied.value !== next) ctx.message(tr("settings.the_value_in_takes_priority_so", { scope: SCOPE_LABEL[applied.scope] }), "bad");
      }, effective?.scope === "managed")),
    );
  };

  const setHandler = async (plugin: HandlerPlugin, enabled: boolean) => {
    try {
      await bridge.request(enabled ? "plugin.enable" : "plugin.disable", { plugin_id: plugin.plugin_id });
      ctx.message(tr(enabled ? "settings.turned_on" : "settings.turned_off", { name: plugin.name ?? plugin.plugin_id }));
    } catch (error) {
      ctx.message(errorText(error), "bad");
    }
    await load();
  };

  const setValue = async (plugin: HandlerPlugin, setting: PluginManifestSetting, value: PluginSettingValue) => {
    try {
      const saved = (await bridge.request("plugin.settings.set", { plugin_id: plugin.plugin_id, key: setting.key, value })) as unknown as { values: Record<string, PluginSettingValue> };
      values.set(plugin.plugin_id, saved.values);
      ctx.message(tr("settings.saved", { value: `「${setting.title}」` }));
    } catch (error) {
      ctx.message(errorText(error), "bad");
    }
    if (!disposed) ctx.render();
  };

  const settingControl = (plugin: HandlerPlugin, setting: PluginManifestSetting, value: PluginSettingValue): HTMLElement => {
    const save = (next: PluginSettingValue) => void setValue(plugin, setting, next);
    if (setting.type === "boolean") return toggle(value === true, setting.title, save);
    if (setting.type === "select") return select(setting.options, String(value), save, setting.title);
    if (setting.type === "string") return input(String(value), save, { label: setting.title });
    return input(String(value), (typed) => {
      const number = Number(typed);
      if (typed.trim() !== "" && Number.isFinite(number)) return save(number);
      ctx.message(tr("settings.enter_a_number_for", { title: setting.title }), "bad");
      ctx.render();
    }, { label: setting.title, width: 120 });
  };

  const settingFields = (plugin: HandlerPlugin): HTMLElement[] => {
    const saved = values.get(plugin.plugin_id);
    if (!saved) return [];
    return (plugin.settings ?? []).map((setting) => field(setting.title, setting.description, settingControl(plugin, setting, saved[setting.key]!), saved[setting.key] !== setting.default));
  };

  const problemsOf = (plugin: HandlerPlugin): string => (plugin.enabled ? [pluginProblem(plugin.plugin_id), ...(plugin.warnings ?? [])].filter(Boolean).join("\n") : "");

  const needOf = (plugin: HandlerPlugin): string => (plugin.missing_tools?.length ? tr("settings.this_computer_doesnt_have_install_it", { tools: plugin.missing_tools.join(", ") }) : "");

  const handlerRow = (plugin: HandlerPlugin): HTMLElement =>
    h(
      "div",
      { class: `st-row${plugin.enabled ? "" : " off"}` },
      h("div", { class: "st-row-main", title: plugin.manifest_path }, h("span", { class: "st-row-title" }, plugin.name ?? plugin.plugin_id, plugin.version ? h("span", { class: "st-time" }, plugin.version) : null), h("span", { class: "st-row-sub" }, plugin.description ?? plugin.plugin_id), needOf(plugin) ? h("span", { class: "st-row-sub warn" }, needOf(plugin)) : null),
      problemsOf(plugin) ? badge(tr("settings.has_a_problem"), pluginProblem(plugin.plugin_id) ? "bad" : "warn", problemsOf(plugin)) : null,
      h("span", { class: "st-row-actions always" }, toggle(plugin.enabled, tr("settings.turn_on_or_off_2", { pluginId: plugin.plugin_id }), (on) => void setHandler(plugin, on))),
    );

  void load();

  return {
    render() {
      const scopes = state.scopes();
      if (!scopes.includes(scope)) scope = scopes[0]!;
      const plugins = state.overview!.plugins;
      const registry = store.configPayload!.path.replace(/[^/]+$/, "plugins.json");
      return [
        section(
          tr("settings.claude_code_plugins"),
          h("div", { class: "st-toolbar" }, segmented(scopes.map((value) => ({ value, label: SCOPE_LABEL[value] })), scope, (value) => {
            scope = value;
            ctx.render();
          }, tr("settings.save_to"))),
          pathLine(state.path(scope)),
          plugins.length > 0 ? card(...plugins.map(claudeRow)) : empty(tr("settings.no_plugins_installed")),
          note(tr("settings.you_cant_install_or_remove_plugins")),
        ),
        section(
          tr("settings.handler_plugins"),
          note(tr("settings.changes_take_effect_right_away")),
          pathLine(registry),
          problem ? note(problem, "bad") : handlerPlugins === null ? note(tr("settings.loading")) : handlerPlugins.length > 0 ? card(...handlerPlugins.flatMap((plugin) => [handlerRow(plugin), ...settingFields(plugin)])) : empty(tr("settings.no_handler_plugins")),
        ),
      ];
    },
    refresh: () => void load(),
    save: () => ({ scope }),
    dispose() {
      disposed = true;
    },
  };
}
