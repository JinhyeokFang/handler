import type { TabInfo, WorkspaceInfo } from "@handler/shared";
import type { Dispose, PluginWorkspaceKind } from "@handler/shared/plugin-api";
import { patch } from "./patch.js";
import { store } from "./store.js";

const kinds = new Map<string, PluginWorkspaceKind>();
const listeners = new Set<() => void>();

export function registerWorkspaceKind(kind: PluginWorkspaceKind): Dispose {
  kinds.set(kind.kind, kind);
  for (const listener of listeners) listener();
  return () => {
    if (kinds.get(kind.kind) !== kind) return;
    kinds.delete(kind.kind);
    for (const listener of listeners) listener();
  };
}

export function onWorkspaceKindsChanged(listener: () => void): Dispose {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function kindOf(workspace: WorkspaceInfo | null | undefined): PluginWorkspaceKind | undefined {
  return workspace ? kinds.get(workspace.kind) : undefined;
}

export function kindScreen(workspace: WorkspaceInfo | null | undefined): string | null {
  const screen = kindOf(workspace)?.screen;
  return screen ? `plugin:${screen}` : null;
}

export function isTeam(workspace: WorkspaceInfo): boolean {
  return kindOf(workspace) === undefined;
}

export function teamInView(): WorkspaceInfo | undefined {
  const workspace = store.focusedWorkspace();
  const kind = kindOf(workspace);
  if (!kind?.replyTab) return workspace;
  return store.workspace(store.tab(kind.replyTab())?.workspace_id) ?? store.teamWorkspaces()[0] ?? workspace;
}

export function renderKindBar(view: HTMLElement): void {
  const workspace = store.focusedWorkspace();
  const tab: TabInfo | undefined = store.focusedTab();
  const kind = kindOf(workspace);
  const shown = kind !== undefined && tab !== undefined;
  document.body.classList.toggle("kind-bar", shown);
  view.classList.toggle("hidden", !shown);
  patch(view, shown ? kind.bar(workspace!, tab) : []);
}
