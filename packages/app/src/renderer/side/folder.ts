import { tr } from "@handler/shared/i18n";
import type { PaneInfo } from "@handler/shared";
import type { HostApi, InvocationContext, PluginApi, PluginView, PluginViewContext } from "@handler/shared/plugin-api";
import { el, errorText, ext, freshCwd, keyName, openPane, openPopup, shortenHome } from "../kit/call.js";
import "../kit/ext.css";
import { PLUGIN_ID, TAB_ENTRY } from "./follow.js";
import { toggleView } from "./side.js";
import { openSideTab, type SideTabParams } from "./tab.js";
import { createViewer } from "./viewer.js";

function viewers(host: HostApi): PaneInfo[] {
  return host.snapshot()?.panes.filter((pane) => pane.plugin?.plugin_id === PLUGIN_ID && (pane.plugin.entrypoint_id === "file-viewer" || (pane.plugin.entrypoint_id === TAB_ENTRY && (pane.plugin.params as SideTabParams).view === "folder"))) ?? [];
}

function rootOf(pane: PaneInfo): string | null {
  const params = pane.plugin?.params as { root?: string; folder?: string } | null | undefined;
  return params?.root ?? (pane.plugin?.kept as { folder?: string } | undefined)?.folder ?? params?.folder ?? null;
}

async function folder(context: InvocationContext, host: HostApi): Promise<string> {
  return (await freshCwd(host, context)) ?? "/";
}

async function openTab(context: InvocationContext, host: HostApi, root: string): Promise<void> {
  const inWorkspace = viewers(host).filter((pane) => pane.workspace_id === context.workspace_id);
  const here = inWorkspace.find((pane) => pane.tab_id === context.tab_id);
  if (here) {
    if (here.pane_id === context.focused_pane_id) await host.bridge.request("pane.close", { pane_id: here.pane_id });
    else await host.focusPane(here.pane_id);
    return;
  }
  const same = inWorkspace.find((pane) => rootOf(pane) === root);
  if (same) {
    await host.focusPane(same.pane_id);
    return;
  }
  if (context.tab_id) await openSideTab(host, context.tab_id, { view: "folder", folder: root });
}

function createRootPicker(ctx: PluginViewContext): PluginView {
  const params = ctx.params as { cwd: string; placement: "split" | "tab"; context: InvocationContext };
  const root = el("div", "hx-root");
  const header = el("div", "hx-header");
  header.appendChild(el("span", "hx-title", tr("side.folder_to_open_in_the_file")));
  const row = el("div", "hx-header");
  const input = el("input", "hx-input");
  input.value = `${shortenHome(params.cwd)}/`;
  row.appendChild(input);
  const list = el("div", "hx-list");
  const footer = el("div", "hx-footer");
  const status = el("span", "hx-status");
  footer.append(el("span", undefined, tr("side.tab_to_complete_enter_to_open")), el("span", "hx-grow"), status);
  root.append(header, row, list, footer);
  let matches: string[] = [];

  const refresh = async () => {
    try {
      const result = await ext<{ matches: string[] }>(ctx.host, "ext.fs.complete", { prefix: input.value, cwd: params.cwd });
      matches = result.matches;
      list.replaceChildren(...matches.slice(0, 50).map((match) => el("div", "hx-row", shortenHome(match))));
    } catch (error) {
      status.textContent = errorText(error);
    }
  };

  const complete = async () => {
    await refresh();
    if (matches.length === 0) return;
    let common = matches[0]!;
    for (const match of matches) while (!match.startsWith(common)) common = common.slice(0, -1);
    input.value = `${shortenHome(matches.length === 1 ? matches[0]! : common)}${matches.length === 1 ? "/" : ""}`;
    void refresh();
  };

  const submit = async () => {
    const result = await ext<{ path: string; exists: boolean }>(ctx.host, "ext.fs.complete", { prefix: input.value, cwd: params.cwd });
    if (!result.exists) {
      status.textContent = tr("side.this_isnt_a_folder");
      return;
    }
    const target = result.path.replace(/\/+$/, "") || "/";
    ctx.close();
    if (params.placement === "tab") await openTab(params.context, ctx.host, target);
    else await openPane(ctx.host, PLUGIN_ID, "file-viewer", "split", params.context, { root: target }, { direction: "right" });
  };

  input.addEventListener("keydown", (event) => {
    const name = keyName(event);
    if (name === "tab") void complete();
    else if (name === "enter") void submit();
    else if (name === "esc") ctx.close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  input.addEventListener("input", () => void refresh());
  void refresh();

  return {
    element: root,
    focus() {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    },
    dispose() {
      root.remove();
    },
  };
}

export function registerFolder(api: PluginApi): void {
  api.registerView("file-viewer", createViewer);
  api.registerView("root-picker", createRootPicker);

  api.registerAction("toggle-folder", (context, host) => toggleView(context, host, "folder"));
  api.registerAction("folder-tab", async (context, host) => openTab(context, host, await folder(context, host)));
  api.registerAction("folder-at", async (context, host) => openPopup(host, PLUGIN_ID, "root-picker", "60%", 16, { cwd: await folder(context, host), placement: "split", context }));
  api.registerAction("folder-at-tab", async (context, host) => openPopup(host, PLUGIN_ID, "root-picker", "60%", 16, { cwd: await folder(context, host), placement: "tab", context }));
}
