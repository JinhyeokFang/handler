import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { os } from "@handler/shared";
import { isNewer } from "@handler/shared/release";
import { addToShells, removeFromShells } from "./shell-path.js";
import { appFile, buildName, dropOldVersions, installBase, pointTo } from "./place.js";

const UNINSTALL_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Handler";
const USER_PATH = `
$ErrorActionPreference = 'Stop'
$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
$old = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
$kept = @($old -split ';' | Where-Object { $_ -and $_ -ne $env:HANDLER_COMMAND_DIR })
if ($env:HANDLER_PATH_CHANGE -eq 'add') { $kept += $env:HANDLER_COMMAND_DIR }
$key.SetValue('Path', ($kept -join ';'), 'ExpandString')
$key.Close()
[Environment]::SetEnvironmentVariable('HANDLER_PATH_CHANGED', $null, 'User')
`;
const SHORTCUT = `
$ErrorActionPreference = 'Stop'
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($env:HANDLER_LINK)
$link.TargetPath = $env:HANDLER_TARGET
$link.WorkingDirectory = $env:USERPROFILE
$link.Save()
`;
const END_RUNNING = `
$folders = @('current', 'versions') | ForEach-Object { Join-Path $env:HANDLER_BASE "$_\\" }
Get-Process | Where-Object { $path = $_.Path; $path -and $_.Id -ne [int]$env:HANDLER_SELF -and ($folders | Where-Object { $path.StartsWith($_, 'OrdinalIgnoreCase') }) } | Stop-Process -Force -ErrorAction SilentlyContinue
`;

const base = installBase();
const current = join(base, "current");
const bin = join(current, "resources", "bin");
const command = join(current, "resources", "command");

function powershell(script: string, env: Record<string, string>): void {
  execFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`$ProgressPreference = 'SilentlyContinue'\n${script}`, "utf16le").toString("base64")], { env: { ...process.env, ...env }, stdio: "inherit", windowsHide: true });
}

const startMenuLink = () => join(process.env.APPDATA!, "Microsoft", "Windows", "Start Menu", "Programs", "Handler.lnk");
const dataHome = () => process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
const desktopFile = () => join(dataHome(), "applications", "handler.desktop");
const iconFile = () => join(dataHome(), "icons", "hicolor", "512x512", "apps", "handler.png");
const commandLink = () => join(homedir(), ".local", "bin", "handler");

function listInWindows(folder: string): void {
  const { version } = JSON.parse(readFileSync(join(folder, "resources", "app", "build.json"), "utf8")) as { version: string };
  powershell(SHORTCUT, { HANDLER_LINK: startMenuLink(), HANDLER_TARGET: join(current, appFile) });
  powershell(USER_PATH, { HANDLER_COMMAND_DIR: command, HANDLER_PATH_CHANGE: "add" });
  const uninstaller = join(base, "Uninstall Handler.exe");
  const values: [string, string, string][] = [
    ["DisplayName", "REG_SZ", "Handler"],
    ["DisplayVersion", "REG_SZ", version],
    ["DisplayIcon", "REG_SZ", join(current, appFile)],
    ["Publisher", "REG_SZ", "Handler contributors"],
    ["InstallLocation", "REG_SZ", base],
    ["UninstallString", "REG_SZ", `"${uninstaller}"`],
    ["QuietUninstallString", "REG_SZ", `"${uninstaller}" /S`],
    ["NoModify", "REG_DWORD", "1"],
    ["NoRepair", "REG_DWORD", "1"],
  ];
  for (const [name, type, value] of values) execFileSync("reg.exe", ["add", UNINSTALL_KEY, "/v", name, "/t", type, "/d", value, "/f"], { stdio: "ignore", windowsHide: true });
}

