import type { InvocationContext } from "@handler/shared/plugin-api";
import { bridge } from "./bridge.js";
import { bridgeOf } from "./far-panes.js";
import { isHere } from "./origin.js";

interface Actions {
  has(actionId: string): boolean;
  run(actionId: string, context: Partial<InvocationContext>): Promise<unknown>;
}

let windowActions: Actions;

export function setLinkActions(actions: Actions): void {
  windowActions = actions;
}

export function openLink(paneId: string, url: string): void {
  void activateLink(paneId, url, windowActions, () => bridgeOf(paneId).openExternal(url));
}

export async function activateLink(paneId: string, url: string, actions: Actions, open: () => void): Promise<void> {
  try {
    const params = { pane_id: paneId, url };
    const deferred = (await bridge.request("pane.link.activate", { ...params, defer: true })) as unknown as { handled?: boolean; action_id?: string | null; context?: Partial<InvocationContext> | null };
    const actionId = deferred.action_id ?? null;
    if (actionId && isHere(paneId) && actions.has(actionId)) return void (await actions.run(actionId, { clicked_url: url, ...(deferred.context ?? {}) }));
    if (actionId) return void (await bridge.request("pane.link.activate", params));
    if (!deferred.handled) open();
  } catch {
    open();
  }
}
