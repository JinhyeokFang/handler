import { spawn, spawnSync } from "node:child_process";
import { homedir, hostname } from "node:os";
import { adoptLoginShellEnvironment, apiSocketPath, envName, hasTool, os, readEnv, setEnv } from "@handler/shared";

let loginEnv: Record<string, string> | null = null;

export async function shellEnv(): Promise<Record<string, string>> {
  const adopted = await adoptLoginShellEnvironment(20_000);
  if (loginEnv) return loginEnv;
  const base: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) base[k] = v;
  if (!adopted && os.name !== "windows") {
    const shell = process.env.SHELL || "/bin/zsh";
    const found = spawnSync(shell, ["-lic", "env -0"], { encoding: "utf8", timeout: 5000, env: base });
    if (found.status === 0 && found.stdout) {
      for (const entry of found.stdout.split("\0")) {
        const eq = entry.indexOf("=");
        if (eq > 0) base[entry.slice(0, eq)] = entry.slice(eq + 1);
      }
    }
  }
  for (const key of Object.keys(base)) if (key.startsWith("HERDR_") || envName(key) !== null || key === "ELECTRON_RUN_AS_NODE") delete base[key];
  loginEnv = base;
  return base;
}

export function hostName(): string {
  return hostname();
}

export interface ActiveContext {
  workspace_id: string | null;
  tab_id: string | null;
  pane_id: string | null;
  pane_cwd: string | null;
}

export async function commandEnv(active: ActiveContext): Promise<Record<string, string>> {
  const env = { ...(await shellEnv()) };
  setEnv(env, "SOCKET_PATH", apiSocketPath());
  const command = readEnv("BIN_PATH");
  if (command) setEnv(env, "BIN_PATH", command);
  if (active.workspace_id) setEnv(env, "ACTIVE_WORKSPACE_ID", active.workspace_id);
  if (active.tab_id) setEnv(env, "ACTIVE_TAB_ID", active.tab_id);
  if (active.pane_id) setEnv(env, "ACTIVE_PANE_ID", active.pane_id);
  if (active.pane_cwd) setEnv(env, "ACTIVE_PANE_CWD", active.pane_cwd);
  return env;
}

export async function runShellDetached(command: string, active: ActiveContext): Promise<void> {
  const env = await commandEnv(active);
  const { file, args, options } = os.commandLine(command, { login: true, env });
  const child = spawn(file, args, {
    ...options,
    cwd: active.pane_cwd ?? homedir(),
    env,
    detached: true,
    stdio: "ignore",
  });
  child.on("error", () => {});
  child.unref();
}

const MAX_STATUS_TEXT_CHARS = 4096;

function stripControlSequences(value: string): string {
  return value
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\x1b[P_^X][^\x1b]*\x1b\\/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[ -/]*[0-~]/g, "");
}

const FORMAT_CONTROL = /[­؀-؅؜۝܏࢐-࢑࣢឴-឵᠎​-‏‪-‮⁠-⁯﻿￹-￻]/gu;

export function sanitizeStatusText(value: string): string | null {
  const text = [...value.trim().replace(/[\x00-\x1f\x7f-\x9f]/g, "").replace(FORMAT_CONTROL, "")].slice(0, MAX_STATUS_TEXT_CHARS).join("");
  return text ? text : null;
}

function plainLine(line: string): string | null {
  return sanitizeStatusText(stripControlSequences(line.replace(/\r$/, "")));
}

export function lastLine(text: string): string | null {
  return plainLine(text.split("\n").findLast((line) => line.length > 0)?.slice(0, 4096) ?? "");
}

export async function runClaudeCommand(command: string, timeoutSeconds: number, active: ActiveContext, input = ""): Promise<string | null> {
  const env = await commandEnv(active);
  const { file, args, options } = os.claudeCommand(command, env);
  return new Promise((resolve) => {
    const child = spawn(file, args, { ...options, cwd: active.pane_cwd ?? homedir(), env, detached: os.name !== "windows", stdio: ["pipe", "pipe", "ignore"] });
    const printed: Buffer[] = [];
    const finish = (text: string | null) => {
      clearTimeout(timer);
      resolve(text);
    };
    const timer = setTimeout(() => {
      if (child.pid) os.stopTree(child.pid, "SIGKILL");
      finish(null);
    }, timeoutSeconds * 1000);
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
    child.stdout.on("data", (chunk: Buffer) => printed.push(chunk));
    child.on("error", () => finish(null));
    child.on("close", () => finish(Buffer.concat(printed).toString("utf8")));
  });
}

export async function runStatusCommand(command: string, timeoutSeconds: number, active: ActiveContext, input = ""): Promise<string | null> {
  const env = await commandEnv(active);
  const { file, args, options } = os.commandLine(command, { login: true, env });
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      ...options,
      cwd: active.pane_cwd ?? homedir(),
      env,
      detached: os.name !== "windows",
      stdio: ["pipe", "pipe", "ignore"],
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
    let lastLine = "";
    let current = "";
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      if (child.pid) os.stopTree(child.pid, "SIGKILL");
      finish(null);
    }, timeoutSeconds * 1000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      const parts = (current + chunk).split("\n");
      current = parts.pop() ?? "";
      for (const part of parts) if (part.length > 0) lastLine = part.slice(0, 4096);
    });
    child.on("error", () => finish(null));
    child.on("close", () => finish(plainLine(current.length > 0 ? current : lastLine)));
  });
}

export interface GitInfo {
  branch: string | null;
  ahead: number;
  behind: number;
  repo_root: string | null;
}

const GIT_INFO_REUSE_MS = 2000;
const gitInfos = new Map<string, { at: number; info: Promise<GitInfo | null> }>();

export function gitInfo(cwd: string): Promise<GitInfo | null> {
  const now = Date.now();
  for (const [key, entry] of gitInfos) if (now - entry.at > GIT_INFO_REUSE_MS) gitInfos.delete(key);
  const known = gitInfos.get(cwd);
  if (known) return known.info;
  const info = readGitInfo(cwd);
  gitInfos.set(cwd, { at: now, info });
  return info;
}

export function parseGitInfo(out: string): GitInfo {
  let branch: string | null = null;
  let ahead = 0;
  let behind = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("# branch.head ")) {
      const head = line.slice("# branch.head ".length).trim();
      branch = head === "(detached)" ? null : head;
    } else if (line.startsWith("# branch.ab ")) {
      const m = line.match(/\+(\d+) -(\d+)/);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    }
  }
  return { branch, ahead, behind, repo_root: null };
}

async function readGitInfo(cwd: string): Promise<GitInfo | null> {
  const env = { ...(await shellEnv()), GIT_OPTIONAL_LOCKS: "0" };
  if (!hasTool("git", env)) return null;
  return new Promise((resolve) => {
    const child = spawn("git", ["-C", cwd, "status", "--porcelain=v2", "--branch", "--untracked-files=no", "--ignore-submodules", "--", ":(top,literal).git"], {
      env,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let out = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve(null);
      resolve(parseGitInfo(out));
    });
  });
}
