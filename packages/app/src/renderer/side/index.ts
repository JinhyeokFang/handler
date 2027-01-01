import type { PluginApi } from "@handler/shared/plugin-api";
import { ENTRY, sidePaneOf, TAB_ENTRY } from "./follow.js";
import { registerFolder } from "./folder.js";
import { tr } from "@handler/shared/i18n";
import { createSide, openSide, showView, stepFile, stepView } from "./side.js";
import { createSideTab, openSideTab } from "./tab.js";
import { VIEWS } from "./views.js";

export function activate(api: PluginApi): void {
  api.registerView(ENTRY, createSide);
  api.registerView(TAB_ENTRY, createSideTab);
  registerFolder(api);

  api.registerAction("toggle", async (context, host) => {
    if (sidePaneOf(host.snapshot(), context.tab_id)) await host.bridge.request("side.close", { tab_id: context.tab_id });
    else await openSide(host, context.tab_id, {});
  });
  api.registerAction("zoom", async (context, host) => {
    const side = sidePaneOf(host.snapshot(), context.tab_id);
    if (side) await host.bridge.request("pane.zoom", { pane_id: side.pane_id, mode: "toggle" });
    else await openSide(host, context.tab_id, { focus: true });
  });
  api.registerAction("prev", (context, host) => stepFile(context, host, -1));
  api.registerAction("next", (context, host) => stepFile(context, host, 1));
  api.registerAction("next-view", (context, host) => stepView(context, host, 1));
  api.registerAction("previous-view", (context, host) => stepView(context, host, -1));
  for (const { view, label } of VIEWS) {
    if (view === "review") continue;
    api.registerAction(view, (context, host) => showView(context, host, view));
    if (view === "folder") continue;
    api.registerAction(
      `${view}-tab`,
      async (context, host) => {
        if (context.tab_id) await openSideTab(host, context.tab_id, { view });
      },
      { title: tr("side.new_tab_named", { name: label }) },
    );
  }
}
