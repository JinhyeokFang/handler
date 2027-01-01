import { locale, tr } from "@handler/shared/i18n";
import type { ClaudeSkill } from "@handler/shared";
import { h } from "../layers.js";
import { fileEditor, type FileEditor } from "./file-editor.js";
import type { Page, PageContext } from "./page.js";
import { SCOPE_LABEL, type EditableScope } from "./state.js";
import { ago, badge, button, card, empty, field, note, pathLine, searchBox, segmented, select, toggle } from "./ui.js";

type Filter = "all" | "recent" | "off";
type SkillMode = "on" | "name-only" | "user-invocable-only" | "off";

const SOURCE_LABEL: Record<ClaudeSkill["source"], string> = { user: tr("settings.my_skills"), project: tr("settings.this_folder"), plugin: tr("settings.plugins"), bundled: tr("settings.built_into_claude_code") };

const MODES: { value: SkillMode; label: string }[] = [
  { value: "on", label: tr("settings.on") },
  { value: "name-only", label: tr("settings.name_only") },
  { value: "user-invocable-only", label: tr("settings.only_when_i_ask") },
  { value: "off", label: tr("settings.off") },
];

interface Saved {
  query: string;
  filter: Filter;
  scope: EditableScope;
  opened: ClaudeSkill | null;
}

