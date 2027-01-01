import { MCP_METHODS, type McpServer } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import type { McpSeat } from "@handler/shared/agent-link";
import type { MethodHandler, Params } from "../daemon.js";
import { optStr, reqStr } from "../methods/params.js";
import { ApiFailure } from "../state.js";
import type { SettingsPort } from "./live.js";

async function changed(seat: McpSeat, names: string[], run: (name: string) => Promise<void>) {
  for (const name of names) await run(name);
  const servers = (await seat.list()).servers.filter(({ name }) => names.includes(name));
  const one = names.length === 1 ? servers[0] : undefined;
  return { type: "mcp_changed", changed: names.length, failed: servers.filter(({ status }) => status === "failed").map(({ name }) => name), status: one?.status ?? null, error: one?.error ?? null };
}

const SEATS: Record<string, (seat: McpSeat, params: Params) => Promise<object>> = {
  [MCP_METHODS.list]: async (seat) => await seat.list(),
  [MCP_METHODS.toggle]: async (seat, params) => {
    const enabled = params.enabled;
    if (typeof enabled !== "boolean") throw new ApiFailure("invalid_request", "enabled must be a boolean");
    return await changed(seat, await wanted(seat, params, ({ status }) => (status === "disabled") === enabled), (name) => seat.toggle(name, enabled));
  },
  [MCP_METHODS.reconnect]: async (seat, params) => await changed(seat, await wanted(seat, params, ({ status }) => status === "failed"), (name) => seat.reconnect(name)),
  [MCP_METHODS.signIn]: async (seat, params) => {
    const name = reqStr(params, "name");
    if (!seat.signIn) throw new ApiFailure("mcp_no_sign_in", tr("mcp.no_sign_in", { name }));
    return await seat.signIn(name);
  },
};

async function wanted(seat: McpSeat, params: Params, pick: (server: McpServer) => boolean): Promise<string[]> {
  const name = optStr(params, "name");
  const { servers } = await seat.list();
  if (name && !servers.some((server) => server.name === name)) throw new ApiFailure("mcp_not_found", tr("mcp.not_found", { name }));
  return name ? [name] : servers.filter(pick).map((server) => server.name);
}

export function withMcpSeats(port: SettingsPort, methods: Record<string, MethodHandler>): Record<string, MethodHandler> {
  return Object.fromEntries(
    Object.entries(methods).map(([method, handler]): [string, MethodHandler] => [
      method,
      async (params, context) => {
        const paneId = optStr(params, "pane_id");
        const seat = paneId ? port.seat?.(paneId) : null;
        if (!seat) return await handler(params, context);
        const run = SEATS[method];
        if (!run) throw new ApiFailure("unsupported", tr("mcp.no_sign_in", { name: optStr(params, "name") ?? "" }));
        try {
          return { ...(await run(seat, params)) } as { type: string };
        } catch (err) {
          if (err instanceof ApiFailure) throw err;
          throw new ApiFailure("mcp_failed", (err as Error).message);
        }
      },
    ]),
  );
}
