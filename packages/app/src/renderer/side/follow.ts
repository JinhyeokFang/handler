import type { PaneInfo, SessionSnapshot } from "@handler/shared";

export const PLUGIN_ID = "handler.side";
export const ENTRY = "side";
export const TAB_ENTRY = "view";

const lastAgent = new Map<string, string>();

export function isSide(pane: PaneInfo): boolean {
  return pane.plugin?.plugin_id === PLUGIN_ID && pane.plugin.entrypoint_id === ENTRY;
}

export function sidePaneOf(snapshot: SessionSnapshot | null, tabId: string | null | undefined): PaneInfo | null {
  return snapshot?.panes.find((pane) => pane.tab_id === tabId && isSide(pane)) ?? null;
}

export function rememberAgents(snapshot: SessionSnapshot): void {
  for (const pane of snapshot.panes) if (pane.focused && pane.kind === "agent") lastAgent.set(pane.tab_id, pane.pane_id);
  for (const tabId of [...lastAgent.keys()]) if (!snapshot.tabs.some((tab) => tab.tab_id === tabId)) lastAgent.delete(tabId);
}

export function workPane(snapshot: SessionSnapshot | null, tabId: string | null | undefined): PaneInfo | null {
  const panes = snapshot?.panes.filter((pane) => pane.tab_id === tabId && !pane.plugin && !pane.popup_id) ?? [];
  const agents = panes.filter((pane) => pane.kind === "agent");
  return agents.find((pane) => pane.focused) ?? agents.find((pane) => pane.pane_id === lastAgent.get(tabId ?? "")) ?? agents[0] ?? panes.find((pane) => pane.focused) ?? panes[0] ?? null;
}

export function workFolder(snapshot: SessionSnapshot | null, tabId: string | null | undefined): string | null {
  const pane = workPane(snapshot, tabId);
  return pane?.foreground_cwd ?? pane?.cwd ?? null;
}
