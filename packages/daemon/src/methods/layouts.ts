import type { LayoutNode } from "@handler/shared";
import type { Daemon, Params } from "../daemon.js";
import { firstLayoutLeaf, parseSplitPath, setRatioClamped, validSplitRatio } from "../layout.js";
import { ApiFailure, leafPaneIds, type PaneState, type TabState } from "../state.js";
import { findPane, findTab, launchEnv, optBool, optStr, reqNum, requireWorkspace } from "./params.js";

const MAX_LAYOUT_PANES = 24;
const MAX_LAYOUT_DEPTH = 16;

type PaneLeaf = Extract<LayoutNode, { type: "pane" }>;

function layoutCommand(pane: PaneLeaf): string[] | null {
  if (pane.command === undefined || pane.command === null) return null;
  if (pane.command.length === 0) throw new ApiFailure("invalid_layout", "pane command must not be empty");
  return pane.command;
}

function validateLayout(root: LayoutNode): void {
  let panes = 0;
  const walk = (node: LayoutNode, depth: number) => {
    if (depth > MAX_LAYOUT_DEPTH) throw new ApiFailure("invalid_layout", `layout depth is ${depth}; maximum is ${MAX_LAYOUT_DEPTH}`);
    if (node.type === "pane") {
      panes += 1;
      if (panes > MAX_LAYOUT_PANES) throw new ApiFailure("invalid_layout", `layout has more than ${MAX_LAYOUT_PANES} panes`);
      layoutCommand(node);
      try {
        launchEnv(node as unknown as Params);
      } catch (err) {
        throw new ApiFailure("invalid_layout", (err as Error).message);
      }
      return;
    }
    if (!Number.isFinite(node.ratio)) throw new ApiFailure("invalid_layout", "split ratio must be finite");
    walk(node.first, depth + 1);
    walk(node.second, depth + 1);
  };
  walk(root, 1);
}

function parseLayoutNode(raw: unknown): LayoutNode {
  if (!raw || typeof raw !== "object") throw new ApiFailure("invalid_request", "invalid request: missing field `root`");
  const node = raw as Record<string, unknown>;
  if (node.type === "split") {
    if (node.direction !== "right" && node.direction !== "down") throw new ApiFailure("invalid_request", "invalid request: unknown variant for `direction`");
    return { type: "split", direction: node.direction, ratio: Number(node.ratio), first: parseLayoutNode(node.first), second: parseLayoutNode(node.second) };
  }
  if (node.type === "pane") return node as PaneLeaf;
  throw new ApiFailure("invalid_request", "invalid request: unknown layout node type");
}

