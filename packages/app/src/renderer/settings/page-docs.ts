import { folderOf, lastPart } from "@handler/shared/talk/home";
import { tr } from "@handler/shared/i18n";
import type { ClaudeDoc, ClaudeDocGroup, ClaudeNestedDocs } from "@handler/shared";
import { shortenHome } from "../kit/call.js";
import { h } from "../layers.js";
import { fileEditor, type FileEditor } from "./file-editor.js";
import type { Page, PageContext } from "./page.js";
import { errorText } from "./state.js";
import { badge, button, card, empty, input, note, searchBox, section, select } from "./ui.js";

const GROUPS: { id: ClaudeDocGroup; title: string; help: string }[] = [
  { id: "managed", title: tr("settings.administrator_instructions"), help: tr("settings.instructions_set_by_your_administrator_they") },
  { id: "user", title: tr("settings.my_instructions"), help: tr("settings.read_by_sessions_in_every_folder") },
  { id: "project", title: tr("settings.instructions_for_this_folder"), help: tr("settings.read_by_sessions_in_this_folder") },
  { id: "local", title: tr("settings.instructions_for_this_folder_only_me"), help: tr("settings.read_by_sessions_in_this_folder_2") },
  { id: "parent", title: tr("settings.instructions_from_a_parent_folder"), help: tr("settings.theyre_in_a_parent_folder_so") },
  { id: "import", title: tr("settings.imported_files"), help: tr("settings.imported_by_an_instructions_file_with") },
  { id: "rules", title: tr("settings.rules"), help: tr("settings.instructions_split_by_topic_sessions_in") },
  { id: "folders", title: tr("settings.files_in_rule_folders"), help: tr("settings.files_in_rule_folders_help") },
  { id: "auto", title: tr("settings.auto_memory"), help: tr("settings.notes_claude_wrote_while_working_in") },
  { id: "agents", title: tr("settings.subagents"), help: tr("settings.definitions_of_agents_that_claude_hands") },
  { id: "styles", title: tr("settings.output_styles"), help: tr("settings.text_that_sets_how_claude_answers") },
  { id: "keybindings", title: tr("settings.claude_code_shortcuts"), help: tr("settings.used_by_both_claude_panes_and") },
];

const TEMPLATES: Partial<Record<ClaudeDocGroup, string>> = {
  agents: tr("settings.name_name_description_when_to_hand"),
  styles: tr("settings.name_name_description_how_to_answer"),
  keybindings: '{\n  "$schema": "https://www.schemastore.org/claude-code-keybindings.json",\n  "$docs": "https://code.claude.com/docs/en/keybindings",\n  "bindings": []\n}\n',
};

type Place = "rules" | "agents" | "output-styles" | "memory";

const NEW_GROUP: Record<Place, ClaudeDocGroup> = { rules: "rules", agents: "agents", "output-styles": "styles", memory: "auto" };

interface Saved {
  query: string;
  place: string;
  name: string;
  opened: { path: string; group: ClaudeDocGroup } | null;
}

