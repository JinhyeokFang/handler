import { tr } from "@handler/shared/i18n";
import type { ClaudeSettingsScope, SettingsOp } from "@handler/shared";
import { h } from "../layers.js";
import { HOOK_EVENTS } from "./catalog.js";
import type { Page, PageContext } from "./page.js";
import { SCOPE_LABEL, type EditableScope, type Json } from "./state.js";
import { backButton, badge, button, card, empty, field, input, note, pathLine, searchBox, section, select, textArea, toggle } from "./ui.js";

interface HookEntry {
  scope: ClaudeSettingsScope | "plugin";
  source: string;
  path: string;
  event: string;
  matcher: string;
  group: Json | null;
  hook: Json;
}

interface Draft {
  original: HookEntry | null;
  readOnly: boolean;
  scope: EditableScope;
  event: string;
  matcher: string;
  type: string;
  fields: Record<string, string>;
  flags: Record<string, boolean>;
  rest: Json;
  problem: string | null;
}

interface Saved {
  query: string;
  draft: Draft | null;
  hookAt: number;
}

const TYPES = [
  { value: "command", label: tr("settings.run_a_command") },
  { value: "prompt", label: tr("settings.ask_the_model") },
  { value: "agent", label: tr("settings.hand_off_to_an_agent") },
  { value: "http", label: tr("settings.send_to_a_url") },
  { value: "mcp_tool", label: tr("settings.call_an_mcp_tool") },
];

interface FieldInfo {
  key: string;
  label: string;
  help: string;
  number?: boolean;
  long?: boolean;
  required?: boolean;
}

const IF_FIELD: FieldInfo = { key: "if", label: tr("settings.condition"), help: tr("settings.enter_it_like_a_permission_rule") };
const TIMEOUT_FIELD: FieldInfo = { key: "timeout", label: tr("settings.time_limit_seconds"), help: tr("settings.leave_empty_to_use_the_default_4"), number: true };
const STATUS_FIELD: FieldInfo = { key: "statusMessage", label: tr("settings.text_shown_while_running"), help: tr("settings.leave_empty_to_show_the_default") };

const TYPE_FIELDS: Record<string, FieldInfo[]> = {
  command: [{ key: "command", label: tr("settings.command"), help: tr("settings.the_event_arrives_as_json_on"), long: true, required: true }, IF_FIELD, TIMEOUT_FIELD, STATUS_FIELD],
  prompt: [{ key: "prompt", label: tr("settings.question"), help: tr("settings.arguments_is_replaced_with_the_event"), long: true, required: true }, { key: "model", label: tr("settings.model"), help: tr("settings.leave_empty_to_use_the_default_5") }, IF_FIELD, TIMEOUT_FIELD, STATUS_FIELD],
  agent: [{ key: "prompt", label: tr("settings.instructions"), help: tr("settings.arguments_is_replaced_with_the_event"), long: true, required: true }, { key: "model", label: tr("settings.model"), help: tr("settings.leave_empty_to_use_the_default_5") }, IF_FIELD, TIMEOUT_FIELD, STATUS_FIELD],
  http: [{ key: "url", label: tr("settings.url"), help: tr("settings.sends_the_event_with_post"), required: true }, IF_FIELD, TIMEOUT_FIELD, STATUS_FIELD],
  mcp_tool: [{ key: "server", label: tr("settings.mcp_server"), help: tr("settings.the_name_of_a_connected_server"), required: true }, { key: "tool", label: tr("settings.tool"), help: tr("settings.the_name_of_a_tool_on"), required: true }, IF_FIELD, TIMEOUT_FIELD, STATUS_FIELD],
};

const TYPE_FLAGS: Record<string, { key: string; label: string; help: string }[]> = {
  command: [
    { key: "async", label: tr("settings.run_asynchronously"), help: tr("settings.claude_doesnt_wait_for_this_command") },
    { key: "once", label: tr("settings.once_per_session"), help: tr("settings.runs_only_once_in_a_session") },
  ],
};

function eventLabel(name: string): string {
  return HOOK_EVENTS.find((event) => event.name === name)?.label ?? tr("settings.new_events_in_claude_code");
}