function listInLinux(folder: string): void {
  mkdirSync(dirname(desktopFile()), { recursive: true });
  mkdirSync(dirname(iconFile()), { recursive: true });
  cpSync(join(folder, "resources", "app", "assets", "icon.png"), iconFile());
  const entry = readFileSync(join(folder, "resources", "handler.desktop"), "utf8");
  writeFileSync(desktopFile(), entry.replace(/^Exec=.*$/m, `Exec="${join(current, "handler-start")}"`));
  const link = commandLink();
  const found = lstatSync(link, { throwIfNoEntry: false });
  if (found && !(found.isSymbolicLink() && readlinkSync(link).startsWith(`${base}/`))) return void console.error(`${link} already exists, so the handler command was not put there. It is at ${join(bin, "handler")}`);
  mkdirSync(dirname(link), { recursive: true });
  rmSync(link, { force: true });
  symlinkSync(join(bin, "handler"), link);
  for (const file of addToShells(homedir())) console.error(`Added ~/.local/bin to PATH in ${file}, so new terminals find the handler command.`);
}

function install(from: string): void {
  const folder = join(base, "versions", buildName(from));
  if (from !== folder && !existsSync(join(folder, appFile))) {
    const copying = `${folder}.copying`;
    rmSync(copying, { recursive: true, force: true });
    mkdirSync(dirname(folder), { recursive: true });
    cpSync(from, copying, { recursive: true, verbatimSymlinks: true });
    renameSync(copying, folder);
  }
  pointTo(current, folder);
  if (os.name === "windows") listInWindows(folder);
  else listInLinux(folder);
  dropOldVersions(current);
}

function newerIsThere(from: string): boolean {
  if (!existsSync(join(current, appFile))) return false;
  const version = (folder: string) => buildName(folder).replace(/-[^-]*$/, "");
  return isNewer(version(current), version(from));
}

function start(args: string[]): void {
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  spawnSync(process.execPath, [join(current, "resources", "app", "dist", "cli.js"), "update", "--handoff"], { stdio: "ignore", env: { ...process.env, HANDLER_APP_BUNDLE: current }, windowsHide: true });
  spawn(join(current, os.name === "windows" ? appFile : "handler-start"), args, { detached: true, stdio: "ignore", env, cwd: homedir() }).unref();
}

function endRunning(): void {
  if (os.name === "windows") return powershell(END_RUNNING, { HANDLER_BASE: base, HANDLER_SELF: String(process.pid) });
  const listed = spawnSync("ps", ["-eo", "pid="], { encoding: "utf8" }).stdout.split("\n").map(Number).filter((pid) => pid > 0 && pid !== process.pid);
  for (const pid of listed) {
    try {
      if (readlinkSync(`/proc/${pid}/exe`).startsWith(`${base}/`)) process.kill(pid, "SIGTERM");
    } catch {
      continue;
    }
  }
}

function remove(): void {
  spawnSync(process.execPath, [join(current, "resources", "app", "dist", "cli.js"), "server", "stop"], { stdio: "ignore", timeout: 30_000, windowsHide: true });
  endRunning();
  if (os.name === "windows") {
    powershell(USER_PATH, { HANDLER_COMMAND_DIR: command, HANDLER_PATH_CHANGE: "remove" });
    spawnSync("reg.exe", ["delete", UNINSTALL_KEY, "/f"], { stdio: "ignore", windowsHide: true });
    rmSync(startMenuLink(), { force: true });
    return;
  }
  for (const file of [desktopFile(), iconFile()]) rmSync(file, { force: true });
  removeFromShells(homedir());
  const link = commandLink();
  if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() && readlinkSync(link).startsWith(`${base}/`)) rmSync(link);
  rmSync(base, { recursive: true, force: true });
}

const { values: asked, positionals } = parseArgs({ allowPositionals: true, options: { from: { type: "string" }, start: { type: "boolean", default: false }, "keep-newer": { type: "boolean", default: false } } });
const from = asked.from ?? dirname(process.execPath);
const [action, ...args] = positionals;
if (action === "install") {
  if (!(asked["keep-newer"] && newerIsThere(from))) install(from);
  if (asked.start) start(args);
} else if (action === "start") start(args);
else if (action === "remove") remove();
else {
  console.error("usage: setup install [--from <folder>] [--keep-newer] [--start] | start | remove");
  process.exitCode = 2;
}
