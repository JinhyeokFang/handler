import { win32 } from "node:path";
import { gitBash, os, powerShell, systemProgram, type Program, type ShellLookup } from "@handler/shared";

const PROMPT_REPORT = [
  "$global:__handlerPrompt = $function:prompt",
  "function global:prompt { $shown = & $global:__handlerPrompt; $at = $ExecutionContext.SessionState.Path.CurrentFileSystemLocation.ProviderPath; \"$([char]27)]9;9;$at$([char]7)$shown\" }",
].join("; ");
const CWD_REPORT = /^9;"?([^"]+?)"?$/;

const ON_THIS_COMPUTER = /^(?:[a-z]:\\|\\\\wsl(?:\.localhost|\$)\\)/i;
const KEEPS_EXIT_CODE = "\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }\nexit 0";
const GIT_BASH_REPORT = `printf '\\033]9;9;%s\\007' "$(pwd -W)"`;
const WSL_REPORT = `printf '\\033]9;9;%s\\007' "$(wslpath -w "$PWD")"`;

function shellKind(file: string): string {
  return win32.basename(file).toLowerCase().replace(/\.exe$/, "");
}

function chosenShell(name: string, lookup: ShellLookup): string | null {
  if (name === "") return powerShell(lookup) ?? [systemProgram("cmd.exe", lookup.env)].find(lookup.exists) ?? null;
  if (["bash", "git-bash"].includes(name.toLowerCase())) return gitBash(lookup);
  return lookup.find(name);
}

export function windowsShell(name: string, mode: "auto" | "login" | "non_login", lookup: ShellLookup): { file: string; args: string[] } {
  const file = chosenShell(name, lookup);
  if (!file) throw new Error(`shell ${JSON.stringify(name)} was not found`);
  const kind = shellKind(file);
  if (kind === "pwsh" || kind === "powershell") return { file, args: ["-NoLogo", "-NoExit", "-Command", PROMPT_REPORT] };
  if (kind === "bash") return { file, args: mode === "non_login" ? ["-i"] : ["--login", "-i"] };
  return { file, args: [] };
}

export function commandIn(file: string, text: string, env: NodeJS.ProcessEnv): Program {
  const kind = shellKind(file);
  const options = { windowsHide: true };
  if (kind === "pwsh" || kind === "powershell") return { file, args: ["-NoLogo", "-NonInteractive", "-Command", `[Console]::OutputEncoding = [Text.UTF8Encoding]::new()\n${text}${KEEPS_EXIT_CODE}`], options };
  if (["bash", "sh", "zsh", "fish"].includes(kind)) return { file, args: ["-lc", text], options };
  if (kind === "wsl") return { file, args: ["--", "sh", "-lc", text], options };
  return os.commandLine(text, { env });
}

export function reportedFolder(payload: string): string | null {
  const folder = win32.normalize(CWD_REPORT.exec(payload)?.[1] ?? "");
  return ON_THIS_COMPUTER.test(folder) ? folder : null;
}

export function folderReport(file: string, env: NodeJS.ProcessEnv): Record<string, string> {
  const kind = shellKind(file);
  if (kind === "bash") return { PROMPT_COMMAND: [GIT_BASH_REPORT, env.PROMPT_COMMAND].filter(Boolean).join("; ") };
  if (kind === "wsl") return { PROMPT_COMMAND: WSL_REPORT, WSLENV: [env.WSLENV, "PROMPT_COMMAND/u"].filter(Boolean).join(":") };
  return {};
}