export function registerLayoutMethods(daemon: Daemon): void {
  const describeNode = (node: LayoutNode): LayoutNode => {
    if (node.type === "split") return { type: "split", direction: node.direction, ratio: node.ratio, first: describeNode(node.first), second: describeNode(node.second) };
    const pane = node.pane_id ? daemon.state.panes.get(node.pane_id) : undefined;
    const out: Record<string, unknown> = { type: "pane", pane_id: node.pane_id };
    if (pane?.label) out.label = pane.label;
    if (pane?.cwd) out.cwd = pane.cwd;
    if (pane?.launchArgv) out.command = pane.launchArgv;
    return out as LayoutNode;
  };

  const description = (tab: TabState) => ({
    workspace_id: tab.workspaceId,
    tab_id: tab.id,
    zoomed: tab.zoomed,
    focused_pane_id: tab.focusedPaneId,
    root: describeNode(tab.root),
  });

  const resolveTarget = (params: Params): TabState | null => {
    const tabId = optStr(params, "tab_id");
    const paneId = optStr(params, "pane_id");
    if (tabId !== null && paneId !== null) return null;
    if (tabId !== null) return findTab(daemon, tabId);
    if (paneId !== null) {
      const pane = findPane(daemon, paneId);
      return pane ? daemon.state.tab(pane.tabId) : null;
    }
    const workspace = daemon.state.focusedWorkspace();
    return workspace ? daemon.state.activeTab(workspace) : null;
  };

  const applyLabel = (pane: PaneState, leaf: PaneLeaf) => {
    const label = leaf.label?.trim();
    if (label) pane.label = label;
  };

  daemon.registerMethods({
    "layout.export": (params) => {
      const tab = resolveTarget(params);
      if (!tab) throw new ApiFailure("layout_not_found", "layout target not found");
      return { type: "layout_export", layout: description(tab) };
    },

    "layout.set_split_ratio": (params) => {
      const ratio = reqNum(params, "ratio");
      if (!Number.isFinite(ratio)) throw new ApiFailure("invalid_ratio", "ratio must be finite");
      const path = parseSplitPath(params.path);
      if (path === null) throw new ApiFailure("invalid_request", "invalid request: missing field `path`");
      const tab = resolveTarget(params);
      if (!tab) throw new ApiFailure("layout_not_found", "layout target not found");
      const next = setRatioClamped(tab.root, path, ratio);
      if (!next) throw new ApiFailure("split_not_found", "split path not found");
      tab.root = next;
      daemon.scheduleSave();
      daemon.layoutChanged(tab);
      return { type: "layout_split_ratio_set", layout: description(tab) };
    },

    "layout.apply": (params) => {
      const tabRaw = optStr(params, "tab_id");
      const workspaceRaw = optStr(params, "workspace_id");
      const replace = tabRaw !== null ? findTab(daemon, tabRaw) : null;
      if (tabRaw !== null && !replace) throw new ApiFailure("tab_not_found", `tab ${tabRaw} not found`);
      if (replace && workspaceRaw !== null) throw new ApiFailure("invalid_target", "use either tab_id or workspace_id, not both");
      const workspace = replace
        ? daemon.state.workspace(replace.workspaceId)
        : workspaceRaw !== null
          ? requireWorkspace(daemon, workspaceRaw)
          : daemon.state.focusedWorkspace();
      if (!workspace) throw new ApiFailure("workspace_not_found", "no active workspace");
      const root = parseLayoutNode(params.root);
      validateLayout(root);
      const tabLabel = optStr(params, "tab_label") ?? replace?.customName ?? null;
      const replaceWasActive = !!replace && daemon.state.focusedWorkspaceId === workspace.id && workspace.activeTabId === replace.id;
      const rootLeaf = firstLayoutLeaf(root);
      const firstCwd = rootLeaf.cwd ?? daemon.newTerminalCwd((replace ? daemon.paneCwd(replace.focusedPaneId) : null) ?? daemon.paneCwd(daemon.focusedPaneIn(workspace)));
      const sizes = daemon.layoutSizes(root);
      const opened = daemon.openPane({
        size: sizes.get(rootLeaf),
        placement: "tab",
        workspaceId: workspace.id,
        focus: false,
        cwd: firstCwd,
        env: launchEnv(rootLeaf as unknown as Params),
        argv: layoutCommand(rootLeaf),
        tabLabel,
      });
      applyLabel(opened.pane, rootLeaf);
      const build = (paneId: string, node: LayoutNode) => {
        if (node.type === "pane") {
          applyLabel(daemon.state.pane(paneId), node);
          return;
        }
        const leaf = firstLayoutLeaf(node.second);
        const created = daemon.openPane({
          size: sizes.get(leaf),
          placement: "split",
          targetPaneId: paneId,
          direction: node.direction,
          ratio: validSplitRatio(node.ratio),
          focus: false,
          cwd: leaf.cwd ?? daemon.paneCwd(paneId) ?? firstCwd,
          env: launchEnv(leaf as unknown as Params),
          argv: layoutCommand(leaf),
        });
        applyLabel(created.pane, leaf);
        build(paneId, node.first);
        build(created.pane.id, node.second);
      };
      build(opened.pane.id, root);
      if (replace) {
        for (const id of leafPaneIds(replace.root)) daemon.killTerminal(id);
        daemon.state.closeTab(replace.id);
        daemon.publish("tab_closed", { tab_id: replace.id, workspace_id: workspace.id });
      }
      if (optBool(params, "focus") || replaceWasActive) daemon.state.focusTab(opened.tab.id);
      daemon.scheduleSave();
      daemon.layoutChanged(opened.tab);
      return { type: "layout_apply", layout: description(opened.tab) };
    },
  });
}
