import type { PluginApi } from "@handler/shared/plugin-api";
import type { PluginView, PluginViewContext } from "./plugin-host.js";
import { openSearch } from "./search.js";
import { el } from "./kit/call.js";

function createBar(ctx: PluginViewContext): PluginView {
  const element = el("div");
  ctx.close();
  return {
    element,
    focus: () => openSearch(),
    dispose: () => element.remove(),
  };
}

export function activate(api: PluginApi): void {
  api.registerView("bar", createBar);
  api.registerAction("open", () => openSearch());
}
