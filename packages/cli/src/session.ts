import { readdirSync, rmSync, lstatSync, existsSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { apiSocketPathFor, configDir, DEFAULT_SESSION_NAME, sessionDataDir, socketToReach } from "@handler/shared";
import { err, out, toJsonLine } from "./common.js";
import { stopSocket } from "./server.js";

const MAX_NAME_LEN = 64;

export function validateSessionName(name: string): string | null {
  if (name.length === 0) return "session name cannot be empty";
  if (Buffer.byteLength(name) > MAX_NAME_LEN) return `session name cannot be longer than ${MAX_NAME_LEN} bytes`;
  if (name === "." || name === "..") return "session name cannot be . or ..";
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return "session name may only contain ASCII letters, numbers, '.', '_' and '-'";
  return null;
}

interface SessionInfo {
  name: string;
  default: boolean;
  running: boolean;
  connection_error?: string;
  socket_path: string;
  session_dir: string;
}

function probe(path: string): Promise<{ running: boolean; error: string | null }> {
  return new Promise((resolve) => {
    const socket = connect(socketToReach(path));
    socket.once("connect", () => {
      socket.end();
      resolve({ running: true, error: null });
    });
    socket.once("error", (e: NodeJS.ErrnoException) => resolve({ running: false, error: e.code === "ENOENT" || e.code === "ECONNREFUSED" ? null : e.message }));
  });
}

async function sessionInfo(name: string | null): Promise<SessionInfo> {
  const socketPath = apiSocketPathFor(name);
  const state = await probe(socketPath);
  const info: SessionInfo = { name: name ?? DEFAULT_SESSION_NAME, default: name === null, running: state.running, socket_path: socketPath, session_dir: sessionDataDir(name) };
  if (state.error !== null) info.connection_error = state.error;
  return info;
}

function sessionJson(info: SessionInfo): Record<string, unknown> {
  const out: Record<string, unknown> = { name: info.name, default: info.default, running: info.running };
  if (info.connection_error !== undefined) out.connection_error = info.connection_error;
  out.socket_path = info.socket_path;
  out.session_dir = info.session_dir;
  return out;
}

export async function listSessions(): Promise<SessionInfo[]> {
  const sessions = [await sessionInfo(null)];
  const dir = join(configDir(), "sessions");
  if (!existsSync(dir)) return sessions;
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name !== DEFAULT_SESSION_NAME && validateSessionName(e.name) === null)
    .map((e) => e.name)
    .sort();
  for (const name of names) sessions.push(await sessionInfo(name));
  return sessions;
}

function printSessionError(code: string, message: string): void {
  err(JSON.stringify({ error: { code, message } }));
}

function parseNameAndJson(args: string[], usage: string): { name: string; json: boolean } | number {
  let name: string | null = null;
  let json = false;
  let optionsEnded = false;
  for (const arg of args) {
    if (!optionsEnded && arg === "--") optionsEnded = true;
    else if (!optionsEnded && arg === "--json") json = true;
    else if (name === null && (optionsEnded || !arg.startsWith("-"))) name = arg;
    else {
      err(usage);
      return 2;
    }
  }
  if (name === null) {
    err(usage);
    return 2;
  }
  return { name, json };
}

function pad(text: string, width: number): string {
  const length = [...text].length;
  return length >= width ? text : text + " ".repeat(width - length);
}

export async function runSessionCommand(args: string[]): Promise<number> {
  const rest = args.slice(1);
  switch (args[0]) {
    case undefined:
      printSessionHelp();
      return 2;
    case "list": {
      const usage = "usage: handler session list [--json]";
      let json = false;
      if (rest.length === 1 && rest[0] === "--json") json = true;
      else if (rest.length !== 0) {
        err(usage);
        return 2;
      }
      const sessions = await listSessions();
      if (json) out(toJsonLine({ sessions: sessions.map(sessionJson) }));
      else {
        out(`${pad("name", 20)} ${pad("status", 8)} ${pad("directory", 48)} socket`);
        for (const s of sessions) {
          const status = s.connection_error !== undefined ? "unavailable" : s.running ? "running" : "stopped";
          out(`${pad(s.name, 20)} ${pad(status, 8)} ${pad(s.session_dir, 48)} ${s.socket_path}`);
          if (s.connection_error !== undefined) out(`  ${s.connection_error}`);
        }
      }
      return 0;
    }
    case "attach":
      err("usage: handler session attach <name>");
      return ["help", "--help", "-h"].includes(rest[0] ?? "") ? 0 : 2;
    case "stop": {
      const parsed = parseNameAndJson(rest, "usage: handler session stop <name> [--json]");
      if (typeof parsed === "number") return parsed;
      const target = parsed.name === DEFAULT_SESSION_NAME ? null : parsed.name;
      if (target !== null) {
        const invalid = validateSessionName(target);
        if (invalid !== null) {
          printSessionError("invalid_session_name", invalid);
          return 1;
        }
      }
      const socketPath = apiSocketPathFor(target);
      const clientPath = `${socketPath.slice(0, -".sock".length)}-client.sock`;
      const failure = await stopSocket(socketPath, [socketPath, clientPath], `session ${target ?? DEFAULT_SESSION_NAME}`);
      if (failure !== null) {
        printSessionError("session_stop_failed", failure);
        return 1;
      }
      const info = await sessionInfo(target);
      if (parsed.json) out(toJsonLine({ stopped: true, session: sessionJson(info) }));
      else out(`stopped session ${info.name}`);
      return 0;
    }
    case "delete": {
      const parsed = parseNameAndJson(rest, "usage: handler session delete <name> [--json]");
      if (typeof parsed === "number") return parsed;
      const name = parsed.name;
      const fail = (message: string) => {
        printSessionError("session_delete_failed", message);
        return 1;
      };
      if (name === DEFAULT_SESSION_NAME) return fail("deleting the default session is not supported");
      const invalid = validateSessionName(name);
      if (invalid !== null) return fail(invalid);
      const dir = join(configDir(), "sessions");
      const exact = existsSync(dir) && readdirSync(dir).includes(name);
      if (!exact) {
        let exists = false;
        try {
          lstatSync(join(dir, name));
          exists = true;
        } catch {
          exists = false;
        }
        if (exists) return fail(`session ${name} does not match an exact session name; use the spelling shown by \`handler session list\``);
      } else {
        if ((await probe(apiSocketPathFor(name))).running) return fail(`session ${name} is running; stop it before deleting`);
      }
      const info = await sessionInfo(name);
      if (exact) rmSync(join(dir, name), { recursive: true, force: true });
      if (parsed.json) out(toJsonLine({ deleted: true, session: sessionJson(info) }));
      else out(`deleted session ${info.name}`);
      return 0;
    }
    case "help":
    case "--help":
    case "-h":
      printSessionHelp();
      return 0;
    default:
      printSessionHelp();
      return 2;
  }
}

function printSessionHelp(): void {
  err("handler session commands:");
  err("  handler session list [--json]");
  err("  handler session attach <name>");
  err("  handler session stop <name> [--json]");
  err("  handler session delete <name> [--json]");
  err("  use 'default' as <name> to target the default session for stop");
}
