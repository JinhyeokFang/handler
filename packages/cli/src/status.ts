import { HANDLER_VERSION, HERDR_VERSION, PROTOCOL_VERSION, activeSessionName, apiSocketPath, loadConfig } from "@handler/shared";
import { err, out, rawRequest, ReportedError, type Json } from "./common.js";

const ENDPOINT_PROTOCOL_GENERATION = 1;

type ServerState = { running: true; version: string | null; handlerVersion: string | null; protocol: number | null; capabilities: Json | null } | { running: false };

async function readServer(): Promise<ServerState> {
  try {
    const response = await rawRequest({ id: "cli:status:ping", method: "ping", params: {} });
    const result = (response.result as Json | undefined) ?? {};
    return {
      running: true,
      version: typeof result.version === "string" ? result.version : null,
      handlerVersion: typeof result.handler_version === "string" ? result.handler_version : null,
      protocol: typeof result.protocol === "number" ? result.protocol : null,
      capabilities: (result.capabilities as Json | undefined) ?? null,
    };
  } catch (e) {
    if (e instanceof ReportedError) return { running: false };
    throw e;
  }
}

function channel(): string {
  try {
    return (loadConfig().config as unknown as { update?: { channel?: string } }).update?.channel ?? "stable";
  } catch {
    return "stable";
  }
}

function yesNo(value: boolean | null): string {
  return value === null ? "unknown" : value ? "yes" : "no";
}

function endpointCompatible(server: ServerState): boolean | null {
  if (!server.running) return null;
  const generation = server.capabilities?.endpoint_protocol_generation;
  return typeof generation === "number" ? generation === ENDPOINT_PROTOCOL_GENERATION : null;
}

function restartNeeded(server: ServerState): boolean | null {
  if (!server.running) return false;
  return server.capabilities?.endpoint_protocol_generation !== ENDPOINT_PROTOCOL_GENERATION;
}

function binaryStale(server: ServerState): boolean | null {
  if (!server.running) return false;
  return server.handlerVersion === null ? null : server.handlerVersion !== HANDLER_VERSION;
}

function clientJson(): Json {
  return {
    version: HERDR_VERSION,
    handler_version: HANDLER_VERSION,
    channel: channel(),
    protocol: PROTOCOL_VERSION,
    endpoint_protocol_generation: ENDPOINT_PROTOCOL_GENERATION,
    endpoint_capabilities: ["surface_interest", "presentation_effects_fence", "health_check"],
    remote_host_bridge: false,
    remote_bridge_idle_timeout: false,
    binary: process.argv[1] ?? "unknown",
    session: activeSessionName(),
  };
}

function serverJson(server: ServerState): Json {
  if (!server.running) {
    return { status: "not_running", running: false, version: null, handler_version: null, protocol: null, capabilities: null, compatible: null, endpoint_compatible: null, socket: apiSocketPath(), session: activeSessionName(), restart_needed: false, server_binary_stale: false };
  }
  const caps = server.capabilities;
  return {
    status: "running",
    running: true,
    version: server.version,
    handler_version: server.handlerVersion,
    protocol: server.protocol,
    capabilities: caps
      ? {
          live_handoff: caps.live_handoff === true,
          detached_server_daemon: caps.detached_server_daemon === true,
          endpoint_protocol_generation: typeof caps.endpoint_protocol_generation === "number" ? caps.endpoint_protocol_generation : null,
          surface_interest: caps.surface_interest === true,
          health_check: caps.health_check === true,
          ssh_agent_registration: caps.ssh_agent_registration === true,
        }
      : null,
    compatible: server.protocol === null ? null : server.protocol === PROTOCOL_VERSION,
    endpoint_compatible: endpointCompatible(server),
    socket: apiSocketPath(),
    session: activeSessionName(),
    restart_needed: restartNeeded(server),
    server_binary_stale: binaryStale(server),
  };
}

function printServerBody(server: ServerState, indent: string): void {
  if (!server.running) {
    out(`${indent}status: not running`);
    out(`${indent}socket: ${apiSocketPath()}`);
    return;
  }
  out(`${indent}status: running`);
  out(`${indent}version: ${server.version ?? "unknown"}`);
  out(`${indent}handler_version: ${server.handlerVersion ?? "unknown"}`);
  out(`${indent}endpoint_compatible: ${yesNo(endpointCompatible(server))}`);
  out(`${indent}private_protocol: ${server.protocol ?? "unknown"}`);
  out(`${indent}private_protocol_compatible: ${server.protocol === null ? "unknown" : server.protocol === PROTOCOL_VERSION ? "yes" : "no"}`);
  out(`${indent}socket: ${apiSocketPath()}`);
}

function printStatusHelp(): void {
  err("handler status commands:");
  err("  handler status [--json]         show local client and running server status");
  err("  handler status server [--json]  show running server status");
  err("  handler status client [--json]  show local client binary status");
}

export async function runStatusCommand(args: string[]): Promise<number> {
  let scope: "full" | "server" | "client";
  let json = false;
  const first = args[0];
  if (first === undefined) scope = "full";
  else if (first === "--json" && args.length === 1) {
    scope = "full";
    json = true;
  } else if (first === "server" || first === "client") {
    scope = first;
    if (args.length === 2 && args[1] === "--json") json = true;
    else if (args.length !== 1) {
      err(`usage: handler status ${first} [--json]`);
      return 2;
    }
  } else if (["help", "--help", "-h"].includes(first)) {
    printStatusHelp();
    return args.length > 1 ? 2 : 0;
  } else {
    printStatusHelp();
    return 2;
  }
  if (scope === "client") {
    if (json) out(JSON.stringify(clientJson()));
    else {
      out(`version: ${HERDR_VERSION}`);
      out(`handler_version: ${HANDLER_VERSION}`);
      out(`channel: ${channel()}`);
      out(`protocol: ${PROTOCOL_VERSION}`);
      out(`endpoint_protocol_generation: ${ENDPOINT_PROTOCOL_GENERATION}`);
      out(`binary: ${process.argv[1] ?? "unknown"}`);
    }
    return 0;
  }
  const server = await readServer();
  if (scope === "server") {
    if (json) out(JSON.stringify(serverJson(server)));
    else printServerBody(server, "");
    return 0;
  }
  if (json) {
    out(JSON.stringify({ client: clientJson(), server: serverJson(server), update: { restart_needed: restartNeeded(server), server_binary_stale: binaryStale(server) } }));
    return 0;
  }
  out("client:");
  out(`  version: ${HERDR_VERSION}`);
  out(`  handler_version: ${HANDLER_VERSION}`);
  out(`  channel: ${channel()}`);
  out(`  protocol: ${PROTOCOL_VERSION}`);
  out(`  endpoint_protocol_generation: ${ENDPOINT_PROTOCOL_GENERATION}`);
  out("");
  out("server:");
  printServerBody(server, "  ");
  out("");
  out("update:");
  out(`  restart_needed: ${yesNo(restartNeeded(server))}`);
  out(`  server_binary_stale: ${yesNo(binaryStale(server))}`);
  return 0;
}
