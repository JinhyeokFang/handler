import { tr } from "@handler/shared/i18n";
import type { MethodContext, MethodHandler, Params } from "../daemon.js";
import { optStr } from "../methods/params.js";
import { ApiFailure } from "../state.js";

export interface AgentDesk {
  owns(paneId: string): boolean;
  nameOf(paneId: string): string;
  readonly handlers: Record<string, MethodHandler>;
}

export function deskMethods(desks: AgentDesk[], shared: AgentDesk): Record<string, MethodHandler> {
  const names = new Set(desks.flatMap((desk) => Object.keys(desk.handlers)));
  const handle = (name: string) => (params: Params, context: MethodContext) => {
    const paneId = optStr(params, "pane_id");
    const desk = (paneId !== null && desks.find((each) => each.owns(paneId))) || shared;
    const handler = desk.handlers[name];
    if (!handler) throw new ApiFailure("unsupported", tr("agent.not_available_in_pane", { agent: paneId === null ? "" : desk.nameOf(paneId) }));
    return handler(params, context);
  };
  return Object.fromEntries([...names].map((name) => [name, handle(name)]));
}
