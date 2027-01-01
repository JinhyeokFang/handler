import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HERDR_RIGHT_CLICK, os, paneId as makePaneId, tabId as makeTabId, type PaneDirection, type ReadFormat, type ReadSource, type SplitDirection } from "@handler/shared";
import type { Daemon } from "../daemon.js";
import { keysToText } from "../keys.js";
import { findInDirection, insertPaneNear, paneRects, resizePane, swapPaneIds, validSplitRatio } from "../layout.js";
import { foregroundJob, processTree, programNames } from "../process.js";
import { ApiFailure, leafPaneIds, type PaneState, type TabState } from "../state.js";
import {
  findPane,
  findTab,
  findWorkspace,
  launchEnv,
  optBool,
  optEnum,
  optNum,
  optStr,
  optionalPane,
  paneNotFound,
  reqEnum,
  reqNum,
  reqStr,
  requirePane,
  strArray,
} from "./params.js";

const DIRECTIONS = ["left", "right", "up", "down"] as const;
const SPLITS = ["right", "down"] as const;
const SOURCES = ["visible", "recent", "recent_unwrapped", "detection"] as const;
const FORMATS = ["text", "ansi"] as const;

export function endedText(source: ReadSource, text: string): string {
  return source === "recent_unwrapped" || text.length === 0 || text.endsWith("\n") ? text : `${text}\n`;
}

