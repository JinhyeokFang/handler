import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { apiSocketPath, clientSocketPath, daemonEntryPath, nodeRuntime, readEnv, sessionDataDir, setEnv, socketToReach } from "@handler/shared";
import { err, out, printResponse, rawRequest, sendRequest, toJsonLine, type Json } from "./common.js";

const STOP_WAIT_MS = 15_000;

function isReachable(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(socketToReach(path));
    socket.once("connect", () => {
      socket.end();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

export async function stopSocket(socketPath: string, sockets: string[], label: string): Promise<string | null> {
  let response: Json;
  try {
    response = await rawRequest({ id: "cli:session:stop", method: "server.stop", params: {} }, socketPath);
  } catch (e) {
    return `${label} is not running or cannot be reached at ${socketPath}: ${(e as Error).message}`;
  }
  if (response.error !== undefined) return JSON.stringify(response.error);
  const deadline = Date.now() + STOP_WAIT_MS;
  while (Date.now() < deadline) {
    const reachable = [];
    for (const path of sockets) if (await isReachable(path)) reachable.push(path);
    if (reachable.length === 0) return null;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const reachable = [];
  for (const path of sockets) if (await isReachable(path)) reachable.push(path);
  return `${label} did not stop within ${STOP_WAIT_MS}ms; sockets are still reachable at ${reachable.join(", ")}`;
}

export async function runServerCommand(args: string[]): Promise<number | null> {
  const rest = args.slice(1);
  switch (args[0]) {
    case undefined:
      return null;
    case "stop": {
      if (rest.length > 0) {
        err("usage: handler server stop");
        return 2;
      }
      const failure = await stopSocket(apiSocketPath(), [apiSocketPath(), clientSocketPath()], "server");
      if (failure !== null) {
        err(failure);
        return 1;
      }
      return 0;
    }
    case "install":
    case "start":
    case "uninstall":
      return (await import("./service.js")).runServiceCommand(args);
    case "live-handoff": {
      const response = await rawRequest({ id: "cli:server:live-handoff", method: "server.live_handoff", params: {} });
      if (response.error !== undefined) {
        err(JSON.stringify(response));
        return 1;
      }
      err(`live handoff complete; server log: ${sessionDataDir()}/daemon.log`);
      return 0;
    }
    case "reload-config":
      if (rest.length > 0) {
        err("usage: handler server reload-config");
        return 2;
      }
      return printResponse(await sendRequest("cli:server:reload-config", "server.reload_config"));
    case "agent-manifests": {
      const json = parseJsonFlag(rest, "usage: handler server agent-manifests [--json]");
      if (json === null) return 2;
      const response = await sendRequest("cli:server:agent-manifests", "server.agent_manifests");
      if (json || response.error !== undefined) return printResponse(response);
      printManifestStatus(response);
      return 0;
    }
    case "update-agent-manifests": {
      const json = parseJsonFlag(rest, "usage: handler server update-agent-manifests [--json]");
      if (json === null) return 2;
      try {
        const update = (await import("@handler/daemon/agent/manifest-update")) as { updateAgentManifests: () => Promise<unknown> };
        await update.updateAgentManifests();
      } catch (e) {
        const message = (e as Error).message;
        if (json) return printResponse({ id: "cli:server:update-agent-manifests", error: { code: "agent_manifest_update_failed", message } });
        err(`failed to update agent detection manifests: ${message}`);
        return 1;
      }
      const reload = await sendRequest("cli:server:reload-agent-manifests", "server.reload_agent_manifests");
      const response = reload.error !== undefined ? reload : await sendRequest("cli:server:agent-manifests", "server.agent_manifests");
      if (json || response.error !== undefined) return printResponse(response);
      printManifestStatus(response);
      return 0;
    }
    case "reload-agent-manifests":
      if (rest.length > 0) {
        err("usage: handler server reload-agent-manifests");
        return 2;
      }
      return printResponse(await sendRequest("cli:server:reload-agent-manifests", "server.reload_agent_manifests"));
    case "help":
    case "--help":
    case "-h":
      printServerHelp();
      return 0;
    default:
      printServerHelp();
      return 2;
  }
}

function parseJsonFlag(args: string[], usage: string): boolean | null {
  if (args.length === 0) return false;
  if (args.length === 1 && args[0] === "--json") return true;
  err(usage);
  return null;
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + " ".repeat(width - [...text].length);
}

function printManifestStatus(response: Json): void {
  const result = response.result as Json;
  out(`last check: ${typeof result.last_check_unix === "number" ? result.last_check_unix : "never"}`);
  out(`result: ${typeof result.last_result === "string" ? result.last_result : "not checked"}`);
  out("");
  for (const manifest of (result.manifests as Json[] | undefined) ?? []) {
    const s = (key: string, fallback: string) => (typeof manifest[key] === "string" ? (manifest[key] as string) : fallback);
    const shadow = manifest.local_override_shadowing_remote === true;
    const marker = shadow ? "!" : typeof manifest.remote_update_error === "string" ? "x" : " ";
    out(`${marker} ${pad(s("agent", "-"), 9)} ${pad(s("source_kind", "-"), 14)} active ${pad(s("active_version", "-"), 14)} remote ${pad(s("cached_remote_version", "-"), 14)} ${s("remote_update_result", "not checked")}`);
    if (typeof manifest.remote_update_error === "string") out(`  ${manifest.remote_update_error}`);
    else if (shadow) out("  local override shadows cached remote rules");
    else if (typeof manifest.warning === "string") out(`  ${manifest.warning}`);
  }
}

export function runServerForeground(): Promise<number> {
  return new Promise((resolve) => {
    const runtime = nodeRuntime();
    const env: NodeJS.ProcessEnv = { ...process.env };
    setEnv(env, "BIN_PATH", readEnv("BIN_PATH") ?? process.argv[1]!);
    if (runtime.electronAsNode) env.ELECTRON_RUN_AS_NODE = "1";
    const child = spawn(runtime.command, [daemonEntryPath()], { stdio: "inherit", env });
    const forward = (signal: NodeJS.Signals) => child.kill(signal);
    process.on("SIGINT", forward);
    process.on("SIGTERM", forward);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

function printServerHelp(): void {
  err("handler server commands:");
  err("  handler server                run as headless server");
  err("  handler server start          start the server in the background and return");
  err("  handler server stop           stop the running server via the API socket");
  err("  handler server uninstall      remove a server installed with install.sh; settings and sessions stay");
  err("  handler server live-handoff   hand off live panes to a new local server");
  err("  handler server reload-config  reload config.toml in the running server");
  err("  handler server agent-manifests [--json]  show agent detection manifest status");
  err("  handler server update-agent-manifests [--json]  fetch and reload agent detection manifests");
  err("  handler server reload-agent-manifests  reload agent detection manifests in the running server");
}

export { toJsonLine };
