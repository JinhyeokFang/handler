import { h } from "../layers.js";
import { host } from "../plugin-host.js";
import { createUsage } from "../usage-details.js";
import type { Page, PageContext } from "./page.js";

export function usagePage(ctx: PageContext): Page {
  const view = createUsage(host(), ctx.close);
  const frame = h("div", { class: "st-usage" }, view.element);
  return {
    render: () => [frame],
    handleKey: (event) => event.key === "r" && !event.metaKey && !event.ctrlKey && (view.handleKey?.(event) ?? false),
    dispose: () => view.dispose(),
  };
}