function summary(hook: Json): string {
  if (hook.type === "mcp_tool") return `${String(hook.server ?? "")} · ${String(hook.tool ?? "")}`;
  return [hook.command ?? hook.prompt ?? hook.url ?? "", ...(Array.isArray(hook.args) ? hook.args : [])].map(String).join(" ");
}

function groupsOf(settings: Json, event: string): Json[] {
  const groups = (settings.hooks as Json | undefined)?.[event];
  return Array.isArray(groups) ? groups.filter((group): group is Json => typeof group === "object" && group !== null) : [];
}

function hooksIn(group: Json): Json[] {
  return Array.isArray(group.hooks) ? group.hooks.filter((hook): hook is Json => typeof hook === "object" && hook !== null) : [];
}

export function removeHookOps(entry: { event: string; group: Json; hook: Json }): SettingsOp[] {
  const path = ["hooks", entry.event];
  const hooks = hooksIn(entry.group);
  if (hooks.length <= 1) return [{ op: "without", path, value: entry.group }];
  return [{ op: "swap", path, from: entry.group, to: { ...entry.group, hooks: hooks.filter((hook) => hook !== entry.hook) } }];
}

export function addHookOps(settings: Json, event: string, matcher: string, hook: Json): SettingsOp[] {
  const path = ["hooks", event];
  const group = groupsOf(settings, event).find((item) => String(item.matcher ?? "") === matcher);
  if (group) return [{ op: "swap", path, from: group, to: { ...group, hooks: [...hooksIn(group), hook] } }];
  return [{ op: "append", path, value: matcher ? { matcher, hooks: [hook] } : { hooks: [hook] } }];
}