export function skillsPage(ctx: PageContext, _find: string, saved?: unknown): Page {
  const { state } = ctx;
  const kept = saved as Saved | undefined;
  let query = kept?.query ?? "";
  let filter: Filter = kept?.filter ?? "all";
  let scope: EditableScope = kept?.scope ?? "user";
  let editor: FileEditor | null = null;
  let opened: ClaudeSkill | null = null;

  const modeOf = (skill: ClaudeSkill): { mode: SkillMode; scope: string | null } => {
    const effective = state.effective(["skillOverrides", skill.name]);
    return effective ? { mode: effective.value as SkillMode, scope: SCOPE_LABEL[effective.scope] } : { mode: "on", scope: null };
  };

  const pluginOn = (skill: ClaudeSkill): boolean => state.effective(["enabledPlugins", skill.plugin!])?.value === true;

  const isOff = (skill: ClaudeSkill): boolean => (skill.source === "plugin" ? !pluginOn(skill) : modeOf(skill).mode === "off" || (skill.source === "bundled" && state.effective(["disableBundledSkills"])?.value === true));

  const setMode = (skill: ClaudeSkill, mode: SkillMode) => {
    const path = ["skillOverrides", skill.name];
    state.edit(scope, { op: "delete", path });
    if (state.effective(path)?.value !== mode && !(mode === "on" && state.effective(path) === null)) state.edit(scope, { op: "set", path, value: mode });
    const applied = modeOf(skill);
    if (applied.mode !== mode) ctx.message(tr("settings.the_value_in_takes_priority_so", { scope: applied.scope }), "bad");
  };

  const control = (skill: ClaudeSkill): HTMLElement => {
    if (skill.source === "plugin") return h("span", { class: "st-value", title: tr("settings.turned_on_and_off_by_the", { plugin: skill.plugin }) }, pluginOn(skill) ? tr("settings.on_with_the_plugin") : tr("settings.the_plugin_is_off"));
    const { mode, scope: from } = modeOf(skill);
    const element = select(MODES, mode, (value) => setMode(skill, value), tr("settings.turn_on_or_off_3", { name: skill.name }));
    if (from) element.title = tr("settings.set_in", { from });
    return element;
  };

  const edit = (skill: ClaudeSkill) => {
    if (!skill.path) return;
    opened = skill;
    editor = fileEditor(ctx, skill.path, {
      back: tr("settings.skills_3"),
      about: skill.real_path ? tr("settings.this_is_a_link_to_a", { path: skill.real_path }) : null,
      onBack: () => {
        editor = null;
        opened = null;
        ctx.render();
      },
    });
  };

  const open = (skill: ClaudeSkill) => {
    edit(skill);
    ctx.render();
  };

  const row = (skill: ClaudeSkill): HTMLElement =>
    h(
      "div",
      { class: `st-row${isOff(skill) ? " off" : ""}` },
      h(
        "button",
        { type: "button", class: "st-row-main", disabled: skill.path ? null : "", title: skill.path ?? tr("settings.this_is_built_into_claude_code"), onclick: () => open(skill) },
        h("span", { class: "st-row-title" }, `/${skill.name}`, skill.kind === "command" ? badge(tr("settings.command")) : null, skill.model_invocable ? null : badge(tr("settings.only_when_i_ask"), "plain", tr("settings.the_file_contains_disable_model_invocation"))),
        skill.description || skill.source !== "bundled" ? h("span", { class: "st-row-sub" }, skill.description ?? tr("settings.no_description")) : null,
      ),
      skill.used_at ? h("span", { class: "st-time", title: new Date(skill.used_at).toLocaleString(locale()) }, `${ago(skill.used_at)}${skill.used_count ? ` · ${tr("settings.times_used", { count: skill.used_count })}` : ""}`) : null,
      badge(skill.source === "plugin" ? skill.plugin!.split("@")[0]! : SOURCE_LABEL[skill.source], skill.source === "plugin" ? "accent" : "plain", skill.path ?? undefined),
      h("span", { class: "st-row-actions always" }, control(skill)),
    );

  if (kept?.opened) edit(kept.opened);

  return {
    refresh: () => editor?.refresh(),
    refocus: () => editor?.refresh(),
    save: (): Saved => ({ query, filter, scope, opened }),
    back() {
      if (!editor) return false;
      editor = null;
      opened = null;
      ctx.render();
      return true;
    },
    render() {
      if (editor && opened) return [h("h3", { class: "st-title" }, `/${opened.name}`), ...editor.render()];
      const scopes = state.scopes();
      if (!scopes.includes(scope)) scope = scopes[0]!;
      const skills = state.overview!.skills;
      const needle = query.toLowerCase();
      const used = skills.filter((skill) => skill.used_at !== null).sort((a, b) => b.used_at! - a.used_at!);
      const pool = filter === "recent" ? used : filter === "off" ? skills.filter(isOff) : skills;
      const found = pool.filter((skill) => `${skill.name} ${skill.description ?? ""} ${skill.plugin ?? ""}`.toLowerCase().includes(needle));
      const bundled = state.effective(["disableBundledSkills"]);
      const bundledScope = bundled && bundled.scope !== "managed" ? bundled.scope : scope;
      return [
        card(
          field(tr("settings.where_to_save_on_and_off"), tr("settings.plugin_skills_are_turned_on_and"), segmented(scopes.map((value) => ({ value, label: SCOPE_LABEL[value] })), scope, (value) => {
            scope = value;
            ctx.render();
          }, tr("settings.save_to"))),
          field(
            tr("settings.built_in_claude_code_skills"),
            tr("settings.turning_this_off_leaves_out_all"),
            toggle(bundled?.value !== true, tr("settings.built_in_claude_code_skills"), (on) => state.edit(bundledScope, on ? { op: "delete", path: ["disableBundledSkills"] } : { op: "set", path: ["disableBundledSkills"], value: true }), bundled?.scope === "managed"),
          ),
          pathLine(state.path(scope)),
        ),
        h(
          "div",
          { class: "st-toolbar" },
          segmented<Filter>([{ value: "all", label: tr("settings.all_2", { count: skills.length }) }, { value: "recent", label: tr("settings.used", { count: used.length }) }, { value: "off", label: tr("settings.off_3", { count: skills.filter(isOff).length }) }], filter, (value) => {
            filter = value;
            ctx.render();
          }, tr("settings.show")),
          searchBox(query, tr("settings.search_skills"), (value) => {
            query = value;
            ctx.render();
          }),
          button(tr("settings.refresh"), () => void ctx.reload()),
        ),
        found.length > 0 ? card(...found.map(row)) : empty(filter === "recent" && !query ? tr("settings.claude_code_has_no_record_of") : query ? tr("settings.no_results") : tr("settings.no_skills")),
        skills.some((skill) => skill.source === "bundled") ? note(tr("settings.built_in_claude_code_skills_are")) : note(tr("settings.built_in_claude_code_skills_appear")),
      ];
    },
  };
}
