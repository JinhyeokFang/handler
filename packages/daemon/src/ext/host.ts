import { execFile } from "node:child_process";
import { hasTool, missingTool } from "@handler/shared";
import { ApiFailure } from "../state.js";
import type { PaneTalk } from "./pane-talk.js";

export interface ExtAgentSession {
  kind: "id" | "path";
  value: string;
}

export interface ExtPane {
  cwd: string;
  shellPid: number | null;
  agentPid: number | null;
  agent: string | null;
  agentSession: ExtAgentSession | null;
}

export interface ExtPaneActivity {
  moved_at: number | null;
  status_at: number | null;
  request: { tool: string; text: string; reason?: string } | null;
}

export interface ExtHost {
  pane(paneId: string): ExtPane | null;
  paneActivity(): Record<string, ExtPaneActivity>;
  sessionPanes(): Map<string, string>;
  talk(paneId: string): PaneTalk | null;
}

export type Params = Record<string, unknown>;

export function str(params: Params, key: string): string {
  const value = params[key];
  if (typeof value !== "string" || value.length === 0) throw new ApiFailure("invalid_params", `missing ${key}`);
  return value;
}

export function optStr(params: Params, key: string): string | null {
  const value = params[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function optNum(params: Params, key: string): number | null {
  const value = params[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(file: string, args: string[], options: { cwd?: string; input?: string; timeoutMs?: number; maxBuffer?: number; env?: Record<string, string> } = {}): Promise<RunResult> {
  if (!hasTool(file, options.env ? { ...process.env, ...options.env } : process.env)) return Promise.resolve({ code: 127, stdout: "", stderr: missingTool(file) });
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      { cwd: options.cwd, timeout: options.timeoutMs ?? 15000, maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024, encoding: "utf8", env: options.env ? { ...process.env, ...options.env } : process.env },
      (error, stdout, stderr) => {
        const raw = (error as { code?: unknown } | null)?.code;
        const code = !error ? 0 : typeof raw === "number" ? raw : raw === "ENOENT" ? 127 : 1;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
    if (options.input !== undefined) child.stdin?.end(options.input);
  });
}