export function hooksPage(ctx: PageContext, _find: string, saved?: unknown): Page {
  const { state } = ctx;
  const kept = saved as Saved | undefined;
  let query = kept?.query ?? "";
  let draft: Draft | null = kept?.draft ?? null;
  if (draft?.original?.group && kept!.hookAt >= 0) draft.original.hook = hooksIn(draft.original.group)[kept!.hookAt]!;

  const entries = (): HookEntry[] => {
    const out: HookEntry[] = [];
    for (const scope of ["managed", ...state.scopes()] as ClaudeSettingsScope[]) {
      const settings = state.settings(scope);
      for (const event of Object.keys((settings.hooks as Json | undefined) ?? {})) {
        for (const group of groupsOf(settings, event)) {
          for (const hook of hooksIn(group)) out.push({ scope, source: SCOPE_LABEL[scope], path: state.path(scope), event, matcher: String(group.matcher ?? ""), group, hook });
        }
      }
    }
    for (const item of state.overview!.plugin_hooks) out.push({ scope: "plugin", source: item.plugin, path: item.path, event: item.event, matcher: item.matcher, group: null, hook: item.hook });
    return out;
  };

  const open = (entry: HookEntry | null) => {
    const hook = entry?.hook ?? { type: "command" };
    const type = String(hook.type ?? "command");
    const known = [...(TYPE_FIELDS[type] ?? []).map((item) => item.key), ...(TYPE_FLAGS[type] ?? []).map((item) => item.key)];
    draft = {
      original: entry,
      readOnly: entry !== null && (entry.scope === "plugin" || entry.scope === "managed"),
      scope: entry && entry.scope !== "plugin" && entry.scope !== "managed" ? entry.scope : (state.scopes()[0] ?? "user"),
      event: entry?.event ?? "PreToolUse",
      matcher: entry?.matcher ?? "",
      type,
      fields: Object.fromEntries((TYPE_FIELDS[type] ?? []).map((item) => [item.key, hook[item.key] === undefined ? "" : String(hook[item.key])])),
      flags: Object.fromEntries((TYPE_FLAGS[type] ?? []).map((item) => [item.key, hook[item.key] === true])),
      rest: Object.fromEntries(Object.entries(hook).filter(([key]) => key !== "type" && !known.includes(key))),
      problem: null,
    };
    ctx.render();
  };

  const close = () => {
    draft = null;
    ctx.render();
  };

  const build = (item: Draft): Json | string => {
    const hook: Json = { type: item.type };
    for (const info of TYPE_FIELDS[item.type] ?? []) {
      const value = item.fields[info.key]?.trim() ?? "";
      if (!value) {
        if (info.required) return tr("settings.enter_a_value_for", { label: info.label });
        continue;
      }
      if (info.number) {
        const number = Number(value);
        if (!Number.isFinite(number) || number <= 0) return tr("settings.must_be_a_number_greater_than", { label: info.label });
        hook[info.key] = number;
      } else hook[info.key] = value;
    }
    for (const info of TYPE_FLAGS[item.type] ?? []) if (item.flags[info.key]) hook[info.key] = true;
    return { ...hook, ...item.rest };
  };

  const commit = () => {
    const item = draft!;
    const hook = build(item);
    if (typeof hook === "string") {
      item.problem = hook;
      return ctx.render();
    }
    const matcher = HOOK_EVENTS.find((event) => event.name === item.event)?.matcher === null ? "" : item.matcher.trim();
    const original = item.original;
    draft = null;
    if (!original?.group) return state.edit(item.scope, ...addHookOps(state.settings(item.scope), item.event, matcher, hook));
    const from = original.scope as EditableScope;
    if (from === item.scope && original.event === item.event && original.matcher === matcher) {
      const hooks = hooksIn(original.group).map((current) => (current === original.hook ? hook : current));
      return state.edit(from, { op: "swap", path: ["hooks", item.event], from: original.group, to: { ...original.group, hooks } });
    }
    state.edit(from, ...removeHookOps({ event: original.event, group: original.group, hook: original.hook }));
    state.edit(item.scope, ...addHookOps(state.settings(item.scope), item.event, matcher, hook));
  };

  const editor = (item: Draft): Node[] => {
    const event = HOOK_EVENTS.find((info) => info.name === item.event);
    const options = HOOK_EVENTS.map((info) => ({ value: info.name, label: `${info.name} · ${info.label}` }));
    if (!event) options.push({ value: item.event, label: item.event });
    const matcher = input(item.matcher, () => undefined, { mono: true, placeholder: tr("settings.leave_empty_for_all"), label: "matcher" });
    matcher.addEventListener("input", () => (item.matcher = matcher.value));
    const rows: Node[] = [
      field(tr("settings.event"), tr("settings.choose_when_it_runs"), item.readOnly ? h("span", { class: "st-value" }, item.event) : select(options, item.event, (value) => {
        item.event = value;
        ctx.render();
      }, tr("settings.event"))),
      event?.matcher === null
        ? field("matcher", tr("settings.this_event_always_runs_theres_nothing"), null)
        : field("matcher", event?.values ? tr("settings.choose_from", { matcher: event.matcher, values: event.values.join(", ") }) : (event?.matcher ?? ""), matcher),
      field(tr("settings.type"), null, item.readOnly ? h("span", { class: "st-value" }, item.type) : select(TYPES, item.type, (value) => {
        item.type = value;
        item.rest = {};
        ctx.render();
      }, tr("settings.type"))),
      ...(TYPE_FIELDS[item.type] ?? []).map((info) => {
        const value = item.fields[info.key] ?? "";
        if (info.long) return h("div", { class: "st-field tall" }, h("div", { class: "st-field-text" }, h("div", { class: "st-field-label" }, info.label), h("div", { class: "st-field-help" }, info.help)), textArea(value, (next) => (item.fields[info.key] = next), { label: info.label, rows: 5 }));
        const control = input(value, () => undefined, { mono: !info.number, label: info.label, width: info.number ? 120 : undefined });
        control.addEventListener("input", () => (item.fields[info.key] = control.value));
        return field(info.label, info.help, control);
      }),
      ...(TYPE_FLAGS[item.type] ?? []).map((info) => field(info.label, info.help, toggle(item.flags[info.key] ?? false, info.label, (on) => {
        item.flags[info.key] = on;
        ctx.render();
      }, item.readOnly))),
    ];
    if (!item.readOnly) {
      rows.push(field(tr("settings.save_to"), null, select(state.scopes().map((value) => ({ value, label: SCOPE_LABEL[value] })), item.scope, (value) => {
        item.scope = value;
        ctx.render();
      }, tr("settings.save_to"))));
    }
    return [
      backButton(tr("settings.hooks_2"), close),
      item.readOnly ? note(item.original!.scope === "plugin" ? tr("settings.this_hook_comes_from_the_plugin", { source: item.original!.source }) : tr("settings.this_hook_was_set_by_your")) : null,
      card(...rows),
      Object.keys(item.rest).length > 0 ? section(tr("settings.other_values"), note(tr("settings.these_values_are_kept_as_they")), h("pre", { class: "st-pre" }, JSON.stringify(item.rest, null, 2))) : null,
      pathLine(item.readOnly ? item.original!.path : state.path(item.scope), item.readOnly ? tr("settings.defined_in") : tr("settings.saved_to")),
      item.problem ? note(item.problem, "bad") : null,
      item.readOnly ? null : h("div", { class: "st-inline" }, button(item.original ? tr("settings.change") : tr("settings.add"), commit, { primary: true }), button(tr("settings.cancel"), close)),
    ].filter((node) => node !== null);
  };

  const row = (entry: HookEntry): HTMLElement =>
    h(
      "div",
      { class: "st-row" },
      h("button", { type: "button", class: "st-row-main", onclick: () => open(entry) }, h("span", { class: "st-row-title" }, entry.matcher ? h("code", {}, entry.matcher) : tr("settings.all"), entry.hook.type === "command" ? null : badge(TYPES.find((type) => type.value === entry.hook.type)?.label ?? String(entry.hook.type))), h("span", { class: "st-row-sub mono" }, summary(entry.hook))),
      badge(entry.source, entry.scope === "plugin" ? "accent" : "plain", entry.path),
      h("span", { class: "st-row-actions st-hook-actions" }, entry.group && entry.scope !== "managed" ? button(tr("settings.delete"), () => state.edit(entry.scope as EditableScope, ...removeHookOps({ event: entry.event, group: entry.group!, hook: entry.hook }))) : null),
    );

  const master = (): HTMLElement => {
    const effective = state.effective(["disableAllHooks"]);
    const off = effective?.value === true;
    const scope = effective && effective.scope !== "managed" ? effective.scope : "user";
    return card(
      field(
        tr("settings.use_hooks"),
        tr("settings.turning_this_off_stops_all_hooks"),
        toggle(!off, tr("settings.use_hooks"), (on) => state.edit(scope, on ? { op: "delete", path: ["disableAllHooks"] } : { op: "set", path: ["disableAllHooks"], value: true }), effective?.scope === "managed"),
      ),
      pathLine(state.path(scope)),
    );
  };

  return {
    save: (): Saved => ({ query, draft, hookAt: draft?.original?.group ? hooksIn(draft.original.group).indexOf(draft.original.hook) : -1 }),
    back() {
      if (!draft) return false;
      close();
      return true;
    },
    finish() {
      if (draft && !draft.readOnly) commit();
      return !draft?.problem;
    },
    render() {
      if (draft) return editor(draft);
      const needle = query.toLowerCase();
      const all = entries();
      const found = all.filter((entry) => `${entry.event} ${eventLabel(entry.event)} ${entry.matcher} ${entry.source} ${summary(entry.hook)}`.toLowerCase().includes(needle));
      const order = [...HOOK_EVENTS.map((event) => event.name), ...new Set(all.map((entry) => entry.event).filter((name) => !HOOK_EVENTS.some((event) => event.name === name)))];
      const shown = order.map((name) => ({ name, items: found.filter((entry) => entry.event === name) })).filter((group) => group.items.length > 0);
      return [
        master(),
        h("div", { class: "st-toolbar" }, searchBox(query, tr("settings.search_events_or_commands"), (value) => {
          query = value;
          ctx.render();
        }), button(tr("settings.add_hook"), () => open(null), { primary: true })),
        ...(shown.length > 0 ? shown.map((group) => h("section", { class: "st-section" }, h("h3", {}, group.name, h("span", { class: "st-h3-note" }, eventLabel(group.name))), card(...group.items.map(row)))) : [empty(query ? tr("settings.no_results") : tr("settings.no_hooks"))]),
      ];
    },
  };
}
