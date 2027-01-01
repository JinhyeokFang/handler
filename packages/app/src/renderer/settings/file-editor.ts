import { tr } from "@handler/shared/i18n";
import { h } from "../layers.js";
import type { PageContext } from "./page.js";
import { errorText, type LoadedFile } from "./state.js";
import { backButton, button, note, openFileButton, pathLine, textArea } from "./ui.js";

export interface FileEditor {
  readonly path: string;
  render(): Node[];
  refresh(): void;
}

export function fileEditor(ctx: PageContext, path: string, options: { back: string; template?: string; about?: string | null; focus?: boolean; onBack(): void }): FileEditor {
  let file: LoadedFile | null = null;
  let moved: LoadedFile | null = null;
  let problem: string | null = null;
  let focus = options.focus ?? false;

  const drop = () => {
    ctx.state.dropFile(path);
    void load();
  };

  const keepMine = () => {
    const mine = ctx.state.fileEdit(path);
    if (!moved || mine === null) return;
    file = moved;
    moved = null;
    notice.hidden = true;
    ctx.state.editFile(file, mine);
    ctx.render();
  };

  const notice = h("div", { class: "st-note warn st-moved" }, h("span", {}, tr("settings.this_file_was_changed_somewhere_else")), button(tr("settings.overwrite_with_mine"), keepMine), button(tr("settings.discard_mine"), drop));
  notice.hidden = true;

  const load = async () => {
    try {
      const next = await ctx.state.readFile(path);
      const base = ctx.state.fileBase(path);
      const other = base !== null && base !== next.hash ? next : null;
      if (!problem && file && other?.hash === moved?.hash && (base !== null || (file.hash === next.hash && file.writable === next.writable))) return;
      moved = other;
      notice.hidden = !moved;
      if (!file || base === null) file = other ? { ...next, hash: base! } : next;
      problem = null;
    } catch (error) {
      problem = errorText(error);
    }
    ctx.render();
  };
  void load();

  return {
    path,
    refresh() {
      void load();
    },
    render() {
      const head = h("div", { class: "st-toolbar" }, backButton(options.back, options.onBack), file?.exists ? openFileButton(path) : null);
      if (problem) return [head, pathLine(path, tr("settings.file")), note(problem, "bad"), button(tr("settings.refresh"), () => void load())];
      if (!file) return [head, pathLine(path, tr("settings.file")), note(tr("settings.loading"))];
      const loaded = file;
      const pending = ctx.state.fileEdit(path);
      const content = pending ?? (loaded.exists ? loaded.content : (options.template ?? ""));
      const area = textArea(content, (value) => ctx.state.editFile(loaded, value), { readOnly: !loaded.writable, label: path });
      area.classList.add("tall");
      if (focus && loaded.writable) {
        focus = false;
        queueMicrotask(() => {
          area.focus({ preventScroll: true });
          area.setSelectionRange(0, 0);
        });
      }
      return [
        head,
        pathLine(path, loaded.writable ? tr("settings.saved_to") : tr("settings.file")),
        options.about ? note(options.about) : null,
        loaded.exists ? null : note(tr("settings.this_file_doesnt_exist_yet_enter")),
        loaded.writable ? null : note(tr("settings.this_file_cant_be_edited_here")),
        notice,
        area,
        loaded.writable ? button(tr("settings.revert_this_file"), drop) : null,
      ].filter((node) => node !== null);
    },
  };
}
