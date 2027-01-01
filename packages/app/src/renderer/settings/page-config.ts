import { tr } from "@handler/shared/i18n";
import { bridge } from "../bridge.js";
import { h } from "../layers.js";
import { store } from "../store.js";
import type { Page, PageContext } from "./page.js";
import { errorText } from "./state.js";
import { button, note, openFileButton, pathLine, textArea } from "./ui.js";

export function configPage(ctx: PageContext): Page {
  const { state } = ctx;
  const path = store.configPayload!.path;
  let original: string | null = null;
  let disk = "";
  let problem: string | null = null;
  let disposed = false;

  const load = async () => {
    try {
      const result = await bridge.previewConfig(state.pendingConfigText() === null ? state.configChanges() : []);
      if ("error" in result) throw new Error(result.error);
      original = result.after;
      disk = result.before;
      problem = null;
    } catch (error) {
      problem = errorText(error);
    }
    if (!disposed) ctx.render();
  };

  void load();

  return {
    render() {
      if (original === null) return [pathLine(path), note(problem ?? tr("settings.loading"), problem ? "bad" : "plain")];
      const area = textArea(state.pendingConfigText() ?? original, (value) => state.editConfigText(value === disk ? null : value), { label: "config.toml" });
      area.classList.add("tall");
      const diagnostics = store.configPayload!.diagnostics;
      return [
        pathLine(path),
        diagnostics.length > 0 ? note(tr("settings.couldnt_read_from_the_current_file", { diagnostics: diagnostics.join(" / ") }), "warn") : null,
        note(tr("settings.if_theres_an_unknown_key_or")),
        area,
        h("div", { class: "st-inline" }, openFileButton(path), button(tr("settings.revert_this_file"), () => {
          state.dropConfig();
          void load();
        })),
      ].filter((node) => node !== null);
    },
    refresh() {
      if (state.pendingConfigText() === null) void load();
    },
    dispose() {
      disposed = true;
    },
  };
}
