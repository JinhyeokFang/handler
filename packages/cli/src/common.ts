import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PROTOCOL_VERSION, apiSocketPath, apiSocketPathFor, activeSessionName, LineReader, readEnv, socketToReach } from "@handler/shared";

export type Json = Record<string, unknown>;

export class CliIoError extends Error {
  constructor(
    message: string,
    readonly kind = "Other",
  ) {
    super(message);
  }
}

export class ReportedError extends Error {
  constructor(
    readonly response: Json | null,
    reason = "reported",
  ) {
    super(reason);
  }
}

export function out(text: string): void {
  process.stdout.write(`${text}\n`);
}

export function outRaw(text: string): void {
  process.stdout.write(text);
}

export function err(text: string): void {
  process.stderr.write(`${text}\n`);
}

const OS_ERRORS: Record<string, string> = {
  ENOENT: "No such file or directory (os error 2)",
  EACCES: "Permission denied (os error 13)",
  EISDIR: "Is a directory (os error 21)",
  ECONNREFUSED: "Connection refused (os error 61)",
};

export function osError(error: NodeJS.ErrnoException): string {
  return OS_ERRORS[error.code ?? ""] ?? error.message;
}

export function rustDebugString(value: string): string {
  let escaped = "";
  for (const ch of value) {
    if (ch === '"') escaped += '\\"';
    else if (ch === "\\") escaped += "\\\\";
    else if (ch === "\n") escaped += "\\n";
    else if (ch === "\r") escaped += "\\r";
    else if (ch === "\t") escaped += "\\t";
    else escaped += ch;
  }
  return `"${escaped}"`;
}

export function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const sorted: Json = {};
    for (const key of Object.keys(value as Json).sort()) sorted[key] = sortKeys((value as Json)[key]);
    return sorted;
  }
  return value;
}

export function toJsonLine(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

export function assetPath(name: string): string {
  return fileURLToPath(new URL(`../assets/${name}`, import.meta.url));
}

export function readAsset(name: string): string {
  return readFileSync(assetPath(name), "utf8");
}

export function socketPath(): string {
  return apiSocketPath();
}

export function serverNotRunningResponse(requestId: string, path: string): Json {
  const session = activeSessionName();
  const sessionSocket = apiSocketPathFor(session);
  const attach = path === sessionSocket && session ? `handler session attach ${session}` : "handler";
  return {
    id: requestId,
    error: { code: "server_not_running", message: `no Handler server is running at ${path}; run \`${attach}\` to start or attach it` },
  };
}

function isNotRunning(error: NodeJS.ErrnoException): boolean {
  return error.code === "ENOENT" || error.code === "ECONNREFUSED";
}

export function rawRequest(request: Json, path = socketPath()): Promise<Json> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketToReach(path));
    let settled = false;
    const reader = new LineReader((line) => {
      if (settled) return;
      settled = true;
      socket.end();
      resolve(JSON.parse(line) as Json);
    });
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk) => reader.push(chunk));
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      if (isNotRunning(error)) reject(new ReportedError(serverNotRunningResponse(String(request.id), path), osError(error)));
      else reject(new CliIoError(error.message));
    });
    socket.on("close", () => {
      if (settled) return;
      settled = true;
      reject(new CliIoError("connection closed before response"));
    });
  });
}

export async function ensureProtocolCompatible(requestId: string): Promise<void> {
  const pong = await rawRequest({ id: "cli:status:ping", method: "ping", params: {} }).catch((e: unknown) => {
    if (e instanceof ReportedError && e.response) throw new ReportedError({ ...e.response, id: requestId }, e.message);
    throw e;
  });
  const result = pong.result as Json | undefined;
  const protocol = typeof result?.protocol === "number" ? result.protocol : null;
  if (protocol === null) throw new CliIoError("server ping did not include a protocol version");
  if (protocol === PROTOCOL_VERSION) return;
  const message =
    PROTOCOL_VERSION > protocol
      ? `client protocol ${PROTOCOL_VERSION} is newer than server protocol ${protocol}; restart the Handler server before using this command. Run \`handler server stop\`, then \`handler\`. Stopping the server exits its pane processes.`
      : `client protocol ${PROTOCOL_VERSION} is older than server protocol ${protocol}; upgrade the Handler client before using this command`;
  err(JSON.stringify({ id: requestId, error: { code: "protocol_mismatch", message } }));
  throw new ReportedError(null);
}

export async function sendRequest(id: string, method: string, params: Json = {}): Promise<Json> {
  await ensureProtocolCompatible(id);
  return rawRequest({ id, method, params });
}

export function printResponse(response: Json): number {
  if (response.error !== undefined) {
    err(toJsonLine(response));
    return 1;
  }
  out(toJsonLine(response));
  return 0;
}

