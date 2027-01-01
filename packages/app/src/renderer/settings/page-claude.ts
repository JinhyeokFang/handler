import { tr } from "@handler/shared/i18n";
import { bridge } from "../bridge.js";
import { h } from "../layers.js";
import { AGENT_UI_METHODS } from "../panes/agent/constants.js";
import { store } from "../store.js";
import { CLAUDE_GROUPS, EFFORTS, OTHER_KEYS, OWN_PAGE_KEYS, PERMISSION_MODES, type ClaudeItem } from "./catalog.js";
import type { Page, PageContext } from "./page.js";
import { errorText, SCOPE_LABEL, type EditableScope } from "./state.js";
import { badge, button, card, empty, field, input, note, pathLine, searchBox, section, segmented, select, textArea, type Option } from "./ui.js";

const UNSET = "";

interface Saved {
  scope: EditableScope;
  query: string;
  extraKey: string;
  extraValue: string;
  drafts: [string, string][];
}

interface PaneSettings {
  paneId: string;
  title: string;
  model: string | null;
  effort: string | null;
  mode: string;
  models: Option[];
}

export function claudePage(ctx: PageContext, find: string, saved?: unknown): Page {
  const { state } = ctx;
  const kept = saved as Saved | undefined;
  let scope: EditableScope = kept?.scope ?? "user";
  let query = kept?.query ?? find;
  let pane: PaneSettings | null = null;
  let extraKey = kept?.extraKey ?? "";
  let extraValue = kept?.extraValue ?? "";
  const drafts = new Map<string, string>(kept?.drafts);
  const problems = new Map<string, string>();
  let disposed = false;

  const loadPane = async () => {
    const focused = store.focusedPane();
    if (!focused || focused.kind !== "agent") {
      pane = null;
      return;
    }
    try {
      const [history, commands] = await Promise.all([
        bridge.request(AGENT_UI_METHODS.history, { pane_id: focused.pane_id }),
        bridge.request(AGENT_UI_METHODS.commands, { pane_id: focused.pane_id }).catch(() => ({ models: [] })),
      ]);
      const current = (history as unknown as { state: { model: string | null; effort: string | null; permission_mode: string } }).state;
      const models = (commands as unknown as { models: { value: string; displayName?: string }[] }).models ?? [];
      pane = {
        paneId: focused.pane_id,
        title: focused.label ?? focused.terminal_title_stripped ?? focused.pane_id,
        model: current.model,
        effort: current.effort,
        mode: current.permission_mode,
        models: models.map((model) => ({ value: String(model.value), label: String(model.displayName ?? model.value) })),
      };
      if (pane.model && !pane.models.some((model) => model.value === pane!.model)) pane.models.unshift({ value: pane.model, label: pane.model });
      if (!disposed) ctx.render();
    } catch (error) {
      if (!disposed) ctx.message(errorText(error), "bad");
    }
  };

  const applyToPane = (method: string, params: Record<string, unknown>, done: (target: PaneSettings) => void) => {
    const target = pane!;
    void bridge
      .request(method, { pane_id: target.paneId, ...params })
      .then(() => {
        done(target);
        ctx.message(tr("settings.applied_to_the_current_pane_this"));
        ctx.render();
      })
      .catch((error) => {
        ctx.message(errorText(error), "bad");
        ctx.render();
      });
  };

  const paneCard = (): HTMLElement | null => {
    if (!pane) return null;
    const target = pane;
    return section(
      tr("settings.current_pane"),
      note(tr("settings.applies_to_right_away_nothing_is", { title: target.title })),
      card(
        field(tr("settings.model"), null, target.models.length > 0 ? select(target.models, target.model, (model) => applyToPane(AGENT_UI_METHODS.setModel, { model }, (item) => (item.model = model)), tr("settings.model_for_the_current_pane")) : h("span", { class: "st-value" }, target.model ?? tr("settings.not_known_yet"))),
        field(
          tr("settings.effort"),
          null,
          select([{ value: UNSET, label: tr("settings.model_default") }, ...[...EFFORTS, ["max", "max"] as [string, string]].map(([value, label]) => ({ value, label }))], target.effort ?? UNSET, (value) => applyToPane(AGENT_UI_METHODS.setEffort, { effort: value || null }, (item) => (item.effort = value || null)), tr("settings.effort_for_the_current_pane")),
        ),
        field(tr("settings.permission_mode"), null, select(PERMISSION_MODES.map(([value, label]) => ({ value, label })), target.mode, (mode) => applyToPane(AGENT_UI_METHODS.setPermissionMode, { mode }, (item) => (item.mode = mode)), tr("settings.permission_mode_for_the_current_pane"))),
      ),
    );
  };

  const describe = (item: ClaudeItem, value: unknown): string => {
    if (typeof value === "boolean") return value ? tr("settings.on") : tr("settings.off");
    if (Array.isArray(value)) return value.join(", ");
    return item.values?.find(([id]) => id === value)?.[1] ?? String(value);
  };

  const applied = (item: ClaudeItem, path: string[]): string => {
    const effective = state.effective(path);
    if (!effective) return item.fallback ? tr("settings.default", { fallback: item.fallback }) : "";
    if (effective.scope === scope) return "";
    return tr("settings.currently_using_from", { scope: SCOPE_LABEL[effective.scope], value: describe(item, effective.value) });
  };

  const set = (path: string[], value: unknown) => {
    if (value === undefined) state.edit(scope, { op: "delete", path });
    else if (path[0] === "statusLine" && state.get(scope, ["statusLine", "type"]) === undefined) state.edit(scope, { op: "set", path: ["statusLine", "type"], value: "command" }, { op: "set", path, value });
    else state.edit(scope, { op: "set", path, value });
  };

  const control = (item: ClaudeItem, path: string[], own: unknown): HTMLElement => {
    if (item.kind === "bool") {
      return segmented(
        [
          { value: UNSET, label: tr("settings.not_set") },
          { value: "true", label: tr("settings.on_2") },
          { value: "false", label: tr("settings.off_2") },
        ],
        own === undefined ? UNSET : String(own),
        (value) => set(path, value === UNSET ? undefined : value === "true"),
        item.label,
      );
    }
    if (item.kind === "enum") {
      const options = [{ value: UNSET, label: tr("settings.not_set") }, ...item.values!.map(([value, label]) => ({ value, label }))];
      if (typeof own === "string" && !options.some((option) => option.value === own)) options.push({ value: own, label: own });
      return select(options, own === undefined ? UNSET : String(own), (value) => set(path, value === UNSET ? undefined : value), item.label);
    }
    if (item.kind === "list") {
      const area = textArea(Array.isArray(own) ? own.join("\n") : "", () => undefined, { label: item.label, rows: 3 });
      area.addEventListener("change", () => {
        const lines = area.value.split("\n").map((line) => line.trim()).filter(Boolean);
        set(path, lines.length > 0 ? lines : undefined);
      });
      return area;
    }
    const row = h("div", { class: "st-inline" });
    row.append(
      input(own === undefined ? "" : String(own), (value) => {
        problems.delete(item.key);
        if (item.kind === "number") {
          const number = Number(value);
          if (value.trim() === "") set(path, undefined);
          else if (!Number.isFinite(number) || number < 0) {
            problems.set(item.key, tr("settings.enter_a_number"));
            ctx.render();
          } else set(path, number);
        } else if (value === "" && !item.key.startsWith("attribution.")) set(path, undefined);
        else set(path, value);
      }, { placeholder: item.placeholder ?? (own === undefined ? tr("settings.not_set") : tr("settings.dont_add")), label: item.label, width: item.kind === "number" ? 120 : 300 }),
    );
    if (item.key.startsWith("attribution.") && own !== "") row.append(button(tr("settings.dont_add_2"), () => set(path, "")));
    if (own !== undefined) row.append(button(tr("settings.delete"), () => set(path, undefined), { title: tr("settings.deletes_this_key_from_this_file") }));
    return row;
  };

  const itemRow = (item: ClaudeItem): HTMLElement => {
    const path = item.key.split(".");
    const own = state.get(scope, path);
    const help = [item.help, item.restart ? tr("settings.doesnt_apply_to_sessions_that_are") : "", applied(item, path)].filter(Boolean).join(" ");
    const problem = problems.get(item.key);
    return field(item.label, h("span", {}, help, problem ? h("span", { class: "st-problem" }, ` ${problem}`) : null, h("code", { class: "st-key" }, item.key)), control(item, path, own));
  };

  const jsonRow = (key: string, value: unknown): HTMLElement => {
    const id = `${scope}:${key}`;
    const text = JSON.stringify(value, null, 2);
    const problem = problems.get(id);
    const area = textArea(drafts.get(id) ?? text, (next) => drafts.set(id, next), { label: key, rows: Math.min(12, text.split("\n").length) });
    area.addEventListener("change", () => {
      try {
        const parsed = JSON.parse(area.value) as unknown;
        problems.delete(id);
        drafts.delete(id);
        set([key], parsed);
      } catch (error) {
        problems.set(id, tr("settings.not_valid_json", { message: (error as Error).message }));
        ctx.render();
      }
    });
    return h(
      "div",
      { class: "st-json" },
      h("div", { class: "st-json-head" }, h("code", {}, key), button(tr("settings.delete"), () => {
        drafts.delete(id);
        problems.delete(id);
        set([key], undefined);
      })),
      area,
      problem ? note(problem, "bad") : null,
    );
  };

  const others = (): HTMLElement => {
    const known = new Set(CLAUDE_GROUPS.flatMap((group) => group.items.map((item) => item.key.split(".")[0]!)));
    const settings = state.settings(scope);
    const keys = Object.keys(settings).filter((key) => key !== "$schema" && !OWN_PAGE_KEYS[key] && (!known.has(key) || typeof settings[key] === "object"));
    const visible = keys.filter((key) => key !== "permissions" && key !== "fallbackModel" && key !== "claudeMdExcludes" && key.toLowerCase().includes(query.toLowerCase()));
    const list = h("datalist", { id: "st-claude-keys" }, ...OTHER_KEYS.filter((key) => settings[key] === undefined).map((key) => h("option", { value: key })));
    const problem = problems.get("new");
    return section(
      tr("settings.other_keys"),
      note(tr("settings.view_and_edit_keys_that_arent")),
      visible.length > 0 ? card(...visible.map((key) => jsonRow(key, settings[key]))) : null,
      card(
        h(
          "div",
          { class: "st-inline st-add" },
          input(extraKey, (value) => (extraKey = value.trim()), { placeholder: tr("settings.key_name"), mono: true, label: tr("settings.name_of_the_key_to_add"), width: 240, list: "st-claude-keys" }),
          list,
          input(extraValue, (value) => (extraValue = value), { placeholder: tr("settings.value_such_as_true_30_or"), mono: true, label: tr("settings.value_for_the_new_key"), width: 280 }),
          button(tr("settings.add"), () => {
            problems.delete("new");
            if (!/^[$A-Za-z][\w$]*$/.test(extraKey)) problems.set("new", tr("settings.enter_a_key_name"));
            else if (OWN_PAGE_KEYS[extraKey]) problems.set("new", tr("settings.change_in", { extraKey, page: OWN_PAGE_KEYS[extraKey] }));
            else if (settings[extraKey] !== undefined) problems.set("new", tr("settings.already_exists", { extraKey }));
            else {
              try {
                const value = JSON.parse(extraValue) as unknown;
                const key = extraKey;
                extraKey = "";
                extraValue = "";
                set([key], value);
                return;
              } catch {
                problems.set("new", tr("settings.enter_the_value_as_json_put"));
              }
            }
            ctx.render();
          }),
        ),
        problem ? note(problem, "bad") : null,
      ),
    );
  };

  const managed = (): HTMLElement | null => {
    const settings = state.settings("managed");
    if (Object.keys(settings).length === 0) return null;
    return section(tr("settings.set_by_your_administrator"), note(tr("settings.takes_priority_over_all_other_files")), pathLine(state.path("managed"), tr("settings.files_read")), h("pre", { class: "st-pre" }, JSON.stringify(settings, null, 2)));
  };

  const trusted = (): HTMLElement | null => {
    const folders = state.overview!.trusted;
    return section(
      tr("settings.trusted_folders"),
      note(tr("settings.when_you_open_a_folder_for")),
      pathLine(state.overview!.claude_json, tr("settings.files_read")),
      folders.length > 0 ? card(...folders.map((folder) => h("div", { class: "st-row" }, h("div", { class: "st-row-main" }, h("span", { class: "st-row-sub mono" }, folder.path)), folder.exists ? null : badge(tr("settings.this_folder_no_longer_exists"))))) : empty(tr("settings.no_trusted_folders")),
    );
  };

  void loadPane();

  return {
    render() {
      const scopes = state.scopes();
      if (!scopes.includes(scope)) scope = scopes[0]!;
      const broken = state.broken(scope);
      const needle = query.toLowerCase();
      const groups = CLAUDE_GROUPS.map((group) => ({ ...group, items: group.items.filter((item) => `${item.label} ${item.key} ${item.help}`.toLowerCase().includes(needle)) })).filter((group) => group.items.length > 0);
      return [
        ...(query ? [] : [paneCard()].filter((item) => item !== null)),
        h("div", { class: "st-toolbar" }, segmented(scopes.map((value) => ({ value, label: SCOPE_LABEL[value] })), scope, (value) => {
          scope = value;
          ctx.render();
        }, tr("settings.save_to")), searchBox(query, tr("settings.search_settings"), (value) => {
          query = value;
          ctx.render();
        })),
        pathLine(state.path(scope)),
        ...(broken ? [note(tr("settings.this_file_cant_be_read_so", { broken }), "bad")] : [...groups.map((group) => section(group.title, card(...group.items.map(itemRow)))), others()]),
        ...(query ? [] : [managed(), trusted()].filter((item) => item !== null)),
      ];
    },
    refresh: () => void loadPane(),
    save: (): Saved => ({ scope, query, extraKey, extraValue, drafts: [...drafts] }),
    dispose() {
      disposed = true;
    },
  };
}
