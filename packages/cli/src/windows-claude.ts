import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { os, tr } from "@handler/shared";

const WITHOUT_PANE = new Set(["mcp", "config", "doctor", "update", "upgrade", "install", "plugin", "plugins", "setup-token", "migrate-installer", "auth", "api", "agents", "remote-control", "rc"]);
const ANSWERS_ONCE = new Set(["-p", "--print", "-v", "--version", "-h", "--help"]);

export function opensPane(args: string[], terminal: boolean, pane: string | undefined): boolean {
  return terminal && !!pane && !WITHOUT_PANE.has(args[0] ?? "") && !args.some((arg) => ANSWERS_ONCE.has(arg));
}

function holdsOwnClaude(dir: string): boolean {
  try {
    return readFileSync(join(dir, "claude.cmd"), "utf8").includes("agent ui-claude");
  } catch {
    return false;
  }
}

export function withoutOwnClaude(path: string): string {
  return path.split(delimiter).filter((dir) => dir !== "" && !holdsOwnClaude(dir)).join(delimiter);
}

export function runRealClaude(args: string[]): number {
  const env = { ...process.env, PATH: withoutOwnClaude([process.env.PATH ?? "", join(homedir(), ".local", "bin")].join(delimiter)) };
  if (os.findProgram("claude", env) === null) {
    console.error(tr("agent.claude_missing"));
    return 127;
  }
  const { file, args: given, options } = os.program("claude", args, env);
  const { status, error } = spawnSync(file, given, { ...options, windowsHide: false, stdio: "inherit" });
  if (error) console.error(error.message);
  return status ?? 1;
}