export async function printMethodResponse(id: string, method: string, params: Json = {}): Promise<number> {
  return printResponse(await sendRequest(id, method, params));
}

export async function sendOkRequest(method: string, params: Json): Promise<number> {
  const response = await sendRequest("cli:request", method, params);
  if (response.error !== undefined) {
    err(toJsonLine(response));
    return 1;
  }
  return 0;
}

export function printReadResponse(response: Json): number {
  if (response.error !== undefined) {
    err(toJsonLine(response));
    return 1;
  }
  const text = ((response.result as Json | undefined)?.read as Json | undefined)?.text;
  if (typeof text === "string") outRaw(text);
  return 0;
}

export function parseEnvAssignment(raw: string): [string, string] {
  const eq = raw.indexOf("=");
  if (eq < 0) throw new UsageMessage("env must use KEY=VALUE");
  const key = raw.slice(0, eq);
  const value = raw.slice(eq + 1);
  if (key.length === 0) throw new UsageMessage("env key must not be empty");
  if (key.includes("\0") || value.includes("\0")) throw new UsageMessage("env must not contain NUL bytes");
  return [key, value];
}

export function parseTokenAssignment(raw: string): [string, string] {
  const eq = raw.indexOf("=");
  if (eq < 0) throw new UsageMessage("token must use NAME=VALUE");
  const key = raw.slice(0, eq);
  if (key.length === 0) throw new UsageMessage("token name must not be empty");
  return [key, raw.slice(eq + 1)];
}

export class UsageMessage extends Error {}

export function parseU32Flag(flag: string, value: string): number {
  if (!/^\+?\d+$/.test(value) || Number(value) > 0xffffffff) throw new CliIoError(`invalid value for ${flag}: ${value}`);
  return Number(value);
}

export function parseU64Flag(flag: string, value: string): number {
  if (!/^\+?\d+$/.test(value) || BigInt(value.replace("+", "")) > 18446744073709551615n) throw new CliIoError(`invalid value for ${flag}: ${value}`);
  return Number(value);
}

export function parseSplitDirection(value: string): "right" | "down" {
  if (value === "right" || value === "down") return value;
  throw new CliIoError(`invalid split direction: ${value}`);
}

export function parseReadSource(value: string): string {
  switch (value) {
    case "visible":
      return "visible";
    case "recent":
      return "recent";
    case "recent-unwrapped":
    case "recent_unwrapped":
      return "recent_unwrapped";
    case "detection":
      return "detection";
  }
  throw new CliIoError(`invalid read source: ${value}`);
}

export function parseReadFormat(value: string): string {
  if (value === "text" || value === "ansi") return value;
  throw new CliIoError(`invalid read format: ${value}`);
}

export function parseAgentStatus(value: string): string {
  if (["idle", "working", "blocked", "done", "unknown"].includes(value)) return value;
  throw new CliIoError(`invalid agent status: ${value} (expected idle, working, blocked, done, or unknown)`);
}

export function parsePaneAgentState(value: string): string {
  if (["idle", "working", "blocked", "unknown"].includes(value)) return value;
  throw new CliIoError(`invalid pane agent state: ${value} (expected idle, working, blocked, or unknown)`);
}

export function expandEqualsArgs(args: string[], valueOptions: string[]): string[] {
  const expanded: string[] = [];
  for (const arg of args) {
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq > 0 && valueOptions.includes(arg.slice(0, eq))) {
      expanded.push(arg.slice(0, eq), arg.slice(eq + 1));
    } else expanded.push(arg);
  }
  return expanded;
}

export function currentPaneId(): string | null {
  const value = readEnv("PANE_ID");
  return value && value.length > 0 ? value : null;
}

function cellWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    width += (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x1f300 && code <= 0x1faff) ? 2 : 1;
  }
  return width;
}

export function renderTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, column) => Math.max(cellWidth(header), ...rows.map((row) => cellWidth(row[column] ?? ""))));
  const line = (cells: string[]) =>
    cells
      .map((cell, column) => (column === cells.length - 1 ? cell : cell + " ".repeat(widths[column]! - cellWidth(cell))))
      .join("  ")
      .trimEnd();
  return [line(headers), ...rows.map(line)].join("\n");
}

export function shortenHome(path: string | null | undefined): string {
  if (!path) return "";
  const home = homedir();
  return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

export function parseFormatFlag(args: string[], usage: string): { format: "json" | "table"; rest: string[] } | null {
  let format: "json" | "table" = "json";
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const value = arg === "--format" ? args[++i] : arg.startsWith("--format=") ? arg.slice("--format=".length) : null;
    if (value === null) {
      rest.push(arg);
      continue;
    }
    if (value !== "json" && value !== "table") {
      err(usage);
      return null;
    }
    format = value;
  }
  return { format, rest };
}
