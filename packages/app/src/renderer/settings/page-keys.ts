import { tr } from "@handler/shared/i18n";
import type { HandlerConfig } from "@handler/shared";
import { eventCombos, formatCombo, isModifierOnly, keyMatches, keyText, matchesCombo, workingLabels } from "../keys.js";
import { h } from "../layers.js";
import { pluginKeyFields, pluginKeys } from "../plugin-host.js";
import { store } from "../store.js";
import { KEY_LABELS } from "./handler-catalog.js";
import type { Page, PageContext } from "./page.js";
import type { Json } from "./state.js";
import { button, card, empty, note, pathLine, searchBox, section } from "./ui.js";

const INDEXED = new Set(["focus_agent", "switch_tab", "switch_workspace"]);
const PLUGIN_ACTION = "plugin action ";

function valuesOf(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value] : [];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];
}

function fieldNames(): string[] {
  const plugins = pluginKeyFields().map(({ field }) => field);
  return Object.keys(store.configPayload!.defaultKeys).flatMap((field) => (field === "dashboard" ? [field, ...plugins] : [field]));
}

function defaultOf(field: string): unknown {
  return pluginKeyFields().find((entry) => entry.field === field)?.defaultKey ?? store.configPayload!.defaultKeys[field];
}

function labelOf(field: string): string {
  const plugin = pluginKeyFields().find((entry) => entry.field === field || `${PLUGIN_ACTION}${entry.action}` === field);
  if (plugin) return plugin.title;
  if (field.startsWith(PLUGIN_ACTION)) return pluginKeys().find(({ action }) => action === field.slice(PLUGIN_ACTION.length))?.title ?? field;
  const command = /^command\[(\d+)\]/.exec(field);
  if (!command) return KEY_LABELS[field] ?? field;
  const entry = store.config.keys.command[Number(command[1])];
  return entry?.description || entry?.command || field;
}

