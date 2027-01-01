import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { os, type HandlerConfig, type Program } from "@handler/shared";
import { commandIn, windowsShell } from "./windows/shell.js";
import type { PaneChrome } from "./layout.js";
import { options } from "./options.js";

export interface TerminalConfig {
  defaultShell: string;
  shellMode: "auto" | "login" | "non_login";
  newCwd: string;
  scrollbackLimitBytes: number;
  headlessCols: number;
  headlessRows: number;
  chrome: PaneChrome;
  kittyGraphics: boolean;
  sharedMemoryImages: boolean;
}

export const DEFAULT_TERMINAL_CONFIG: TerminalConfig = {
  defaultShell: "",
  shellMode: "auto",
  newCwd: "follow",
  scrollbackLimitBytes: 10_000_000,
  headlessCols: 120,
  headlessRows: 40,
  chrome: { borders: "auto", outerBorders: true, gaps: true, scrollbars: true },
  kittyGraphics: true,
  sharedMemoryImages: process.platform === "linux",
};

export function terminalConfigFrom(config: HandlerConfig): TerminalConfig {
  return {
    defaultShell: config.terminal.default_shell,
    shellMode: config.terminal.shell_mode,
    newCwd: config.terminal.new_cwd,
    scrollbackLimitBytes: config.advanced.scrollback_limit_bytes,
    headlessCols: config.server.headless_cols,
    headlessRows: config.server.headless_rows,
    chrome: { borders: config.ui.pane_borders, outerBorders: config.ui.pane_outer_borders, gaps: config.ui.pane_gaps, scrollbars: config.ui.pane_scrollbars },
    kittyGraphics: config.terminal.kitty_graphics ?? config.experimental.kitty_graphics ?? true,
    sharedMemoryImages: process.platform === "linux" || config.terminal.shared_memory_images,
  };
}

export function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function windowsShellFor(config: Pick<TerminalConfig, "defaultShell" | "shellMode">, env: NodeJS.ProcessEnv = process.env): { file: string; args: string[] } {
  return windowsShell(config.defaultShell.trim(), config.shellMode, { find: (name) => os.findProgram(name, env), exists: isExecutableFile, env });
}

export function shellLine(command: string, env: NodeJS.ProcessEnv = process.env): Program {
  if (os.name === "windows") return commandIn(windowsShellFor(terminalConfigFrom(options()), env).file, command, env);
  return { file: ["/bin/zsh", "/bin/bash"].find(isExecutableFile) ?? "/bin/sh", args: ["-lc", command], options: {} };
}

export function shellCommand(
  config: Pick<TerminalConfig, "defaultShell" | "shellMode">,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): { file: string; args: string[] } {
  if (platform === "win32") return windowsShellFor(config, env);
  const shell = config.defaultShell.trim() || env.SHELL || "/bin/sh";
  const login = config.shellMode === "login" || (config.shellMode === "auto" && platform === "darwin");
  const found = shell.includes("/") ? [shell] : (env.PATH ?? "").split(":").filter((dir) => dir.length > 0).map((dir) => join(dir, shell));
  const file = found.find(isExecutableFile);
  if (!file) throw new Error(`${login ? "login shell" : "shell"} ${JSON.stringify(shell)} is not executable`);
  const first = basename(file) === "fish" ? ["-C", "set -gx PATH $HANDLER_SHELL_BIN $PATH"] : [];
  return { file, args: login ? ["-l", ...first] : first };
}

export function newTerminalCwd(policy: string, follow: string | null, home: string = process.env.HOME || homedir()): string {
  if (policy === "follow") return follow ?? home;
  if (policy === "home") return home;
  if (policy === "current") return process.cwd();
  if (policy === "~") return home;
  return policy.startsWith("~/") ? join(home, policy.slice(2)) : policy;
}
