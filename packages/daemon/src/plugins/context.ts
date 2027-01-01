import type { AgentStatus, EventEnvelope, PaneInfo, SessionSnapshot } from "@handler/shared";
import type { PluginInvocationContext } from "./types.js";

export function emptyContext(correlationId: string): PluginInvocationContext {
  return {
    workspace_id: null,
    workspace_label: null,
    workspace_cwd: null,
    worktree: null,
    tab_id: null,
    tab_label: null,
    focused_pane_id: null,
    focused_pane_cwd: null,
    focused_pane_agent: null,
    focused_pane_status: null,
    selected_text: null,
    invocation_source: "api",
    correlation_id: correlationId,
    clicked_url: null,
    link_handler_id: null,
  };
}

function fromParts(snapshot: SessionSnapshot, workspaceId: string, tabId: string | null, pane: PaneInfo | null, correlationId: string): PluginInvocationContext {
  const workspace = snapshot.workspaces.find((w) => w.workspace_id === workspaceId);
  const tab = tabId ? snapshot.tabs.find((t) => t.tab_id === tabId) : undefined;
  const worktree = (workspace as { worktree?: Record<string, unknown> } | undefined)?.worktree ?? null;
  return {
    ...emptyContext(correlationId),
    workspace_id: workspaceId,
    workspace_label: workspace?.label ?? null,
    workspace_cwd: pane?.cwd ?? null,
    worktree,
    tab_id: tabId,
    tab_label: tab?.label ?? null,
    focused_pane_id: pane?.pane_id ?? null,
    focused_pane_cwd: pane?.cwd ?? null,
    focused_pane_agent: pane?.agent ?? null,
    focused_pane_status: pane ? pane.agent_status : null,
  };
}

function focusedPaneOfTab(snapshot: SessionSnapshot, tabId: string): PaneInfo | null {
  const layout = snapshot.layouts.find((l) => l.tab_id === tabId);
  const id = layout?.focused_pane_id;
  return snapshot.panes.find((p) => p.pane_id === id) ?? snapshot.panes.find((p) => p.tab_id === tabId) ?? null;
}

export function contextForWorkspace(snapshot: SessionSnapshot, workspaceId: string, correlationId: string): PluginInvocationContext | null {
  const workspace = snapshot.workspaces.find((w) => w.workspace_id === workspaceId);
  if (!workspace) return null;
  return contextForTab(snapshot, workspace.active_tab_id, correlationId);
}

export function contextForTab(snapshot: SessionSnapshot, tabId: string, correlationId: string): PluginInvocationContext | null {
  const tab = snapshot.tabs.find((t) => t.tab_id === tabId);
  if (!tab) return null;
  return fromParts(snapshot, tab.workspace_id, tab.tab_id, focusedPaneOfTab(snapshot, tab.tab_id), correlationId);
}

export function contextForPane(snapshot: SessionSnapshot, paneId: string, correlationId: string): PluginInvocationContext | null {
  const pane = snapshot.panes.find((p) => p.pane_id === paneId);
  if (!pane) return null;
  return fromParts(snapshot, pane.workspace_id, pane.tab_id, pane, correlationId);
}

export function currentContext(snapshot: SessionSnapshot, correlationId: string): PluginInvocationContext {
  if (!snapshot.focused_workspace_id) return emptyContext(correlationId);
  return contextForWorkspace(snapshot, snapshot.focused_workspace_id, correlationId) ?? emptyContext(correlationId);
}

export function withoutNulls<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null && item !== undefined)) as T;
}

export function deepWithoutNulls<T>(value: T): T {
  if (Array.isArray(value)) return value.map(deepWithoutNulls) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null && item !== undefined).map(([key, item]) => [key, deepWithoutNulls(item)])) as T;
}

export function mergeContext(base: PluginInvocationContext, provided: Partial<PluginInvocationContext> | null | undefined): PluginInvocationContext {
  if (!provided) return base;
  const merged = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(provided)) {
    if (value !== null && value !== undefined && key in merged) merged[key] = value;
  }
  return merged as unknown as PluginInvocationContext;
}

function str(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  return typeof value === "string" ? value : null;
}

function nested(data: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const value = data[key];
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function contextFromWorkspaceInfo(workspace: Record<string, unknown>, correlationId: string): PluginInvocationContext {
  const worktree = nested(workspace, "worktree");
  return {
    ...emptyContext(correlationId),
    workspace_id: str(workspace, "workspace_id"),
    workspace_label: str(workspace, "label"),
    workspace_cwd: worktree ? str(worktree, "checkout_path") : null,
    worktree,
    tab_id: str(workspace, "active_tab_id"),
  };
}

export function contextForEvent(snapshot: SessionSnapshot, event: EventEnvelope, correlationId: string): PluginInvocationContext {
  const data = event.data as Record<string, unknown>;
  const workspace = nested(data, "workspace");
  const tab = nested(data, "tab");
  const pane = nested(data, "pane");
  const workspaceId = str(data, "workspace_id") ?? (workspace ? str(workspace, "workspace_id") : null) ?? (tab ? str(tab, "workspace_id") : null) ?? (pane ? str(pane, "workspace_id") : null);
  const tabId = str(data, "tab_id") ?? (tab ? str(tab, "tab_id") : null);
  const paneId = str(data, "pane_id") ?? (pane ? str(pane, "pane_id") : null);
  const fallback = (): PluginInvocationContext => {
    if (workspace) return contextFromWorkspaceInfo(workspace, correlationId);
    return {
      ...emptyContext(correlationId),
      workspace_id: workspaceId,
      tab_id: tabId ?? (pane ? str(pane, "tab_id") : null),
      tab_label: tab ? str(tab, "label") : null,
      focused_pane_id: paneId,
      focused_pane_cwd: pane ? str(pane, "cwd") : null,
      focused_pane_agent: pane ? str(pane, "agent") : null,
      focused_pane_status: pane ? (str(pane, "agent_status") as AgentStatus | null) : null,
    };
  };
  switch (event.event) {
    case "tab_closed":
      return { ...emptyContext(correlationId), workspace_id: workspaceId, tab_id: tabId };
    case "pane_closed":
      return { ...emptyContext(correlationId), workspace_id: workspaceId, focused_pane_id: paneId };
    case "worktree_removed": {
      if (workspace) return contextFromWorkspaceInfo(workspace, correlationId);
      const worktree = nested(data, "worktree");
      return (
        (workspaceId ? contextForWorkspace(snapshot, workspaceId, correlationId) : null) ?? {
          ...emptyContext(correlationId),
          workspace_id: workspaceId,
          workspace_label: worktree ? str(worktree, "label") : null,
          workspace_cwd: worktree ? str(worktree, "path") : null,
        }
      );
    }
    case "workspace_reordered": {
      const ids = Array.isArray(data.workspace_ids) ? (data.workspace_ids as string[]) : [];
      return (ids[0] ? contextForWorkspace(snapshot, ids[0], correlationId) : null) ?? emptyContext(correlationId);
    }
    default:
      break;
  }
  if (event.event.startsWith("pane_") && paneId) {
    return contextForPane(snapshot, paneId, correlationId) ?? (workspaceId ? contextForWorkspace(snapshot, workspaceId, correlationId) : null) ?? fallback();
  }
  if (event.event.startsWith("tab_") && tabId) {
    return contextForTab(snapshot, tabId, correlationId) ?? (workspaceId ? contextForWorkspace(snapshot, workspaceId, correlationId) : null) ?? fallback();
  }
  if (workspaceId) return contextForWorkspace(snapshot, workspaceId, correlationId) ?? fallback();
  return fallback();
}
