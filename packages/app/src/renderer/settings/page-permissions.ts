import { tr } from "@handler/shared/i18n";
import type { ClaudeSettingsScope } from "@handler/shared";
import { h } from "../layers.js";
import type { Page, PageContext } from "./page.js";
import { SCOPE_LABEL, type EditableScope } from "./state.js";
import { badge, button, card, empty, input, note, pathLine, searchBox, section, select } from "./ui.js";

type Behavior = "deny" | "ask" | "allow";

const BEHAVIORS: { value: Behavior; label: string; help: string }[] = [
  { value: "deny", label: tr("settings.deny"), help: tr("settings.tools_that_match_cant_be_used") },
  { value: "ask", label: tr("settings.ask"), help: tr("settings.tools_that_match_ask_each_time") },
  { value: "allow", label: tr("settings.allow_2"), help: tr("settings.tools_that_match_run_without_asking") },
];

const READ_ORDER: ClaudeSettingsScope[] = ["managed", "user", "project", "local"];

interface Saved {
  query: string;
  addScope: EditableScope;
  addBehavior: Behavior;
  addRule: string;
  addFolder: string;
  editing: string | null;
  editText: string;
}

export function permissionsPage(ctx: PageContext, _find: string, saved?: unknown): Page {
  const { state } = ctx;
  let { query, addScope, addBehavior, addRule, addFolder, editing, editText } = (saved as Saved | undefined) ?? { query: "", addScope: "user", addBehavior: "allow", addRule: "", addFolder: "", editing: null, editText: "" };
  let problem: string | null = null;
  let saveEditing = () => {};

  const list = (scope: ClaudeSettingsScope, key: string): string[] => {
    const value = state.get(scope, ["permissions", key]);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  };

  const readScopes = (): ClaudeSettingsScope[] => READ_ORDER.filter((scope) => scope === "managed" || state.scopes().includes(scope));

  const scopeOptions = () => state.scopes().map((value) => ({ value, label: SCOPE_LABEL[value] }));

  const row = (scope: ClaudeSettingsScope, key: string, rule: string): HTMLElement => {
    const id = `${scope}:${key}:${rule}`;
    const path = ["permissions", key];
    if (scope !== "managed" && editing === id) {
      const field = input(editText, () => undefined, { mono: true, label: tr("settings.rule") });
      field.addEventListener("input", () => (editText = field.value));
      const save = () => {
        const next = editText.trim();
        editing = null;
        if (next && next !== rule) state.edit(scope, { op: "swap", path, from: rule, to: next });
        else ctx.render();
      };
      saveEditing = save;
      field.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) save();
      });
      requestAnimationFrame(() => field.focus());
      return h("div", { class: "st-row" }, field, button(tr("settings.change"), save, { primary: true }), button(tr("settings.cancel"), () => {
        editing = null;
        ctx.render();
      }));
    }
    return h(
      "div",
      { class: "st-row" },
      h("code", { class: "st-rule" }, rule),
      badge(SCOPE_LABEL[scope], "plain", state.path(scope)),
      scope === "managed"
        ? null
        : h("span", { class: "st-row-actions" }, button(tr("settings.edit"), () => {
            editing = id;
            editText = rule;
            ctx.render();
          }), button(tr("settings.delete"), () => state.edit(scope, { op: "without", path, value: rule }))),
    );
  };

  const rules = (key: string) =>
    readScopes()
      .flatMap((scope) => list(scope, key).map((rule) => ({ scope, rule })))
      .filter(({ rule }) => rule.toLowerCase().includes(query.toLowerCase()));

  const add = () => {
    const rule = addRule.trim();
    problem = null;
    if (!/^[A-Za-z_][\w-]*(\(.+\))?$/s.test(rule) && !rule.includes("*")) problem = tr("settings.enter_a_tool_name_or_tool");
    else if (list(addScope, addBehavior).includes(rule)) problem = tr("settings.this_rule_already_exists");
    if (problem) return ctx.render();
    addRule = "";
    state.edit(addScope, { op: "append", path: ["permissions", addBehavior], value: rule });
  };

  return {
    save: (): Saved => ({ query, addScope, addBehavior, addRule, addFolder, editing, editText }),
    back() {
      if (editing === null) return false;
      editing = null;
      ctx.render();
      return true;
    },
    finish() {
      if (editing !== null) saveEditing();
      if (!addRule.trim()) return true;
      add();
      return problem === null;
    },
    render() {
      if (!state.scopes().includes(addScope)) addScope = state.scopes()[0]!;
      const ruleField = input(addRule, () => undefined, { mono: true, placeholder: "Bash(npm run *)", label: tr("settings.rule_to_add") });
      ruleField.addEventListener("input", () => (addRule = ruleField.value));
      ruleField.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) add();
      });
      const folders = readScopes().flatMap((scope) => list(scope, "additionalDirectories").map((folder) => ({ scope, folder })));
      return [
        section(
          tr("settings.add_rule"),
          card(
            h(
              "div",
              { class: "st-inline st-add" },
              select(BEHAVIORS.map(({ value, label }) => ({ value, label })), addBehavior, (value) => (addBehavior = value), tr("settings.rule_type")),
              ruleField,
              select(scopeOptions(), addScope, (value) => {
                addScope = value;
                ctx.render();
              }, tr("settings.save_to")),
              button(tr("settings.add"), add, { primary: true }),
            ),
            problem ? note(problem, "bad") : null,
          ),
          pathLine(state.path(addScope)),
        ),
        h("div", { class: "st-toolbar" }, searchBox(query, tr("settings.search_rules"), (value) => {
          query = value;
          ctx.render();
        })),
        ...BEHAVIORS.map(({ value, label, help }) => {
          const found = rules(value);
          return section(`${label} ${found.length}`, note(help), found.length > 0 ? card(...found.map(({ scope, rule }) => row(scope, value, rule))) : empty(query ? tr("settings.no_results") : tr("settings.no_rules")));
        }),
        section(
          tr("settings.additional_folders"),
          note(tr("settings.folders_outside_the_working_folder_that")),
          card(
            ...folders.map(({ scope, folder }) => row(scope, "additionalDirectories", folder)),
            h(
              "div",
              { class: "st-inline st-add" },
              input(addFolder, (value) => (addFolder = value.trim()), { mono: true, placeholder: "~/notes", label: tr("settings.folder_to_add") }),
              button(tr("settings.add"), () => {
                if (!addFolder) return;
                const value = addFolder;
                addFolder = "";
                state.edit(addScope, { op: "append", path: ["permissions", "additionalDirectories"], value });
              }),
            ),
          ),
        ),
      ];
    },
  };
}
