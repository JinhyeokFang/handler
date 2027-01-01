import { homedir } from "node:os";
import { tr } from "@handler/shared/i18n";
import type { Daemon, Params } from "../daemon.js";
import { ApiFailure, SIDE_ENTRYPOINT_ID, SIDE_PLUGIN_ID, SIDE_VIEW_ENTRYPOINT_ID, isDirectory, leafPaneIds, sideConsoleKey, type PaneState, type TabState } from "../state.js";
import { optBool, optEnum, optStr, reqStr, requirePane, requireTab } from "./params.js";

const SIDE_VIEWS = ["files", "folder", "changes", "console", "tasks", "review"] as const;
const SIDE_DOCUMENT = "document";
const PLUGIN_VIEW = /^[A-Za-z0-9._:-]{1,120}\/[A-Za-z0-9_-]{1,64}$/;

function targetTab(daemon: Daemon, params: Params): TabState {
  const tabId = optStr(params, "tab_id");
  if (tabId !== null) return requireTab(daemon, tabId);
  const paneId = optStr(params, "pane_id");
  if (paneId !== null) return daemon.state.tab(requirePane(daemon, paneId).tabId);
  return daemon.state.activeTab(daemon.requireFocusedWorkspace());
}

function viewParam(params: Params, now: string): string {
  const view = optStr(params, "view");
  if (view !== null && PLUGIN_VIEW.test(view)) return view;
  return optEnum(params, "view", SIDE_VIEWS, now as (typeof SIDE_VIEWS)[number]);
}

function sideResult(daemon: Daemon, tab: TabState) {
  const pane = daemon.state.sidePane(tab);
  return { type: "side", tab_id: tab.id, pane_id: pane?.id ?? null, ...daemon.sideInfo(tab) };
}

function sideChanged(daemon: Daemon, tab: TabState): void {
  const pane = daemon.state.sidePane(tab);
  if (pane) daemon.publish("pane_updated", { pane: daemon.paneInfo(pane) });
  daemon.scheduleSave();
}

function setReview(pane: PaneState, review: unknown): void {
  if (!pane.plugin) return;
  const params = { ...((pane.plugin.params ?? {}) as Record<string, unknown>) };
  if (review && typeof review === "object") params.review = { opened_at: Date.now(), ...review };
  else delete params.review;
  pane.plugin = { ...pane.plugin, params };
}

function openSide(daemon: Daemon, tab: TabState): PaneState {
  const found = daemon.state.sidePane(tab);
  if (found) return found;
  const cwd = daemon.paneCwd(tab.focusedPaneId) ?? daemon.state.workspace(tab.workspaceId).identityCwd;
  const pane = daemon.state.addSidePane(tab.id, {
    cwd,
    kind: "plugin",
    label: tr("side.side_panel"),
    plugin: { plugin_id: SIDE_PLUGIN_ID, entrypoint_id: SIDE_ENTRYPOINT_ID, placement: "split", params: {} },
  });
  daemon.publish("pane_created", { pane: daemon.paneInfo(pane) });
  return pane;
}

function consoleTab(daemon: Daemon, from: TabState, cwd: string, focus: boolean, move: boolean): { tab: TabState; pane: PaneState } {
  const side = daemon.state.side(from);
  const shell = move && side.consolePaneId ? daemon.state.panes.get(side.consolePaneId) : undefined;
  if (!shell) {
    const opened = daemon.openPane({ placement: "tab", workspaceId: from.workspaceId, cwd, focus });
    opened.pane.sideOf = from.id;
    return opened;
  }
  side.consolePaneId = null;
  const tab = daemon.state.tabForPane(shell);
  shell.sideOf = from.id;
  daemon.publish("tab_created", { tab: daemon.tabInfo(tab) });
  daemon.publish("pane_updated", { pane: daemon.paneInfo(shell) });
  return { tab, pane: shell };
}

