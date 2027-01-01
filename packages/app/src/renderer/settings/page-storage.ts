import { tr } from "@handler/shared/i18n";
import { bridge } from "../bridge.js";
import type { StorageFolder } from "../../main/storage.js";
import type { Page, PageContext } from "./page.js";
import { errorText } from "./state.js";
import { button, bytes, card, field, note, pathLine, select } from "./ui.js";

const LABEL: Record<string, [string, string]> = {
  attachments: [tr("settings.images_attached_to_conversations"), tr("settings.if_you_delete_them_they_no")],
  pastes: [tr("settings.long_text_saved_as_files"), tr("settings.files_with_long_text_you_pasted")],
  screenshots: [tr("settings.screenshots_and_recordings"), tr("settings.files_in_the_screenshots_folder_chosen")],
  snapshots: [tr("settings.copies_of_the_workspace_and_pane"), tr("settings.handler_keeps_a_set_number_and")],
};
const DAYS = ["7", "14", "30", "90"];

export function storagePage(ctx: PageContext, _find: string, saved?: unknown): Page {
  let days = (saved as { days: number } | undefined)?.days ?? 30;
  let folders: StorageFolder[] | null = null;
  let problem: string | null = null;
  let busy = false;
  let disposed = false;

  const load = async () => {
    try {
      folders = await bridge.storageFolders(days);
      problem = null;
    } catch (error) {
      problem = errorText(error);
    }
    if (!disposed) ctx.render();
  };

  const clean = async (folder: StorageFolder) => {
    const [title] = LABEL[folder.id]!;
    if (!(await ctx.ask(tr("settings.move_item_from_to_the_trash", { title, count: folder.old_count }), tr("settings.of_files_older_than_days", { days, bytes: bytes(folder.old_bytes), path: folder.path }), tr("settings.move_to_trash")))) return;
    busy = true;
    ctx.render();
    try {
      const done = await bridge.cleanStorage(folder.id, days);
      ctx.message(tr(done.failed ? "settings.moved_some_to_trash" : "settings.moved_to_trash", { count: done.count, bytes: bytes(done.bytes), failed: done.failed }), done.failed ? "bad" : "plain");
    } catch (error) {
      ctx.message(errorText(error), "bad");
    }
    busy = false;
    await load();
  };

  void load();

  return {
    render() {
      if (!folders) return [note(problem ?? tr("settings.measuring"), problem ? "bad" : "plain")];
      return [
        card(field(tr("settings.files_count_as_old_after"), tr("settings.only_files_older_than_this_move"), select(DAYS.map((value) => ({ value, label: tr("settings.day", { days: value }) })), String(days), (value) => {
          days = Number(value);
          void load();
        }, tr("settings.files_count_as_old_after")))),
        problem ? note(problem, "bad") : null,
        ...folders.map((folder) => {
          const [title, help] = LABEL[folder.id] ?? [folder.id, ""];
          return card(
            field(
              `${title} · ${bytes(folder.bytes)}`,
              tr("settings.file_2", { count: folder.count, help }),
              folder.cleanable ? button(folder.old_count > 0 ? tr("settings.move", { count: folder.old_count, bytes: bytes(folder.old_bytes) }) : tr("settings.nothing_to_move"), () => void clean(folder), { disabled: busy || folder.old_count === 0 }) : null,
            ),
            pathLine(folder.path, tr("settings.folder")),
          );
        }),
      ].filter((node) => node !== null);
    },
    refresh: () => void load(),
    save: () => ({ days }),
    dispose() {
      disposed = true;
    },
  };
}
