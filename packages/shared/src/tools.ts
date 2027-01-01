import { tr } from "./i18n.js";
import { accessSync, constants, existsSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { findWindowsProgram } from "./os/windows-program.js";

const APPLE_SHIMS = new Set(["git", "python3"]);
const SELECTED_DEVELOPER_DIR = "/var/db/xcode_select_link";
const DEVELOPER_DIRS = ["/Library/Developer/CommandLineTools", "/Applications/Xcode.app/Contents/Developer"];

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function developerDirs(env: NodeJS.ProcessEnv): string[] {
  if (env.DEVELOPER_DIR) return [env.DEVELOPER_DIR];
  try {
    return [readlinkSync(SELECTED_DEVELOPER_DIR), ...DEVELOPER_DIRS];
  } catch {
    return DEVELOPER_DIRS;
  }
}

export function hasTool(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  if (/[\\/]/.test(name) || !env.PATH) return true;
  if (platform === "win32") return findWindowsProgram(name, env) !== null;
  const found = env.PATH.split(":").find((dir) => dir !== "" && executable(join(dir, name)));
  if (found === undefined) return false;
  if (platform !== "darwin" || !APPLE_SHIMS.has(name) || join(found, name) !== `/usr/bin/${name}`) return true;
  return developerDirs(env).some((dir) => existsSync(join(dir, "usr", "bin", name)));
}

export function missingTool(name: string, platform: NodeJS.Platform = process.platform): string {
  return tr(platform === "darwin" && APPLE_SHIMS.has(name) ? "app.command_missing_xcode" : "app.command_missing", { name });
}
