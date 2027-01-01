import { tr } from "@handler/shared/i18n";
import type { Snippet } from "@handler/shared";
import { h } from "../layers.js";
import type { Page, PageContext } from "./page.js";
import { errorText, type LoadedFile } from "./state.js";
import { button, card, empty, input, note, pathLine, textArea } from "./ui.js";

export function snippetsPage(ctx: PageContext, _find: string, saved?: unknown): Page {
  const { state } = ctx;
  let unfinished = (saved as { unfinished: Snippet[] | null } | undefined)?.unfinished ?? null;
  const path = state.overview!.snippets;
  let file: LoadedFile | null = null;
  let list: Snippet[] = [];
  let problem: string | null = null;
  let disposed = false;

  const load = async () => {
    try {
      file = await state.readFile(path);
      const content = state.fileEdit(path) ?? file.content;
      list = unfinished ?? (content.trim() ? ((JSON.parse(content) as { snippets?: Snippet[] }).snippets ?? []) : []);
      unfinished = null;
      problem = null;
    } catch (error) {
      problem = errorText(error);
    }
    if (!disposed) ctx.render();
  };

  const store = (next: Snippet[]) => {
    list = next;
    const names = next.map((item) => item.name);
    const wrong = next.find((item) => !item.name || !item.text.trim());
    const twice = names.find((name, index) => name && names.indexOf(name) !== index);
    problem = twice ? tr("settings.this_name_is_used_twice", { name: twice }) : null;
    if (!wrong && !twice) {
      const content = next.length === 0 && !file!.exists ? null : `${JSON.stringify({ snippets: next }, null, 2)}\n`;
      if (content === null) state.dropFile(path);
      else state.editFile(file!, content);
    } else ctx.render();
  };

  const incomplete = (): boolean => list.some((item, index) => !item.name || !item.text.trim() || list.findIndex((other) => other.name === item.name) !== index);

  void load();

  return {
    refresh() {
      if (state.fileEdit(path) === null && !incomplete()) void load();
    },
    save: () => ({ unfinished: unfinished ?? (incomplete() ? list : null) }),
    render() {
      if (!file) return [pathLine(path), note(problem ?? tr("settings.loading"), problem ? "bad" : "plain")];
      return [
        note(tr("settings.type_in_a_claude_panes_input")),
        pathLine(path),
        problem ? note(problem, "bad") : null,
        list.length === 0 ? empty(tr("settings.no_saved_prompts")) : null,
        ...list.map((item, index) => {
          const area = textArea(item.text, () => undefined, { label: tr("settings.text_to_send"), rows: 4, placeholder: tr("settings.enter_the_text_to_send_it") });
          area.addEventListener("change", () => store(list.map((other, at) => (at === index ? { ...other, text: area.value } : other))));
          return card(
            h(
              "div",
              { class: "st-inline" },
              h("span", { class: "st-value" }, "/"),
              input(item.name, (value) => store(list.map((other, at) => (at === index ? { ...other, name: value.trim().replace(/^\/+/, "").replace(/[\s/]+/g, "-") } : other))), { mono: true, placeholder: tr("settings.name"), label: tr("settings.name"), width: 200 }),
              h("span", { class: "st-grow" }),
              button(tr("settings.delete"), () => store(list.filter((_, at) => at !== index))),
            ),
            area,
          );
        }),
        h("div", { class: "st-inline" }, button(tr("settings.add_prompt"), () => {
          list = [...list, { name: "", text: "" }];
          ctx.render();
        }, { primary: true })),
        list.some((item) => !item.name || !item.text.trim()) ? note(tr("settings.enter_both_a_name_and_text")) : null,
      ].filter((node) => node !== null);
    },
    dispose() {
      disposed = true;
    },
  };
}