export function registerPaneMethods(daemon: Daemon): void {
  const tabOf = (pane: PaneState): TabState => daemon.state.tab(pane.tabId);

  const liveTerminal = (pane: PaneState, requested: string) => {
    const terminal = daemon.terminals.get(pane.id);
    if (!terminal) throw paneNotFound(requested);
    return terminal;
  };

  const directionalTarget = (pane: PaneState, direction: PaneDirection): string | null =>
    findInDirection(pane.id, direction, paneRects(tabOf(pane).root, daemon.terminalArea));

  const focusPane = (pane: PaneState) => {
    daemon.state.focusPane(pane.id);
    daemon.publish("pane_focused", { pane_id: pane.id, workspace_id: pane.workspaceId });
    daemon.scheduleSave();
  };

  daemon.registerMethods({
    "pane.split": (params) => {
      const targetId = optStr(params, "target_pane_id");
      const workspaceId = optStr(params, "workspace_id");
      let target: PaneState | null = null;
      if (targetId !== null) target = findPane(daemon, targetId);
      else if (workspaceId !== null) {
        const workspace = findWorkspace(daemon, workspaceId);
        target = workspace ? (daemon.state.panes.get(daemon.focusedPaneIn(workspace)) ?? null) : null;
      } else {
        const workspace = daemon.state.focusedWorkspace();
        target = workspace ? (daemon.state.panes.get(daemon.focusedPaneIn(workspace)) ?? null) : null;
      }
      if (!target) throw new ApiFailure("pane_not_found", "pane not found");
      const env = launchEnv(params);
      const direction = reqEnum(params, "direction", SPLITS);
      const ratio = optNum(params, "ratio");
      const command = optStr(params, "command");
      const overlay = optBool(params, "overlay");
      const focus = optBool(params, "focus") || overlay;
      const cwd = optStr(params, "cwd") ?? daemon.newTerminalCwd(target.cwd);
      const tab = tabOf(target);
      const previousFocus = tab.focusedPaneId;
      const previousZoomed = tab.zoomed;
      const opened = daemon.openPane({
        placement: "split",
        targetPaneId: target.id,
        direction,
        ratio: ratio ?? 0.5,
        focus,
        cwd,
        env,
        argv: command !== null ? os.commandArgv(command, { login: true }) : null,
      });
      if (optEnum(params, "right_click", ["handler", "pane", HERDR_RIGHT_CLICK] as const, "handler") === "pane") daemon.rightClickPassthrough.add(opened.pane.id);
      if (overlay) {
        daemon.overlayRestore.set(opened.pane.id, { tabId: tab.id, focusedPaneId: previousFocus, zoomed: previousZoomed });
        tab.zoomed = true;
        daemon.layoutChanged(tab);
      }
      return { type: "pane_info", pane: daemon.paneInfo(opened.pane) };
    },

    "pane.restart": (params) => {
      const pane = requirePane(daemon, reqStr(params, "pane_id"));
      if (!pane.restoreError) throw new ApiFailure("invalid_request", "the pane is already running");
      daemon.restartPane(pane);
      return { type: "pane_info", pane: daemon.paneInfo(pane) };
    },

    "pane.list": (params) => {
      const workspaceId = optStr(params, "workspace_id");
      let panes = [...daemon.state.panes.values()];
      if (workspaceId !== null) {
        const workspace = findWorkspace(daemon, workspaceId);
        if (!workspace) throw new ApiFailure("workspace_not_found", `workspace ${workspaceId} not found`);
        panes = daemon.workspacePanes(workspace);
      }
      return { type: "pane_list", panes: daemon.orderedPanes(panes).map((p) => daemon.paneInfo(p)) };
    },

    "pane.current": (params) => {
      const caller = optStr(params, "caller_pane_id");
      return { type: "pane_current", pane: daemon.paneInfo(optionalPane(daemon, caller)) };
    },

    "pane.get": (params) => ({ type: "pane_info", pane: daemon.paneInfo(requirePane(daemon, reqStr(params, "pane_id"))) }),

    "pane.focus": (params) => {
      const pane = requirePane(daemon, reqStr(params, "pane_id"));
      focusPane(pane);
      daemon.layoutChanged(tabOf(pane));
      return { type: "pane_info", pane: daemon.paneInfo(pane) };
    },

    "pane.close": (params) => {
      const pane = requirePane(daemon, reqStr(params, "pane_id"));
      daemon.closedTabs.rememberTab(daemon.state.tab(pane.tabId), pane.id);
      daemon.closePane(pane.id);
      return { type: "ok" };
    },

    "pane.rename": (params) => {
      const pane = requirePane(daemon, reqStr(params, "pane_id"));
      const label = optStr(params, "label")?.trim() ?? "";
      pane.label = label.length > 0 ? label : null;
      daemon.scheduleSave();
      const info = daemon.paneInfo(pane);
      daemon.publish("pane_updated", { pane: info });
      return { type: "pane_info", pane: info };
    },

    "pane.input.set": (params) => {
      const pane = requirePane(daemon, reqStr(params, "pane_id"));
      const target = reqEnum(params, "right_click", ["handler", "pane", HERDR_RIGHT_CLICK] as const);
      if (target === "pane") daemon.rightClickPassthrough.add(pane.id);
      else daemon.rightClickPassthrough.delete(pane.id);
      return { type: "ok" };
    },

    "pane.send_text": (params) => {
      const requested = reqStr(params, "pane_id");
      const pane = requirePane(daemon, requested);
      const text = reqStr(params, "text");
      const agentPane = daemon.agentPanes?.chat(pane.id);
      if (agentPane) {
        agentPane.typeText(text);
        return { type: "ok" };
      }
      liveTerminal(pane, requested).write(text);
      return { type: "ok" };
    },

    "pane.send_keys": (params) => {
      const requested = reqStr(params, "pane_id");
      const pane = requirePane(daemon, requested);
      const agentPane = daemon.agentPanes?.chat(pane.id);
      if (agentPane) {
        agentPane.pressKeys(strArray(params, "keys", true));
        return { type: "ok" };
      }
      const terminal = liveTerminal(pane, requested);
      const encoded = strArray(params, "keys", true).map((key) => keysToText([key]));
      for (const bytes of encoded) if (bytes.length > 0) terminal.write(bytes);
      return { type: "ok" };
    },

    "pane.send_input": async (params) => {
      const requested = reqStr(params, "pane_id");
      const pane = requirePane(daemon, requested);
      const text = optStr(params, "text") ?? "";
      const keys = strArray(params, "keys");
      const agentPane = daemon.agentPanes?.chat(pane.id);
      if (agentPane) {
        if (text.length > 0) agentPane.setDraft(text, "append");
        agentPane.pressKeys(keys);
        return { type: "ok" };
      }
      if (daemon.claudeCommandHandler && isClaudeCommand(text) && keys.some((key) => key.toLowerCase() === "enter")) {
        if (await daemon.claudeCommandHandler(pane, text)) return { type: "ok" };
      }
      const terminal = liveTerminal(pane, requested);
      const bytes = (text.length > 0 ? terminal.pasteText(text) : "") + keys.map((key) => keysToText([key])).join("");
      terminal.write(bytes);
      return { type: "ok" };
    },

    "pane.write": (params) => {
      const pane = requirePane(daemon, reqStr(params, "pane_id"));
      const agentPane = daemon.agentPanes?.chat(pane.id);
      if (agentPane) {
        agentPane.typeText(String(params.data ?? ""));
        return { type: "ok" };
      }
      const data = String(params.data ?? "");
      daemon.terminals.get(pane.id)?.write(params.encoding === "binary" ? Buffer.from(data, "latin1") : data);
      return { type: "ok" };
    },

    "pane.set_size": (params) => {
      const pane = requirePane(daemon, reqStr(params, "pane_id"));
      daemon.terminals.get(pane.id)?.resize(Number(params.cols), Number(params.rows));
      return { type: "ok" };
    },

    "pane.read": async (params) => {
      const requested = reqStr(params, "pane_id");
      const pane = requirePane(daemon, requested);
      const source = reqEnum(params, "source", SOURCES) as ReadSource;
      const format = optEnum(params, "format", FORMATS, "text") as ReadFormat;
      const lines = optNum(params, "lines");
      const agentPane = daemon.agentPanes?.chat(pane.id);
      if (agentPane) {
        const read = agentPane.read(source, lines, format);
        return {
          type: "pane_read",
          read: { pane_id: pane.id, workspace_id: pane.workspaceId, tab_id: pane.tabId, source, format, text: endedText(source, read.text), revision: 0, truncated: read.truncated },
        };
      }
      const terminal = liveTerminal(pane, requested);
      await terminal.flush();
      const read = terminal.read(source, format, lines);
      return {
        type: "pane_read",
        read: { pane_id: pane.id, workspace_id: pane.workspaceId, tab_id: pane.tabId, source, format, text: endedText(source, read.text), revision: 0, truncated: read.truncated },
      };
    },

    "pane.clear": (params) => {
      const requested = reqStr(params, "pane_id");
      const pane = requirePane(daemon, requested);
      if (liveTerminal(pane, requested).clearScreen()) daemon.publish("pane_cleared", { pane_id: pane.id, workspace_id: pane.workspaceId });
      return { type: "ok" };
    },

    "pane.scroll": (params) => {
      const requested = reqStr(params, "pane_id");
      const pane = requirePane(daemon, requested);
      liveTerminal(pane, requested).setScrollOffset(reqNum(params, "offset_from_bottom"));
      return { type: "pane_info", pane: daemon.paneInfo(pane) };
    },

    "pane.edit_scrollback": async (params) => {
      const requested = reqStr(params, "pane_id");
      const pane = requirePane(daemon, requested);
      if (daemon.state.focusedPaneId() !== pane.id) throw new ApiFailure("stale_pane_target", "pane is no longer focused");
      const terminal = daemon.terminals.get(pane.id);
      if (!terminal) throw new ApiFailure("scrollback_editor_failed", "focused pane has no scrollback runtime");
      await terminal.flush();
      const text = terminal.read("recent_unwrapped", "text", 0x7fffffff).text;
      let path = "";
      for (let attempt = 0; attempt < 16 && path === ""; attempt++) {
        const candidate = join(tmpdir(), `handler-scrollback-${process.pid}-${Date.now()}-${attempt}.txt`);
        try {
          writeFileSync(candidate, text, { flag: "wx", mode: 0o600 });
          path = candidate;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw new ApiFailure("scrollback_editor_failed", (err as Error).message);
        }
      }
      if (path === "") throw new ApiFailure("scrollback_editor_failed", "could not create a unique scrollback file");
      const quoted = os.name === "windows" ? `"${path}"` : `'${path.replace(/'/g, "'\\''")}'`;
      const command = os.name === "windows" ? `(if defined EDITOR (%EDITOR% ${quoted}) else (start /wait notepad ${quoted})) & del ${quoted}` : `scrollback_file=${quoted}; eval "\${EDITOR:-vi} \"\\$scrollback_file\""; status=$?; rm -f "$scrollback_file"; exit $status`;
      const tab = tabOf(pane);
      const previousFocus = tab.focusedPaneId;
      const previousZoomed = tab.zoomed;
      const opened = daemon.openPane({ placement: "split", targetPaneId: pane.id, direction: "right", ratio: 0.5, focus: true, cwd: pane.cwd, argv: os.commandArgv(command) });
      daemon.overlayRestore.set(opened.pane.id, { tabId: tab.id, focusedPaneId: previousFocus, zoomed: previousZoomed });
      tab.zoomed = true;
      daemon.layoutChanged(tab);
      return { type: "ok" };
    },

    "pane.layout": (params) => {
      const pane = optionalPane(daemon, optStr(params, "pane_id"));
      return { type: "pane_layout", layout: daemon.layoutSnapshot(tabOf(pane)) };
    },

    "pane.process_info": async (params) => {
      const pane = optionalPane(daemon, optStr(params, "pane_id"));
      const terminal = daemon.terminals.get(pane.id);
      const agentPid = terminal ? null : (daemon.agentPanes?.processId(pane.id) ?? null);
      if (!terminal && pane.kind !== "agent") throw new ApiFailure("pane_not_found", "pane not found");
      const job = terminal ? (terminal.exited ? null : await foregroundJob(terminal.pid)) : agentPid !== null ? await processTree(agentPid) : null;
      const processInfo: Record<string, unknown> = { pane_id: pane.id, shell_pid: terminal && !terminal.exited ? terminal.pid : undefined };
      if (job) {
        if (terminal || job.processGroupId === agentPid) processInfo.foreground_process_group_id = job.processGroupId;
        if (job.processes.length > 0) {
          const names = await programNames(job.processes.map((p) => p.pid));
          processInfo.foreground_processes = job.processes.map((p) => {
            const out: Record<string, unknown> = { pid: p.pid, name: names.get(p.pid) ?? p.name };
            if (p.argv0 !== null) out.argv0 = p.argv0;
            if (p.argv !== null) out.argv = p.argv;
            if (p.cmdline !== null) out.cmdline = p.cmdline;
            if (p.cwd !== null) out.cwd = p.cwd;
            return out;
          });
        }
      }
      if (processInfo.shell_pid === undefined) delete processInfo.shell_pid;
      return { type: "pane_process_info", process_info: processInfo };
    },

    "pane.neighbor": (params) => {
      const pane = optionalPane(daemon, optStr(params, "pane_id"));
      const direction = reqEnum(params, "direction", DIRECTIONS);
      const neighbor = directionalTarget(pane, direction);
      const result: Record<string, unknown> = { pane_id: pane.id, direction };
      if (neighbor !== null) result.neighbor_pane_id = neighbor;
      result.layout = daemon.layoutSnapshot(tabOf(pane));
      return { type: "pane_neighbor", neighbor: result };
    },

    "pane.edges": (params) => {
      const pane = optionalPane(daemon, optStr(params, "pane_id"));
      const area = daemon.terminalArea;
      const rect = paneRects(tabOf(pane).root, area).find((p) => p.paneId === pane.id)?.rect;
      if (!rect) throw paneNotFound(pane.id);
      return {
        type: "pane_edges",
        edges: {
          pane_id: pane.id,
          left: rect.x <= area.x,
          right: rect.x + rect.width >= area.x + area.width,
          up: rect.y <= area.y,
          down: rect.y + rect.height >= area.y + area.height,
          layout: daemon.layoutSnapshot(tabOf(pane)),
        },
      };
    },

    "pane.focus_direction": (params) => {
      const pane = optionalPane(daemon, optStr(params, "pane_id"));
      const direction = reqEnum(params, "direction", DIRECTIONS);
      const target = directionalTarget(pane, direction);
      const tab = tabOf(pane);
      if (target !== null) {
        focusPane(daemon.state.pane(target));
        daemon.layoutChanged(tab);
      }
      const focus: Record<string, unknown> = { changed: target !== null };
      if (target === null) focus.reason = "no_neighbor";
      focus.source_pane_id = pane.id;
      focus.focused_pane_id = tab.focusedPaneId;
      focus.layout = daemon.layoutSnapshot(tab);
      return { type: "pane_focus_direction", focus };
    },

    "pane.resize": (params) => {
      const pane = optionalPane(daemon, optStr(params, "pane_id"));
      const direction = reqEnum(params, "direction", DIRECTIONS);
      const raw = optNum(params, "amount");
      const amount = Math.min(Math.abs(raw !== null && Number.isFinite(raw) ? raw : 0.05), 0.5);
      const tab = tabOf(pane);
      const next = resizePane(tab.root, pane.id, direction, Math.fround(amount), daemon.terminalArea);
      if (next) {
        tab.root = next;
        daemon.scheduleSave();
        daemon.layoutChanged(tab);
      }
      const resize: Record<string, unknown> = { changed: next !== null };
      if (!next) resize.reason = "unchanged";
      Object.assign(resize, { pane_id: pane.id, focused_pane_id: tab.focusedPaneId, layout: daemon.layoutSnapshot(tab) });
      return { type: "pane_resize", resize };
    },

    "pane.swap": (params) => {
      const direction = params.direction === undefined || params.direction === null ? null : reqEnum(params, "direction", DIRECTIONS);
      const sourceRaw = optStr(params, "source_pane_id");
      const targetRaw = optStr(params, "target_pane_id");
      const explicit = sourceRaw !== null || targetRaw !== null;
      if ((direction !== null) === explicit) {
        throw new ApiFailure("invalid_pane_swap", "provide either direction with optional pane_id, or source_pane_id and target_pane_id");
      }
      let tab: TabState;
      let sourceId: string;
      let targetId: string | null;
      let reason: string | null = null;
      if (direction !== null) {
        const paneRaw = optStr(params, "pane_id");
        const source = paneRaw !== null ? findPane(daemon, paneRaw) : optionalPaneOrNull(daemon);
        if (!source) throw new ApiFailure("pane_not_found", "source pane not found");
        tab = tabOf(source);
        sourceId = source.id;
        targetId = directionalTarget(source, direction);
        if (targetId === null) reason = "no_neighbor";
      } else {
        if (sourceRaw === null) throw new ApiFailure("invalid_pane_swap", "missing source_pane_id");
        if (targetRaw === null) throw new ApiFailure("invalid_pane_swap", "missing target_pane_id");
        const source = findPane(daemon, sourceRaw);
        const target = findPane(daemon, targetRaw);
        const context = source ?? target;
        if (context) tab = tabOf(context);
        else {
          const workspace = daemon.state.focusedWorkspace();
          if (!workspace) throw new ApiFailure("pane_layout_unavailable", "pane layout unavailable");
          tab = daemon.state.activeTab(workspace);
        }
        sourceId = source?.id ?? tab.focusedPaneId;
        targetId = target?.id ?? null;
        if (!source || !target) reason = "not_found";
        else if (source.id === target.id) reason = "same_pane";
        else if (source.tabId !== target.tabId) reason = "cross_tab";
      }
      let changed = false;
      if (reason === null && targetId !== null) {
        tab.root = swapPaneIds(tab.root, sourceId, targetId);
        tab.focusedPaneId = sourceId;
        changed = true;
        daemon.state.focusTab(tab.id);
        daemon.scheduleSave();
        daemon.layoutChanged(tab);
      }
      const swap: Record<string, unknown> = { changed };
      if (reason !== null) swap.reason = reason;
      swap.source_pane_id = sourceRaw !== null ? (findPane(daemon, sourceRaw)?.id ?? sourceRaw) : sourceId;
      const targetPublic = targetRaw !== null ? (findPane(daemon, targetRaw)?.id ?? targetRaw) : targetId;
      if (targetPublic !== null) swap.target_pane_id = targetPublic;
      swap.focused_pane_id = tab.focusedPaneId;
      swap.layout = daemon.layoutSnapshot(tab);
      return { type: "pane_swap", swap };
    },

    "pane.zoom": (params) => {
      const pane = optionalPane(daemon, optStr(params, "pane_id"));
      const mode = optEnum(params, "mode", ["toggle", "on", "off"] as const, "toggle");
      const tab = tabOf(pane);
      const focusChanged = tab.focusedPaneId !== pane.id || daemon.state.focusedPaneId() !== pane.id;
      daemon.state.focusPane(pane.id);
      let zoomChanged = false;
      let reason: string | null = null;
      if (leafPaneIds(tab.root).length <= 1) reason = "single_pane";
      else if (mode === "on" && tab.zoomed) reason = "already_zoomed";
      else if (mode === "off" && !tab.zoomed) reason = "already_unzoomed";
      else {
        tab.zoomed = mode === "toggle" ? !tab.zoomed : mode === "on";
        zoomChanged = true;
      }
      if (zoomChanged || focusChanged) {
        daemon.scheduleSave();
        daemon.layoutChanged(tab);
      }
      const zoom: Record<string, unknown> = { changed: zoomChanged || focusChanged, zoom_changed: zoomChanged, focus_changed: focusChanged };
      if (reason !== null) zoom.reason = reason;
      Object.assign(zoom, { pane_id: pane.id, focused_pane_id: tab.focusedPaneId, zoomed: tab.zoomed, layout: daemon.layoutSnapshot(tab) });
      return { type: "pane_zoom", zoom };
    },

    "pane.move": (params) => movePane(daemon, params),

    "pane.dock": (params) => {
      const pane = findPane(daemon, reqStr(params, "pane_id"));
      if (!pane) throw new ApiFailure("pane_not_found", "source pane not found");
      const target = findPane(daemon, reqStr(params, "target_pane_id"));
      if (!target) throw new ApiFailure("target_pane_not_found", "target pane not found");
      const side = reqEnum(params, "side", ["left", "right", "up", "down"] as const);
      const tab = daemon.state.tab(pane.tabId);
      if (target.tabId !== tab.id || target.id === pane.id) throw new ApiFailure("invalid_pane_dock", "target pane must be another pane in the same tab");
      if (tab.zoomed) return { type: "pane_dock", changed: false, reason: "zoomed_tab", layout: daemon.layoutSnapshot(tab) };
      const remaining = removeLeafFrom(tab.root, pane.id);
      if (remaining === null) return { type: "pane_dock", changed: false, reason: "single_pane", layout: daemon.layoutSnapshot(tab) };
      let root = insertPaneNear(remaining, target.id, pane.id, side === "left" || side === "right" ? "right" : "down", 0.5);
      if (side === "left" || side === "up") root = swapPaneIds(root, pane.id, target.id);
      tab.root = root;
      tab.focusedPaneId = pane.id;
      daemon.layoutChanged(tab);
      return { type: "pane_dock", changed: true, layout: daemon.layoutSnapshot(tab) };
    },
  });
}

