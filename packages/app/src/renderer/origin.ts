import type { EventEnvelope, PopupInfo, WorkspaceMachine } from "@handler/shared";
import { store } from "./store.js";

const HERE = "here";
let ownPopup: string[] = [];

export function placeOf(id: string | null | undefined): string | null {
  return /^([0-9a-f]{8})~/.exec(id ?? "")?.[1] ?? null;
}

export function isFar(id: string | null | undefined): boolean {
  return placeOf(id) !== null;
}

export function machineOf(id: string | null | undefined): WorkspaceMachine | null {
  const place = placeOf(id);
  return place ? (store.snapshot?.workspaces.find(({ machine }) => machine?.id === place)?.machine ?? null) : null;
}

export function isHere(id: string | null | undefined): boolean {
  if (typeof id !== "string" || id === "" || isFar(id)) return false;
  if (ownPopup.includes(id)) return true;
  const { snapshot } = store;
  if (!snapshot) return false;
  if (!snapshot.workspaces.some(({ machine }) => machine)) return true;
  const own = (workspaceId: string) => snapshot.workspaces.some((each) => each.workspace_id === workspaceId && !each.machine && !isFar(workspaceId));
  return own(id) || snapshot.tabs.some((tab) => (tab.tab_id === id || tab.side?.console_pane_id === id) && own(tab.workspace_id)) || snapshot.panes.some((pane) => pane.pane_id === id && own(pane.workspace_id));
}

export function rememberPopup({ popup_id: popup, pane_id: pane }: PopupInfo): void {
  ownPopup = pane ? [popup, pane] : [popup];
}

export function learnFrom({ event, data, from }: EventEnvelope): void {
  if (event === "popup_opened" && (from === HERE || store.configPayload?.remote)) rememberPopup(data.popup as PopupInfo);
}
