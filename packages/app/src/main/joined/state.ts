import type { SessionSnapshot, TabLayoutEvent, WorkspaceInfo } from "@handler/shared";
import { nameAll, type Place } from "./names.js";

export type PlaceStatus = "connecting" | "online" | "reconnecting" | "attention";

export interface PlaceInfo extends Place {
  profile: string;
  label: string;
  target: string;
  home: string | null;
  program: "handler" | "herdr" | null;
  status: PlaceStatus;
  error: string | null;
}

export interface WorkspacePlace {
  id: string;
  name: string;
  label: string;
  home: string | null;
  online: boolean;
}

export interface JoinedState {
  type: string;
  snapshot: SessionSnapshot;
  tab_layouts: TabLayoutEvent[];
  ui_state?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface FarState {
  place: PlaceInfo;
  state: JoinedState;
}

export function namedState(place: Place, state: JoinedState): JoinedState {
  const { snapshot, tab_layouts: layouts } = state;
  const teams = new Set(snapshot.workspaces.filter(({ kind }) => (kind ?? "team") === "team").map((workspace) => workspace.workspace_id));
  const ours = <T extends { workspace_id: string }>(list: T[]) => list.filter((each) => teams.has(each.workspace_id));
  return nameAll(place, {
    type: state.type,
    snapshot: {
      ...snapshot,
      workspaces: ours(snapshot.workspaces).map((workspace) => ({ ...workspace, kind: "team" })),
      tabs: ours(snapshot.tabs),
      panes: ours(snapshot.panes),
      layouts: ours(snapshot.layouts),
      agents: ours(snapshot.agents as { workspace_id: string }[]),
    },
    tab_layouts: ours(layouts),
  });
}

export function panesIn({ snapshot }: JoinedState): string[] {
  return [...snapshot.panes.map((pane) => pane.pane_id), ...snapshot.tabs.flatMap((tab) => tab.side?.console_pane_id ?? [])];
}

function focusOf({ snapshot }: JoinedState): Pick<SessionSnapshot, "focused_workspace_id" | "focused_tab_id" | "focused_pane_id"> | null {
  const workspace = snapshot.workspaces.find((each) => each.workspace_id === snapshot.focused_workspace_id) ?? snapshot.workspaces[0];
  if (!workspace) return null;
  const tab = workspace.active_tab_id;
  const pane = snapshot.layouts.find((layout) => layout.tab_id === tab)?.focused_pane_id ?? null;
  return { focused_workspace_id: workspace.workspace_id, focused_tab_id: tab, focused_pane_id: pane };
}

export function joinStates(here: JoinedState, far: FarState[], active: string | null): JoinedState {
  if (far.length === 0) return here;
  const chosen = far.find(({ place }) => place.id === active);
  const focus = (chosen && focusOf(chosen.state)) ?? here.snapshot;
  const states = [here, ...far.map(({ state }) => state)];
  const places = [null, ...far.map(({ place }) => place)];
  let count = 0;
  const workspaces = states.flatMap(({ snapshot }, index) =>
    snapshot.workspaces.map((workspace): WorkspaceInfo & { machine?: WorkspacePlace } => {
      const place = places[index];
      count += 1;
      return { ...workspace, number: count, focused: workspace.workspace_id === focus.focused_workspace_id, ...(place ? { machine: { id: place.id, name: place.name, label: place.label, home: place.home, online: place.status === "online" } } : {}) };
    }),
  );
  return {
    ...here,
    snapshot: {
      ...here.snapshot,
      focused_workspace_id: focus.focused_workspace_id,
      focused_tab_id: focus.focused_tab_id,
      focused_pane_id: focus.focused_pane_id,
      workspaces,
      tabs: states.flatMap(({ snapshot }) => snapshot.tabs.map((tab) => ({ ...tab, focused: tab.tab_id === focus.focused_tab_id }))),
      panes: states.flatMap(({ snapshot }) => snapshot.panes.map((pane) => ({ ...pane, focused: pane.pane_id === focus.focused_pane_id }))),
      layouts: states.flatMap(({ snapshot }) => snapshot.layouts),
      agents: states.flatMap(({ snapshot }) => snapshot.agents),
    },
    tab_layouts: states.flatMap((state) => state.tab_layouts),
  };
}