export function docsPage(ctx: PageContext, _find: string, saved?: unknown): Page {
  const { state } = ctx;
  const kept = saved as Saved | undefined;
  let query = kept?.query ?? "";
  let editor: FileEditor | null = null;
  let opened: Saved["opened"] = null;
  let place = kept?.place ?? "user:rules";
  let name = kept?.name ?? "";
  let problem: string | null = null;
  let nested: ClaudeNestedDocs | null = null;
  let nestedProblem: string | null = null;

  const loadNested = async () => {
    try {
      nested = await state.nestedDocs();
    } catch (error) {
      nestedProblem = errorText(error);
    }
    if (!editor) ctx.render();
  };
  void loadNested();

  const edit = (path: string, group: ClaudeDocGroup, focus: boolean) => {
    opened = { path, group };
    editor = fileEditor(ctx, path, {
      back: tr("settings.file_list"),
      template: TEMPLATES[group],
      focus,
      onBack: () => {
        editor = null;
        opened = null;
        ctx.render();
      },
    });
  };

  const open = (path: string, group: ClaudeDocGroup) => {
    edit(path, group, true);
    ctx.render();
  };

  const row = (doc: ClaudeDoc): HTMLElement =>
    h(
      "div",
      { class: "st-row" },
      h("button", { type: "button", class: "st-row-main", onclick: () => open(doc.path, doc.group) }, h("span", { class: "st-row-title" }, lastPart(doc.path), doc.exists ? null : badge(tr("settings.doesnt_exist_yet")), doc.excluded ? badge(tr("settings.not_read"), "plain", tr("settings.listed_in_claude_md_files_to")) : null, state.fileEdit(doc.path) === null ? null : badge(tr("settings.not_saved"), "accent")), h("span", { class: "st-row-sub mono" }, shortenHome(doc.path)), doc.imported_by ? h("span", { class: "st-row-sub" }, tr("settings.imported_by", { file: shortenHome(doc.imported_by) })) : null, doc.description ? h("span", { class: "st-row-sub" }, doc.description) : null),
    );

  const nestedSection = (matches: (doc: ClaudeDoc) => boolean): HTMLElement | null => {
    const title = tr("settings.instructions_from_subfolders");
    if (nestedProblem) return section(title, note(tr("settings.couldnt_read_the_subfolders", { nestedProblem }), "bad"));
    if (!nested) return section(title, note(tr("settings.searching")));
    const docs = nested.docs.filter(matches);
    if (docs.length === 0) return null;
    return section(title, note(tr("settings.read_when_claude_works_with_files")), nested.partial ? note(tr("settings.there_are_many_subfolders_so_only"), "warn") : null, card(...docs.map(row)));
  };

  const places = (): { value: string; label: string; dir: string; place: Place }[] => {
    const home = folderOf(state.path("user"));
    const project = folderOf(state.path("project"));
    const remembered = state.overview!.docs.find((doc) => doc.group === "auto")?.path;
    const memory = remembered && folderOf(remembered);
    const out: { value: string; label: string; dir: string; place: Place }[] = [
      { value: "user:rules", label: tr("settings.rules_all_folders"), dir: `${home}/rules`, place: "rules" },
      { value: "user:agents", label: tr("settings.subagents_all_folders"), dir: `${home}/agents`, place: "agents" },
      { value: "user:output-styles", label: tr("settings.output_styles_all_folders"), dir: `${home}/output-styles`, place: "output-styles" },
    ];
    if (project !== home) {
      out.push(
        { value: "project:rules", label: tr("settings.rules_this_folder"), dir: `${project}/rules`, place: "rules" },
        { value: "project:agents", label: tr("settings.subagents_this_folder"), dir: `${project}/agents`, place: "agents" },
        { value: "project:output-styles", label: tr("settings.output_styles_this_folder"), dir: `${project}/output-styles`, place: "output-styles" },
      );
    }
    if (memory) out.push({ value: "memory", label: tr("settings.auto_memory_this_folder"), dir: memory, place: "memory" });
    return out;
  };

  const create = () => {
    const target = places().find((item) => item.value === place) ?? places()[0]!;
    const clean = name.trim().replace(/\.md$/, "");
    problem = null;
    if (!clean || clean.startsWith(".") || /[/\\\0]/.test(clean)) problem = tr("settings.enter_a_file_name_without");
    const path = `${target.dir}/${clean}.md`;
    if (!problem && state.overview!.docs.some((doc) => doc.path === path && doc.exists)) problem = tr("settings.theres_already_a_file_with_this");
    if (problem) return ctx.render();
    name = "";
    open(path, NEW_GROUP[target.place]);
  };

  if (kept?.opened) edit(kept.opened.path, kept.opened.group, false);

  return {
    refresh: () => editor?.refresh(),
    refocus: () => editor?.refresh(),
    save: (): Saved => ({ query, place, name, opened }),
    back() {
      if (!editor) return false;
      editor = null;
      opened = null;
      ctx.render();
      return true;
    },
    render() {
      if (editor) return editor.render();
      const needle = query.toLowerCase();
      const matches = (doc: ClaudeDoc) => `${doc.path} ${doc.imported_by ?? ""} ${doc.description ?? ""}`.toLowerCase().includes(needle);
      const docs = state.overview!.docs.filter(matches);
      const below = nestedSection(matches);
      const shown = GROUPS.map((group) => ({ ...group, items: docs.filter((doc) => doc.group === group.id) })).filter((group) => group.items.length > 0);
      const unsaved = state.pendingFiles().filter((path) => ![...state.overview!.docs, ...(nested?.docs ?? [])].some((doc) => doc.path === path) && !state.overview!.skills.some((skill) => skill.path === path) && path !== state.overview!.snippets);
      const field = input(name, () => undefined, { mono: true, placeholder: tr("settings.file_name"), label: tr("settings.new_file_name"), width: 220 });
      field.addEventListener("input", () => (name = field.value));
      field.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) create();
      });
      return [
        h("div", { class: "st-toolbar" }, searchBox(query, tr("settings.search_files"), (value) => {
          query = value;
          ctx.render();
        })),
        unsaved.length > 0 ? section(tr("settings.new_file_not_saved_yet"), card(...unsaved.map((path) => row({ group: "rules", path, exists: false, writable: true, description: null, imported_by: null, excluded: false })))) : null,
        ...(shown.length > 0 ? shown.map((group) => section(group.title, note(group.help), card(...group.items.map(row)))) : below ? [] : [empty(tr("settings.no_results"))]),
        below,
        section(
          tr("settings.new_file"),
          card(h("div", { class: "st-inline st-add" }, select(places().map(({ value, label }) => ({ value, label })), place, (value) => (place = value), tr("settings.create_in")), field, h("span", { class: "st-value" }, ".md"), button(tr("settings.create"), create)), problem ? note(problem, "bad") : null),
        ),
      ].filter((node) => node !== null);
    },
  };
}