function takeConsole(daemon: Daemon, pane: PaneState, tab: TabState): void {
  const side = daemon.state.side(tab);
  const old = side.consolePaneId ? daemon.state.panes.get(side.consolePaneId) : undefined;
  const from = daemon.state.tab(pane.tabId);
  if (old) {
    const kept = daemon.state.tabForPane(old);
    old.sideOf = tab.id;
    daemon.state.placeTabAfter(kept, from);
    daemon.publish("tab_created", { tab: daemon.tabInfo(kept) });
  }
  daemon.state.detachPane(pane.id);
  pane.tabId = tab.id;
  pane.popupId = sideConsoleKey(tab.id);
  delete pane.sideOf;
  side.consolePaneId = pane.id;
  if (daemon.state.workspace(tab.workspaceId).tabs.includes(from)) daemon.layoutChanged(from);
  else daemon.publish("tab_closed", { tab_id: from.id, workspace_id: from.workspaceId });
}

function closeLostConsoles(daemon: Daemon): void {
  const tabs = new Set(daemon.state.workspaces.flatMap((workspace) => workspace.tabs.map((tab) => sideConsoleKey(tab.id))));
  for (const pane of [...daemon.state.panes.values()]) {
    if (!pane.popupId?.startsWith(sideConsoleKey("")) || tabs.has(pane.popupId)) continue;
    daemon.state.panes.delete(pane.id);
    daemon.killTerminal(pane.id);
  }
}