export function isClaudeCommand(text: string): boolean {
  return /^\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:\S*\/)?claude(?:\s|$)/.test(text);
}

function optionalPaneOrNull(daemon: Daemon): PaneState | null {
  const workspace = daemon.state.focusedWorkspace();
  return workspace ? (daemon.state.panes.get(daemon.focusedPaneIn(workspace)) ?? null) : null;
}

function movePane(daemon: Daemon, params: Record<string, unknown>) {
  const paneRaw = reqStr(params, "pane_id");
  const destination = params.destination as Record<string, unknown> | undefined;
  if (!destination || typeof destination !== "object") throw new ApiFailure("invalid_request", "invalid request: missing field `destination`");
  const kind = reqEnum(destination, "type", ["tab", "new_tab", "new_workspace"] as const);
  const focus = optBool(params, "focus");
  const pane = findPane(daemon, paneRaw);
  if (!pane) throw new ApiFailure("pane_not_found", "source pane not found");
  const state = daemon.state;
  const sourceTab = state.tab(pane.tabId);
  const sourceWorkspace = state.workspace(pane.workspaceId);
  const previous = { pane_id: pane.id, workspace_id: sourceWorkspace.id, tab_id: sourceTab.id };
  const unchanged = (reason: string, sourceLayout: unknown, targetLayout: { focused_pane_id: string }) => ({
    type: "pane_move",
    move_result: {
      changed: false,
      reason,
      previous_pane_id: previous.pane_id,
      previous_workspace_id: previous.workspace_id,
      previous_tab_id: previous.tab_id,
      pane: daemon.paneInfo(pane),
      source_layout: sourceLayout,
      target_layout: targetLayout,
      focused_pane_id: targetLayout.focused_pane_id,
    },
  });
  if (sourceTab.zoomed) {
    const layout = daemon.layoutSnapshot(sourceTab);
    return unchanged("zoomed_tab", layout, layout);
  }

  let targetTab: TabState | null = null;
  let targetPaneId: string | null = null;
  let split: SplitDirection = "right";
  let ratio = 0.5;
  let targetWorkspaceId: string;
  if (kind === "tab") {
    const tabRaw = reqStr(destination, "tab_id");
    targetTab = findTab(daemon, tabRaw);
    if (!targetTab) throw new ApiFailure("tab_not_found", `tab ${tabRaw} not found`);
    if (targetTab.id === sourceTab.id) {
      const layout = daemon.layoutSnapshot(sourceTab);
      return unchanged("same_tab", layout, layout);
    }
    if (targetTab.zoomed) return unchanged("zoomed_tab", daemon.layoutSnapshot(sourceTab), daemon.layoutSnapshot(targetTab));
    const targetRaw = optStr(destination, "target_pane_id");
    if (targetRaw !== null) {
      const target = findPane(daemon, targetRaw);
      if (!target) throw new ApiFailure("target_pane_not_found", `target pane ${targetRaw} not found`);
      if (target.tabId !== targetTab.id) throw new ApiFailure("target_pane_not_found", `target pane ${targetRaw} is not in tab ${tabRaw}`);
      targetPaneId = target.id;
    } else targetPaneId = targetTab.focusedPaneId;
    split = reqEnum(destination, "split", SPLITS);
    ratio = optNum(destination, "ratio") ?? 0.5;
    targetWorkspaceId = targetTab.workspaceId;
  } else if (kind === "new_tab") {
    const workspaceRaw = optStr(destination, "workspace_id");
    if (workspaceRaw !== null) {
      const workspace = findWorkspace(daemon, workspaceRaw);
      if (!workspace) throw new ApiFailure("workspace_not_found", `workspace ${workspaceRaw} not found`);
      targetWorkspaceId = workspace.id;
    } else targetWorkspaceId = sourceWorkspace.id;
  } else targetWorkspaceId = "";

  const crossWorkspace = kind === "new_workspace" || targetWorkspaceId !== sourceWorkspace.id;

  const remaining = removeLeafFrom(sourceTab.root, pane.id);
  let closedTabId: string | null = null;
  let closedWorkspaceId: string | null = null;
  if (remaining === null) {
    const index = sourceWorkspace.tabs.indexOf(sourceTab);
    sourceWorkspace.tabs.splice(index, 1);
    closedTabId = sourceTab.id;
    if (sourceWorkspace.activeTabId === sourceTab.id && sourceWorkspace.tabs.length > 0) {
      sourceWorkspace.activeTabId = sourceWorkspace.tabs[Math.max(0, index - 1)]!.id;
    }
  } else {
    sourceTab.root = remaining;
    const ids = leafPaneIds(remaining);
    if (sourceTab.focusedPaneId === pane.id) sourceTab.focusedPaneId = ids[0]!;
    if (sourceTab.rootPaneId === pane.id) sourceTab.rootPaneId = ids[0]!;
  }
  if (sourceWorkspace.tabs.length === 0 && crossWorkspace) {
    const index = state.workspaces.indexOf(sourceWorkspace);
    state.workspaces.splice(index, 1);
    closedWorkspaceId = sourceWorkspace.id;
    if (state.focusedWorkspaceId === sourceWorkspace.id) {
      state.focusedWorkspaceId = state.workspaces[Math.min(index, state.workspaces.length - 1)]?.id ?? null;
    }
    daemon.workspaceMetadata.delete(sourceWorkspace.id);
  }

  let createdWorkspace: ReturnType<Daemon["workspaceInfo"]> | null = null;
  let createdTab: ReturnType<Daemon["tabInfo"]> | null = null;
  let targetWorkspace = kind === "new_workspace" ? null : state.workspace(targetWorkspaceId);
  if (kind === "new_workspace") {
    const label = optStr(destination, "label");
    const workspaceId = `w${encodeCounter(state.nextWorkspaceCounter++)}`;
    targetWorkspace = {
      id: workspaceId,
      kind: "team",
      customName: label && label.length > 0 ? label : null,
      settings: {},
      identityCwd: pane.cwd,
      tabs: [],
      activeTabId: "",
      nextPaneNumber: 1,
      nextTabNumber: 1,
    } as typeof sourceWorkspace;
    state.workspaces.push(targetWorkspace);
    if (state.focusedWorkspaceId === null) state.focusedWorkspaceId = workspaceId;
  }
  const workspace = targetWorkspace!;
  if (crossWorkspace) rekeyPane(daemon, pane, makePaneId(workspace.id, workspace.nextPaneNumber++), workspace.id);

  if (kind === "tab") {
    targetTab!.root = insertPaneNear(targetTab!.root, targetPaneId!, pane.id, split, validSplitRatio(ratio));
    pane.tabId = targetTab!.id;
    if (focus) targetTab!.focusedPaneId = pane.id;
  } else {
    const number = workspace.nextTabNumber++;
    const tabLabel = kind === "new_workspace" ? optStr(destination, "tab_label") : optStr(destination, "label");
    targetTab = {
      id: makeTabId(workspace.id, number),
      workspaceId: workspace.id,
      number,
      customName: tabLabel && tabLabel.length > 0 ? tabLabel : null,
      root: { type: "pane", pane_id: pane.id },
      focusedPaneId: pane.id,
      rootPaneId: pane.id,
      zoomed: false,
    };
    workspace.tabs.push(targetTab);
    if (workspace.activeTabId === "") workspace.activeTabId = targetTab.id;
    pane.tabId = targetTab.id;
  }
  if (focus || state.focusedWorkspaceId === null) {
    state.focusPane(pane.id);
  }
  if (kind === "new_workspace") createdWorkspace = daemon.workspaceInfo(workspace);
  if (kind !== "tab") createdTab = daemon.tabInfo(targetTab!);
  daemon.scheduleSave();
  const info = daemon.paneInfo(pane);
  const sourceLayout = closedWorkspaceId === null && closedTabId === null ? daemon.layoutSnapshot(sourceTab) : null;
  const targetLayout = daemon.layoutSnapshot(targetTab!);
  const moveResult: Record<string, unknown> = {
    changed: true,
    previous_pane_id: previous.pane_id,
    previous_workspace_id: previous.workspace_id,
    previous_tab_id: previous.tab_id,
    pane: info,
    target_layout: targetLayout,
    focused_pane_id: targetLayout.focused_pane_id,
  };
  if (sourceLayout) moveResult.source_layout = sourceLayout;
  if (createdWorkspace) moveResult.created_workspace = createdWorkspace;
  if (createdTab) moveResult.created_tab = createdTab;
  if (closedWorkspaceId) moveResult.closed_workspace_id = closedWorkspaceId;
  if (closedTabId) moveResult.closed_tab_id = closedTabId;
  if (closedTabId) daemon.publish("tab_closed", { tab_id: closedTabId, workspace_id: previous.workspace_id });
  if (closedWorkspaceId) daemon.publish("workspace_closed", { workspace_id: closedWorkspaceId });
  if (createdWorkspace) daemon.publish("workspace_created", { workspace: createdWorkspace });
  if (createdTab) daemon.publish("tab_created", { tab: createdTab });
  const event: Record<string, unknown> = { previous_pane_id: previous.pane_id, previous_workspace_id: previous.workspace_id, previous_tab_id: previous.tab_id, pane: info };
  if (createdWorkspace) event.created_workspace = createdWorkspace;
  if (createdTab) event.created_tab = createdTab;
  if (closedWorkspaceId) event.closed_workspace_id = closedWorkspaceId;
  if (closedTabId) event.closed_tab_id = closedTabId;
  daemon.publish("pane_moved", event);
  if (sourceLayout) daemon.publish("layout_updated", { layout: sourceLayout });
  daemon.publish("layout_updated", { layout: targetLayout });
  return { type: "pane_move", move_result: moveResult };
}

