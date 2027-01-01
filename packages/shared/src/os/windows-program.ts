import { readFileSync, statSync } from "node:fs";
import { win32 } from "node:path";
import type { Program } from "./types.js";

const PROGRAM_ENDINGS = ".COM;.EXE;.BAT;.CMD";
const SHIM_MAX_BYTES = 16 * 1024;
const HIDDEN = { windowsHide: true };

export interface Files {
  exists(path: string): boolean;
  read(path: string): string;
}

export const disk: Files = {
  exists(path) {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  read: (path) => (statSync(path).size > SHIM_MAX_BYTES ? "" : readFileSync(path, "utf8")),
};

export function readWindowsEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) return env[name];
  const key = Object.keys(env).find((each) => each.toUpperCase() === name.toUpperCase());
  return key && env[key];
}

export function systemProgram(name: string, env: NodeJS.ProcessEnv = process.env): string {
  return win32.join(readWindowsEnv(env, "SystemRoot") || "C:\\Windows", "System32", name);
}

export function commandPrompt(env: NodeJS.ProcessEnv = process.env): string {
  return readWindowsEnv(env, "ComSpec") || systemProgram("cmd.exe", env);
}

export function windowsPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  return systemProgram("WindowsPowerShell\\v1.0\\powershell.exe", env);
}

export function findWindowsProgram(name: string, env: NodeJS.ProcessEnv, files: Files = disk): string | null {
  const endings = (readWindowsEnv(env, "PATHEXT") || PROGRAM_ENDINGS).split(";").filter(Boolean);
  const named = win32.extname(name) !== "" && [...endings, ".PS1"].some((ending) => name.toUpperCase().endsWith(ending.toUpperCase()));
  const names = named ? [name] : endings.map((ending) => `${name}${ending.toLowerCase()}`);
  const dirs = /[\\/]/.test(name)
    ? [""]
    : (readWindowsEnv(env, "PATH") ?? "").split(";").map((dir) => dir.replaceAll('"', "").trim()).filter((dir) => win32.isAbsolute(dir));
  for (const dir of dirs) {
    const found = names.map((file) => (dir ? win32.join(dir, file) : file)).find(files.exists);
    if (found) return found;
  }
  return null;
}

export function quoteWindowsWord(word: string): string {
  if (word !== "" && !/[\s"]/.test(word)) return word;
  return `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

function batchPath(path: string): string {
  if (/["%\r\n\0]/.test(path)) throw new Error(`cmd cannot run a batch file in this folder: ${path}`);
  return `"${path}"`;
}

export function batchWord(word: string): string {
  if (/["%!^&|<>\r\n\0]/.test(word)) throw new Error('a batch file cannot be given an argument with a line break or any of " % ! ^ & | < >, because cmd would read it as a command');
  return /^[\w@:.\/=+-]+$/.test(word) ? word : `"${word.replace(/\\+$/, "$&$&")}"`;
}

export function shimTarget(path: string, files: Files = disk): string | null {
  if (!/\.(cmd|bat)$/i.test(path) || !files.exists(path)) return null;
  const found = [...files.read(path).matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+\.(?:js|cjs|mjs|exe))"/gi)].map((match) => win32.join(win32.dirname(path), match[1]!));
  return found.filter((target) => win32.basename(target).toLowerCase() !== "node.exe" && files.exists(target)).at(-1) ?? null;
}

function promptLine(args: string[]): string[] | null {
  const at = args.findIndex((arg) => /^\/[ck]$/i.test(arg));
  if (at < 0) return null;
  const rest = args.slice(at + 1);
  return [...args.slice(0, at).filter((arg) => !/^\/s$/i.test(arg)), "/s", args[at]!, `"${rest.length === 1 ? rest[0] : rest.map(quoteWindowsWord).join(" ")}"`];
}

export function windowsProgram(file: string, args: string[], env: NodeJS.ProcessEnv, files: Files = disk): Program {
  const found = findWindowsProgram(file, env, files);
  if (!found) throw Object.assign(new Error(`${file} was not found`), { code: "ENOENT", syscall: `spawn ${file}`, path: file });
  const line = /^cmd(\.exe)?$/i.test(win32.basename(found)) ? promptLine(args) : null;
  if (line) return { file: found, args: line, options: { ...HIDDEN, windowsVerbatimArguments: true } };
  if (/\.ps1$/i.test(found)) return { file: windowsPowerShell(env), args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", found, ...args], options: HIDDEN };
  if (!/\.(cmd|bat)$/i.test(found)) return { file: found, args, options: HIDDEN };
  const target = shimTarget(found, files);
  if (target && /\.exe$/i.test(target)) return { file: target, args, options: HIDDEN };
  if (target) {
    const beside = win32.join(win32.dirname(found), "node.exe");
    const node = files.exists(beside) ? beside : findWindowsProgram("node", env, files);
    if (node) return { file: node, args: [target, ...args], options: HIDDEN };
  }
  const batch = [batchPath(found), ...args.map(batchWord)].join(" ");
  return { file: commandPrompt(env), args: ["/d", "/s", "/v:off", "/c", `"${batch}"`], options: { ...HIDDEN, windowsVerbatimArguments: true } };
}
