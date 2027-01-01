import type { Daemon } from "../daemon.js";
import { ApiFailure, leafPaneIds } from "../state.js";
import { launchEnv, optBool, optStr, reqNum, reqStr, requireTab, requireWorkspace } from "./params.js";

export function registerTabMethods(daemon: Daemon): void {
  daemon.registerMethods({
    "tab.list": (params) => {
      const workspaceId = optStr(params, "workspace_id");
      const workspaces = workspaceId !== null ? [requireWorkspace(daemon, workspaceId)] : daemon.state.workspaces;
      return { type: "tab_list", tabs: workspaces.flatMap((w) => w.tabs.map((t) => daemon.tabInfo(t))) };
    },

    "tab.get": (params) => ({ type: "tab_info", tab: daemon.tabInfo(requireTab(daemon, reqStr(params, "tab_id"))) }),

    "tab.create": (params) => {
      const workspaceId = optStr(params, "workspace_id");
      const workspace = workspaceId !== null ? requireWorkspace(daemon, workspaceId) : daemon.state.focusedWorkspace();
      if (!workspace) throw new ApiFailure("workspace_not_found", "no active workspace");
      const env = launchEnv(params);
      const cwd = optStr(params, "cwd") ?? daemon.teamCwd(workspace);
      const focus = optBool(params, "focus");
      const opened = daemon.openPane({ placement: "tab", workspaceId: workspace.id, cwd, focus, env, tabLabel: optStr(params, "label") });
      if (focus) daemon.publish("tab_focused", { tab_id: opened.tab.id, workspace_id: workspace.id });
      return { type: "tab_created", tab: daemon.tabInfo(opened.tab), root_pane: daemon.paneInfo(opened.pane) };
    },

    "tab.focus": (params) => {
      const tab = requireTab(daemon, reqStr(params, "tab_id"));
      daemon.state.focusTab(tab.id);
      daemon.publish("tab_focused", { tab_id: tab.id, workspace_id: tab.workspaceId });
      daemon.scheduleSave();
      return { type: "tab_info", tab: daemon.tabInfo(tab) };
    },

    "tab.rename": (params) => {
      const tab = requireTab(daemon, reqStr(params, "tab_id"));
      const label = reqStr(params, "label");
      daemon.state.renameTab(tab.id, label);
      daemon.scheduleSave();
      daemon.publish("tab_renamed", { tab_id: tab.id, workspace_id: tab.workspaceId, label });
      return { type: "tab_info", tab: daemon.tabInfo(tab) };
    },

    "tab.move": (params) => {
      const tab = requireTab(daemon, reqStr(params, "tab_id"));
      const insertIndex = reqNum(params, "insert_index");
      const workspace = daemon.state.workspace(tab.workspaceId);
      const tabs = workspace.tabs;
      if (insertIndex > tabs.length) throw new ApiFailure("tab_move_failed", `insert_index ${insertIndex} is out of bounds`);
      const from = tabs.indexOf(tab);
      const target = Math.min(from < insertIndex ? Math.max(0, insertIndex - 1) : insertIndex, Math.max(0, tabs.length - 1));
      const list = () => workspace.tabs.map((t) => daemon.tabInfo(t));
      if (from !== target) {
        tabs.splice(from, 1);
        tabs.splice(target, 0, tab);
        daemon.scheduleSave();
        daemon.publish("tab_moved", { tab_id: tab.id, workspace_id: workspace.id, insert_index: insertIndex, tabs: list() });
      }
      return { type: "tab_list", tabs: list() };
    },

    "tab.close": (params) => {
      const tab = requireTab(daemon, reqStr(params, "tab_id"));
      const workspace = daemon.state.workspace(tab.workspaceId);
      const closesWorkspace = workspace.tabs.length <= 1;
      const workspaceInfo = daemon.workspaceInfo(workspace);
      daemon.closedTabs.rememberTab(tab);
      for (const id of leafPaneIds(tab.root)) daemon.killTerminal(id);
      daemon.state.closeTab(tab.id);
      daemon.publish("tab_closed", { tab_id: tab.id, workspace_id: workspace.id });
      if (closesWorkspace) {
        daemon.workspaceMetadata.delete(workspace.id);
        daemon.publish("workspace_closed", { workspace_id: workspace.id, workspace: workspaceInfo });
      }
      daemon.scheduleSave();
      return { type: "ok" };
    },
  });
}
