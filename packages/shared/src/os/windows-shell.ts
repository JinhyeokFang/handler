import { win32 } from "node:path";
import type { Program } from "./types.js";
import { disk, findWindowsProgram, readWindowsEnv, windowsPowerShell } from "./windows-program.js";

const IN_UTF8 = "[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new()";

export interface ShellLookup {
  find(name: string): string | null;
  exists(path: string): boolean;
  env: NodeJS.ProcessEnv;
}

export function gitBash({ find, exists, env }: ShellLookup): string | null {
  const git = find("git");
  const programs = readWindowsEnv(env, "ProgramFiles");
  const own = readWindowsEnv(env, "LOCALAPPDATA");
  const roots = [git && win32.dirname(win32.dirname(git)), programs && win32.join(programs, "Git"), own && win32.join(own, "Programs", "Git")];
  return roots.filter((root): root is string => !!root).map((root) => win32.join(root, "bin", "bash.exe")).find(exists) ?? null;
}

export function powerShell({ find, exists, env }: ShellLookup): string | null {
  return find("pwsh") ?? [windowsPowerShell(env)].find(exists) ?? null;
}

export function claudeCommand(text: string, env: NodeJS.ProcessEnv, lookup: ShellLookup = { find: (name) => findWindowsProgram(name, env), exists: disk.exists, env }): Program {
  const options = { windowsHide: true };
  const bash = gitBash(lookup);
  if (bash) return { file: bash, args: ["-lc", text], options };
  return { file: powerShell(lookup) ?? windowsPowerShell(env), args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `${IN_UTF8}\n${text}`], options };
}
