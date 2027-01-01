import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "../node-bundle.mjs";
import { buildLauncher, placeLauncher } from "../windows-launcher.mjs";
import { fetchChecked, version } from "./stage.mjs";

const NSIS = { version: "3.13", sha256: "ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8" };
const TAR = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");

export const WINDOWS_COMMANDS = {
  "handler.cmd": [
    "@echo off",
    "setlocal",
    'set "ELECTRON_RUN_AS_NODE=1"',
    'set "HANDLER_BIN_PATH=%~dp0handler.cmd"',
    'set "HANDLER_AS="',
    '"%~dp0..\\..\\Handler.exe" "%~dp0..\\app\\dist\\cli.js" %*',
    "exit /b %ERRORLEVEL%",
    "",
  ].join("\r\n"),
  handler: `#!/bin/sh
bin_dir=$(cd "$(dirname "$0")" && pwd)
export HANDLER_BIN_PATH="$(cygpath -w "$bin_dir/handler.cmd")"
ELECTRON_RUN_AS_NODE=1 exec "$bin_dir/../../Handler.exe" "$(cygpath -w "$bin_dir/../app/dist/cli.js")" "$@"
`,
};

export function addLaunchers(resources) {
  const exe = join(resources, "bin", "handler.exe");
  const runs = { program: "..\\..\\Handler.exe", script: "..\\app\\dist\\cli.js", env: { ELECTRON_RUN_AS_NODE: "1" } };
  const built = buildLauncher(exe);
  placeLauncher(built, exe, runs);
  placeLauncher(built, join(resources, "command", "handler.exe"), runs);
  placeLauncher(built, join(resources, "herdr", "herdr.exe"), { ...runs, env: { ...runs.env, HANDLER_AS: "herdr" } });
}

async function makensis() {
  const folder = join(root, ".tmp", "nsis");
  const program = join(folder, `nsis-${NSIS.version}`, "makensis.exe");
  if (existsSync(program)) return program;
  const url = `https://downloads.sourceforge.net/project/nsis/NSIS%203/${NSIS.version}/nsis-${NSIS.version}.zip`;
  const bytes = await fetchChecked(url, NSIS.sha256);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "nsis.zip"), bytes);
  execFileSync(TAR, ["-xf", join(folder, "nsis.zip"), "-C", folder], { stdio: "inherit" });
  return program;
}

export function buildZip(app, file) {
  execFileSync(TAR, ["-a", "-c", "-f", file, "-C", app, "."], { stdio: "inherit" });
  return file;
}

export async function buildInstaller(app, file, fast) {
  const { build } = JSON.parse(readFileSync(join(app, "resources", "app", "build.json"), "utf8"));
  const numbers = `${version.split("-")[0]}.0`;
  const icon = join(root, "packages", "app", "assets", "icon.ico");
  execFileSync(await makensis(), ["/V2", "/INPUTCHARSET", "UTF8", ...(fast ? ["/DFAST"] : []), `/DAPP=${app}`, `/DOUT=${file}`, `/DVERSION=${version}`, `/DNUMBERS=${numbers}`, `/DNAME=${version}-${build}`, `/DICON=${icon}`, join(root, "scripts", "installers", "windows.nsi")], { stdio: "inherit" });
  return file;
}
