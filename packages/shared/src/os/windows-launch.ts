import { spawnSync } from "node:child_process";
import { quoteWindowsWord, windowsPowerShell } from "./windows-program.js";

const START_WAIT_MS = 30_000;
const START_DETACHED = [
  "const [entry, log] = process.argv.slice(1)",
  "const out = require('node:fs').openSync(log, 'a')",
  "require('node:child_process').spawn(process.execPath, [entry], { detached: true, stdio: ['ignore', out, out] }).unref()",
].join("; ");
const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$given = [Console]::In.ReadToEnd() | ConvertFrom-Json",
  "$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ EnvironmentVariables = [string[]]$given.env; ShowWindow = [uint16]0 }",
  "$made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $given.line; CurrentDirectory = $given.cwd; ProcessStartupInformation = $startup }",
  "if ($made.ReturnValue -ne 0) { throw \"Win32_Process.Create returned $($made.ReturnValue)\" }",
].join("; ");

export function outlivesLogout(env: NodeJS.ProcessEnv): boolean {
  return process.platform === "win32" && !!env.SSH_CONNECTION;
}

export function launchPastLogout(runtime: string, entry: string, env: NodeJS.ProcessEnv, cwd: string, log: string): void {
  const line = [runtime, "-e", START_DETACHED, entry, log].map(quoteWindowsWord).join(" ");
  const variables = Object.entries(env).flatMap(([key, value]) => (value === undefined ? [] : [`${key}=${value}`]));
  const input = JSON.stringify({ line, cwd, env: variables }).replace(/[\u0080-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const { status, stderr, error } = spawnSync(windowsPowerShell(env), ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], { input, encoding: "utf8", windowsHide: true, timeout: START_WAIT_MS });
  if (status !== 0) throw new Error(`could not start Handler outside this SSH session: ${error?.message ?? stderr.trim()}`);
}
