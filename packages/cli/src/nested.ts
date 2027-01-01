import { loadConfig, readEnv } from "@handler/shared";
import { err } from "./common.js";

export function nestedLaunchBlocked(allowNested: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  return !allowNested && readEnv("ENV", env) === "1";
}

function allowNested(): boolean {
  try {
    return loadConfig().config.experimental.allow_nested;
  } catch {
    return false;
  }
}

export function rejectNestedLaunch(): boolean {
  if (!nestedLaunchBlocked(allowNested())) return false;
  err("error: nested Handler is disabled by default.");
  err("see configuration if you want to enable it.");
  return true;
}
