import { osName } from "@handler/shared/os-name";
import type { HandlerBridge } from "../../bridge.js";

const NO_PANE = { workspace_id: null, tab_id: null, pane_id: null, pane_cwd: null };
const FOLDER = `base=$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null) || base="\${TMPDIR:-/tmp}"; umask 077; dir=$(mktemp -d "\${base%/}/handler-XXXXXXXX") || exit 1; set -C`;
const MADE = /^\/(?:.*\/)?handler-[A-Za-z0-9]{8}\/[\w.-]+$/;

const WINDOWS_MADE = /[\\/]agent-pastes[\\/]own-temp[\\/][\w.-]+$/;

export const onWindows = (bridge: HandlerBridge): boolean => osName === "windows" && !bridge.home.startsWith("/");

export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

export async function newTempFile(bridge: HandlerBridge, name: string, text = ""): Promise<string | null> {
  if (onWindows(bridge)) return bridge.savePaste("own-temp", text).catch(() => null);
  const path = await bridge.runStatus(`${FOLDER}; cat > "$dir/"${shellQuote(name)} && printf '%s' "$dir/"${shellQuote(name)}`, 5, NO_PANE, text).catch(() => null);
  return path && MADE.test(path) && path.endsWith(`/${name}`) ? path : null;
}

export async function dropTempFile(bridge: HandlerBridge, path: string): Promise<void> {
  if (onWindows(bridge) && WINDOWS_MADE.test(path)) await bridge.runStatus(`del /q "${path}"`, 5, NO_PANE).catch(() => null);
  if (MADE.test(path)) await bridge.runStatus(`rm -rf -- ${shellQuote(path.slice(0, path.lastIndexOf("/")))}`, 5, NO_PANE).catch(() => null);
}