export function keysPage(ctx: PageContext, find: string, saved?: unknown): Page {
  const { state } = ctx;
  let query = (saved as { query: string } | undefined)?.query ?? find;
  let recording: string | null = null;
  let afterPrefix = false;

  const current = (field: string): string[] => {
    const pending = state.configPending("keys", field);
    if (pending?.value === null) return valuesOf(defaultOf(field));
    return valuesOf(state.configValue("keys", field) ?? defaultOf(field));
  };

  const reset = (field: string) => {
    const plugin = pluginKeyFields().some((entry) => entry.field === field);
    state.editConfig("keys", field, plugin || store.configPayload!.userFields.includes(field) ? null : defaultOf(field));
  };

  const set = (field: string, values: string[]) => state.editConfig("keys", field, values.length === 0 ? "" : values.length === 1 ? values[0] : values);

  const problems = (): Map<string, string[]> => {
    const payload = store.configPayload!;
    const fields = Object.keys(payload.defaultKeys);
    const keys: Json = { ...payload.config.keys };
    const user = new Set(payload.userFields);
    for (const field of fields) {
      const pending = state.configPending("keys", field);
      if (!pending) continue;
      keys[field] = pending.value ?? payload.defaultKeys[field];
      if (pending.value === null) user.delete(field);
      else user.add(field);
    }
    const out = new Map<string, string[]>();
    const plugins = new Map(pluginKeyFields().map(({ field, action }) => [action, field]));
    const add = (named: string, text: string) => {
      const field = plugins.get(named.replace(PLUGIN_ACTION, "")) ?? named;
      out.set(field, [...(out.get(field) ?? []), text]);
    };
    const others = pluginKeys().filter(({ action }) => !plugins.has(action));
    const given = pluginKeyFields().map(({ field, action, title }) => {
      const pending = state.configPending("keys", field);
      return { key: current(field), action, title, fromUser: pending ? pending.value !== null : (state.configValue("keys", field) ?? null) !== null };
    });
    const resolved = store.keymapFor(keys as unknown as HandlerConfig["keys"], [...user], payload.defaultKeys, [...others, ...given]);
    for (const { field, label, by } of resolved.taken) add(field.replace(/^keys\./, ""), tr("settings.is_used_by_so_it_doesnt", { key: keyText(label), label: labelOf(by.replace(/^keys\./, "")) }));
    for (const [field, bindings] of resolved.actions) {
      const working = workingLabels(resolved, bindings);
      for (const { label } of bindings) if (!working.includes(label)) add(field, tr("settings.the_app_uses_first_so_it", { key: keyText(label) }));
    }
    for (const line of resolved.diagnostics) {
      const clash = /^(.+): kept (?:keys\.)?(.+), disabled (?:keys\.(?=\w+$)|(?=plugin action ))(.+)$/.exec(line);
      if (clash) {
        add(clash[3]!, tr("settings.is_used_by_so_it_doesnt", { key: keyText(clash[1]!), label: labelOf(clash[2]!) }));
        continue;
      }
      const field = /(?:keys\.(?=\w+ = )|(?=plugin action ))(.+?) = "([^"]*)"/.exec(line);
      if (!field) continue;
      if (line.startsWith("unsafe")) add(field[1]!, tr("settings.alone_would_also_trigger_while_you", { key: keyText(field[2]!) }));
      else if (line.startsWith("reserved")) add(field[1]!, tr("settings.is_the_prefix_key_pressed_twice", { key: keyText(field[2]!) }));
      else if (line.startsWith("navigate")) add(field[1]!, tr("settings.cant_be_used_for_browsing", { key: keyText(field[2]!) }));
      else add(field[1]!, tr("settings.cant_be_used", { key: keyText(field[2]!) }));
    }
    return out;
  };

  const stop = () => {
    recording = null;
    afterPrefix = false;
    ctx.render();
  };

  const record = (event: KeyboardEvent): boolean => {
    if (recording === null) return false;
    if (event.isComposing || isModifierOnly(event)) return true;
    const combos = eventCombos(event);
    const field = recording;
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
    if (event.key === "Escape" && plain) {
      stop();
      return true;
    }
    if (combos.length === 0) return true;
    const isPrefix = store.keymap!.prefixes.some((prefix) => matchesCombo(prefix, combos));
    if (field !== "prefix" && isPrefix && !afterPrefix) {
      afterPrefix = true;
      ctx.render();
      return true;
    }
    let label = formatCombo(combos[0]!);
    if (INDEXED.has(field)) {
      if (!/(^|\+)[1-9]$/.test(label)) {
        ctx.message(tr("settings.this_shortcut_selects_by_number_so"), "bad");
        return true;
      }
      label = label.replace(/[1-9]$/, "1..9");
    }
    const value = afterPrefix ? `prefix+${label}` : label;
    recording = null;
    afterPrefix = false;
    set(field, field === "prefix" ? [value] : [...new Set([...current(field), value])]);
    return true;
  };

  const row = (field: string, wrong: string[]): HTMLElement => {
    const values = current(field);
    const defaults = valuesOf(defaultOf(field));
    const changed = values.join("\u0000") !== defaults.join("\u0000");
    const listening = recording === field;
    return h(
      "div",
      { class: `st-field${state.configPending("keys", field) ? " changed" : ""}` },
      h("div", { class: "st-field-text" }, h("div", { class: "st-field-label" }, labelOf(field)), ...wrong.map((text) => h("div", { class: "st-field-help st-problem" }, text))),
      h(
        "div",
        { class: "st-field-control st-keys" },
        ...(listening
          ? [h("span", { class: "st-recording" }, afterPrefix ? tr("settings.press_the_key_that_follows_the") : tr("settings.press_a_key")), button(tr("settings.cancel"), stop)]
          : [
              ...values.map((value) => h("span", { class: "st-keycap" }, h("kbd", {}, keyText(value)), field === "prefix" ? null : h("button", { type: "button", class: "st-keycap-remove", "aria-label": tr("settings.delete_2", { key: keyText(value) }), onclick: () => set(field, values.filter((item) => item !== value)) }, "×"))),
              values.length === 0 ? h("span", { class: "st-value" }, tr("settings.none")) : null,
              button(field === "prefix" ? tr("settings.change") : tr("settings.add"), () => {
                recording = field;
                afterPrefix = false;
                ctx.render();
              }),
              changed ? button(tr("settings.default_2"), () => reset(field), { title: defaults.map(keyText).join(", ") || tr("settings.none") }) : null,
            ].filter((node) => node !== null)),
      ),
    );
  };

  return {
    back() {
      if (recording === null) return false;
      stop();
      return true;
    },
    grabKey: record,
    save: () => ({ query }),
    render() {
      const wrong = problems();
      const needle = query.toLowerCase();
      const fields = fieldNames().filter((field) => `${labelOf(field)} ${field}`.toLowerCase().includes(needle) || current(field).some((value) => keyMatches(value, needle)));
      const commands = store.config.keys.command.filter((command) => `${command.description ?? ""} ${command.command}`.toLowerCase().includes(needle) || valuesOf(command.key).some((key) => keyMatches(key, needle)));
      return [
        h("div", { class: "st-toolbar" }, searchBox(query, tr("settings.search_shortcuts"), (value) => {
          query = value;
          ctx.render();
        })),
        pathLine(store.configPayload!.path),
        note(tr("settings.click_add_then_press_the_key")),
        fields.length > 0 ? card(...fields.map((field) => row(field, wrong.get(field) ?? []))) : empty(tr("settings.no_results")),
        commands.length > 0
          ? section(
              tr("settings.my_commands"),
              note(tr("settings.commands_listed_under_keys_command_in")),
              card(...commands.map((command) => h("div", { class: "st-row" }, h("div", { class: "st-row-main" }, h("span", { class: "st-row-title" }, command.description || command.command), h("span", { class: "st-row-sub mono" }, command.command)), h("span", { class: "st-keys" }, ...valuesOf(command.key).map((key) => h("span", { class: "st-keycap" }, h("kbd", {}, keyText(key)))))))),
            )
          : null,
      ].filter((node) => node !== null);
    },
  };
}
