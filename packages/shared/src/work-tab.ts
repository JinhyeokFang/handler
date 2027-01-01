import type { SessionSnapshot, TabInfo } from "./protocol.js";

export function workTab(snapshot: SessionSnapshot | null, workspaceId: string | null | undefined, wanted: string | null, own: string | null = null): string | null {
  const tabs = (snapshot?.tabs ?? []).filter((tab) => tab.workspace_id === workspaceId && tab.tab_id !== own);
  if (tabs.some((tab) => tab.tab_id === wanted)) return wanted;
  const panes = (tab: TabInfo) => snapshot!.panes.filter((pane) => pane.tab_id === tab.tab_id && !pane.popup_id);
  const withAgent = tabs.filter((tab) => panes(tab).some((pane) => pane.kind === "agent"));
  const found = withAgent.find((tab) => tab.role?.rank === "lead") ?? withAgent[0] ?? tabs.find((tab) => panes(tab).some((pane) => pane.kind === "terminal" && !pane.side_of_tab_id));
  return found?.tab_id ?? null;
}