const ALPHABET = "123456789ABCDEFGHJKMNPQRSTVWXYZ0";

function encodeCounter(value: number): string {
  const out: string[] = [];
  let rest = value;
  while (rest > 0) {
    out.push(ALPHABET[(rest - 1) % ALPHABET.length]!);
    rest = Math.floor((rest - 1) / ALPHABET.length);
  }
  return out.reverse().join("");
}

function removeLeafFrom(node: TabState["root"], id: string): TabState["root"] | null {
  if (node.type === "pane") return node.pane_id === id ? null : node;
  const first = removeLeafFrom(node.first, id);
  const second = removeLeafFrom(node.second, id);
  if (first === null) return second;
  if (second === null) return first;
  return { ...node, first, second };
}

function rekeyPane(daemon: Daemon, pane: PaneState, newId: string, workspaceId: string): void {
  const oldId = pane.id;
  daemon.state.panes.delete(oldId);
  pane.id = newId;
  pane.workspaceId = workspaceId;
  daemon.state.panes.set(newId, pane);
  daemon.paneAliases.set(oldId, newId);
  const terminal = daemon.terminals.get(oldId);
  if (terminal) {
    daemon.terminals.delete(oldId);
    daemon.terminals.set(newId, terminal);
  }
  for (const map of [daemon.paneEnv]) {
    const value = map.get(oldId);
    if (value !== undefined) {
      map.delete(oldId);
      map.set(newId, value);
    }
  }
  if (daemon.rightClickPassthrough.delete(oldId)) daemon.rightClickPassthrough.add(newId);
}
