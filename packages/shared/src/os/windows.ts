import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { win32 } from "node:path";
import type { Os } from "./types.js";
import { claudeCommand } from "./windows-shell.js";
import { commandPrompt, findWindowsProgram, readWindowsEnv, systemProgram, windowsProgram } from "./windows-program.js";

const PIPE_ROOT = "\\\\.\\pipe\\";
const PIPE_NAME_MAX = 256;
const SSH_NEEDS = new Set(
  "ALLUSERSPROFILE APPDATA COMPUTERNAME COMSPEC HOME HOMEDRIVE HOMEPATH LANG LOCALAPPDATA PATH PATHEXT PROGRAMDATA SSH_AUTH_SOCK SYSTEMDRIVE SYSTEMROOT TEMP TMP USERDOMAIN USERNAME USERPROFILE WINDIR".split(" "),
);

export function pipeName(path: string): string {
  const full = win32.resolve(path);
  const name = `${PIPE_ROOT}${full}`;
  return name.length <= PIPE_NAME_MAX ? name : `${PIPE_ROOT}handler-${createHash("sha256").update(full.toLowerCase()).digest("hex").slice(0, 40)}`;
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function pipeInUse(path: string): string {
  let owner = 0;
  try {
    owner = Number(readFileSync(path, "utf8"));
  } catch {
    owner = 0;
  }
  return owner > 0 && running(owner) ? pipeName(path) : `${PIPE_ROOT}handler-none-${randomUUID()}`;
}

export const NOT_FROM_WORKING_FOLDER = "NoDefaultCurrentDirectoryInExePath";

export function onePath(env: NodeJS.ProcessEnv): void {
  const key = Object.keys(env).find((each) => each !== "PATH" && each.toUpperCase() === "PATH");
  if (!key) return;
  const value = readWindowsEnv(env, "PATH");
  delete env[key];
  env.PATH = value;
}

export const windows: Os = {
  name: "windows",
  commandFile: "handler.cmd",
  program: (file, args = [], env = process.env) => windowsProgram(file, args, env),
  commandLine: (text, options) => ({ file: commandPrompt(options?.env), args: ["/d", "/s", "/c", `"${text}"`], options: { windowsHide: true, windowsVerbatimArguments: true } }),
  claudeCommand: (text, env = process.env) => claudeCommand(text, env),
  commandArgv: (text) => [commandPrompt(), "/d", "/c", text],
  opener: (url, env) => ({ file: systemProgram("rundll32.exe", env), args: ["url.dll,FileProtocolHandler", url], options: { windowsHide: true } }),
  findProgram: (name, env = process.env) => findWindowsProgram(name, env),
  socketAddress: pipeName,
  socketInUse: pipeInUse,
  ssh: {
    sharesOneConnection: false,
    settings: (env = process.env) => [win32.join(homedir(), ".ssh", "config"), win32.join(readWindowsEnv(env, "ProgramData") || "C:\\ProgramData", "ssh", "ssh_config")].map((path) => path.replaceAll("\\", "/")),
    needs: (name) => SSH_NEEDS.has(name.toUpperCase()) || name.toUpperCase() === NOT_FROM_WORKING_FOLDER.toUpperCase(),
  },
  treeAlive: running,
  stopTree(pid) {
    if (!running(pid)) return false;
    execFile(systemProgram("taskkill.exe"), ["/T", "/F", "/PID", String(pid)], { windowsHide: true }, () => undefined);
    return true;
  },
};