export function registerSideMethods(daemon: Daemon): void {
  daemon.on("event", ({ event }) => {
    if (event === "tab_closed" || event === "workspace_closed") closeLostConsoles(daemon);
  });

  daemon.registerMethods({
    "side.get": (params) => sideResult(daemon, targetTab(daemon, params)),

    "side.open": (params) => {
      const tab = targetTab(daemon, params);
      const side = daemon.state.side(tab);
      const view = viewParam(params, side.view);
      if (view === "review" && !params.review && side.view !== "review") throw new ApiFailure("invalid_request", "invalid request: missing field `review`");
      const pane = openSide(daemon, tab);
      if (params.review) setReview(pane, params.review);
      side.view = view;
      if (tab.zoomed && tab.focusedPaneId !== pane.id) tab.zoomed = false;
      if (optBool(params, "focus")) {
        daemon.state.focusPane(pane.id);
        daemon.publish("pane_focused", { pane_id: pane.id, workspace_id: pane.workspaceId });
      }
      daemon.layoutChanged(tab);
      sideChanged(daemon, tab);
      return sideResult(daemon, tab);
    },

    "side.tab": (params) => {
      const from = targetTab(daemon, params);
      const view = params.view === SIDE_DOCUMENT ? SIDE_DOCUMENT : viewParam(params, daemon.state.side(from).view);
      const focus = optBool(params, "focus");
      const move = optBool(params, "move");
      const given = optStr(params, "folder");
      if (given !== null && !isDirectory(given)) throw new ApiFailure("directory_not_found", tr("side.couldnt_find_the_folder"));
      if (view === "review" && !params.review) throw new ApiFailure("invalid_request", "invalid request: missing field `review`");
      const cwd = given ?? daemon.sideInfo(from).folder ?? daemon.paneCwd(from.focusedPaneId) ?? homedir();
      const sidePane = move ? daemon.state.sidePane(from) : null;
      const extra = params.params && typeof params.params === "object" ? (params.params as Record<string, unknown>) : {};
      const opened =
        view === "console"
          ? consoleTab(daemon, from, cwd, focus, move)
          : daemon.openPane({
              placement: "tab",
              workspaceId: from.workspaceId,
              cwd,
              focus,
              kind: "plugin",
              plugin: {
                plugin_id: SIDE_PLUGIN_ID,
                entrypoint_id: SIDE_VIEW_ENTRYPOINT_ID,
                placement: "tab",
                params: { ...extra, view, of_tab_id: from.id, folder: cwd, ...(params.review ? { review: { opened_at: Date.now(), ...(params.review as object) } } : {}) },
                ...(optStr(params, "title") ? { title: optStr(params, "title")! } : {}),
                ...("kept" in params ? { kept: params.kept } : {}),
              },
            });
      if (optBool(params, "beside")) daemon.state.placeTabAfter(opened.tab, from);
      if (sidePane) {
        if (view === "review") setReview(sidePane, null);
        daemon.state.side(from).view = SIDE_VIEWS[0];
        if (from.focusedPaneId === sidePane.id) from.focusedPaneId = leafPaneIds(from.root).find((id) => id !== sidePane.id) ?? sidePane.id;
        if (leafPaneIds(from.root).length > 1) daemon.closePane(sidePane.id);
      }
      if (focus) {
        daemon.state.focusTab(opened.tab.id);
        daemon.publish("tab_focused", { tab_id: opened.tab.id, workspace_id: from.workspaceId });
      }
      daemon.layoutChanged(opened.tab);
      daemon.scheduleSave();
      return { type: "side_tab", tab: daemon.tabInfo(opened.tab), pane: daemon.paneInfo(opened.pane) };
    },

    "side.back": (params) => {
      const pane = requirePane(daemon, reqStr(params, "pane_id"));
      const tab = requireTab(daemon, reqStr(params, "tab_id"));
      const isView = pane.plugin?.plugin_id === SIDE_PLUGIN_ID && pane.plugin.entrypoint_id === SIDE_VIEW_ENTRYPOINT_ID && (pane.plugin.params as { view?: string }).view !== SIDE_DOCUMENT;
      if ((!isView && !pane.sideOf) || tab.id === pane.tabId || tab.workspaceId !== pane.workspaceId) throw new ApiFailure("side_back_failed", tr("side.cant_move_to_the_side_panel"));
      const given = (pane.plugin?.params ?? {}) as { view?: string; review?: unknown };
      const side = daemon.state.side(tab);
      const panel = openSide(daemon, tab);
      side.view = isView ? viewParam(params, given.view ?? side.view) : "console";
      if ("folder" in params) side.folder = optStr(params, "folder");
      if (side.view === "review") setReview(panel, params.review ?? given.review);
      if (isView) daemon.closePane(pane.id);
      else takeConsole(daemon, pane, tab);
      tab.zoomed = false;
      daemon.state.focusPane(panel.id);
      daemon.publish("tab_focused", { tab_id: tab.id, workspace_id: tab.workspaceId });
      daemon.publish("pane_focused", { pane_id: panel.id, workspace_id: panel.workspaceId });
      daemon.layoutChanged(tab);
      sideChanged(daemon, tab);
      return sideResult(daemon, tab);
    },

    "side.close": (params) => {
      const tab = targetTab(daemon, params);
      const pane = daemon.state.sidePane(tab);
      if (!pane) return sideResult(daemon, tab);
      const others = leafPaneIds(tab.root).filter((id) => id !== pane.id);
      if (others.length === 0) throw new ApiFailure("side_close_failed", tr("side.only_the_side_panel_is_left"));
      if (tab.focusedPaneId === pane.id) {
        const agent = others.find((id) => daemon.state.panes.get(id)?.kind === "agent");
        tab.focusedPaneId = agent ?? others[0]!;
        tab.zoomed = false;
      }
      daemon.closePane(pane.id);
      return sideResult(daemon, tab);
    },

    "side.set": (params) => {
      const tab = targetTab(daemon, params);
      const side = daemon.state.side(tab);
      const pane = daemon.state.sidePane(tab);
      if ("review" in params && pane) setReview(pane, params.review);
      side.view = viewParam(params, side.view);
      if ("folder" in params) {
        const folder = optStr(params, "folder");
        if (folder !== null && !isDirectory(folder)) throw new ApiFailure("directory_not_found", tr("side.couldnt_find_the_folder"));
        side.folder = folder;
      }
      sideChanged(daemon, tab);
      return sideResult(daemon, tab);
    },

    "side.console": (params) => {
      const tab = targetTab(daemon, params);
      const side = daemon.state.side(tab);
      if (!side.consolePaneId || !daemon.state.panes.has(side.consolePaneId)) {
        const cwd = reqStr(params, "cwd");
        if (!isDirectory(cwd)) throw new ApiFailure("directory_not_found", tr("side.couldnt_find_the_folder"));
        const pane = daemon.state.createDetachedPane(tab.id, { cwd, popupId: sideConsoleKey(tab.id) });
        side.consolePaneId = pane.id;
        daemon.spawnTerminal(pane);
        if (!daemon.terminals.has(pane.id)) {
          const reason = pane.restoreError ?? tr("side.couldnt_open_a_terminal");
          side.consolePaneId = null;
          daemon.state.panes.delete(pane.id);
          throw new ApiFailure("side_console_failed", reason);
        }
        daemon.publish("pane_created", { pane: daemon.paneInfo(pane) });
        sideChanged(daemon, tab);
      }
      return sideResult(daemon, tab);
    },
  });
}
