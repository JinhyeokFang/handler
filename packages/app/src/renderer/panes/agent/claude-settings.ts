import type { HandlerBridge } from "../../bridge.js";
import { PerBridge } from "../../per-bridge.js";
import { dropTempFile, newTempFile, onWindows, shellQuote } from "./own-temp.js";

export interface StatusLineConfig {
  type: string;
  command: string;
  refreshInterval?: number;
}

interface ClaudeSettings {
  statusLine?: StatusLineConfig;
  editorMode?: string;
}

const NO_PANE = { workspace_id: null, tab_id: null, pane_id: null, pane_cwd: null };

async function readText(bridge: HandlerBridge, path: string): Promise<string | null> {
  const file = (await bridge.request("ext.fs.read", { path }).catch(() => null)) as { text?: unknown } | null;
  return typeof file?.text === "string" ? file.text : null;
}

const settings: PerBridge<Promise<ClaudeSettings>> = new PerBridge(async (bridge) => {
  const home = await bridge.runStatus(onWindows(bridge) ? "echo %USERPROFILE%" : `printf '%s' "$HOME"`, 5, NO_PANE).catch(() => null);
  if (!home) settings.forget(bridge);
  const text = home && (await readText(bridge, `${home}/.claude/settings.json`));
  if (!text) return {};
  try {
    return JSON.parse(text) as ClaudeSettings;
  } catch {
    return {};
  }
});

export function forgetClaudeSettings(): void {
  settings.forget();
}

export async function editorModeOf(bridge: HandlerBridge): Promise<string | null> {
  return (await settings.of(bridge)).editorMode ?? null;
}

export async function statusLineOf(bridge: HandlerBridge): Promise<StatusLineConfig | null> {
  const { statusLine } = await settings.of(bridge);
  return statusLine?.type === "command" && typeof statusLine.command === "string" ? statusLine : null;
}

export async function runStatusLine(bridge: HandlerBridge, config: StatusLineConfig, paneId: string, cwd: string | null, input: unknown): Promise<string> {
  const active = { workspace_id: null, tab_id: null, pane_id: paneId, pane_cwd: cwd };
  if (onWindows(bridge)) return ((await bridge.runClaudeCommand(config.command, 10, active, JSON.stringify(input)).catch(() => null)) ?? "").replace(/\s+$/, "");
  const file = await newTempFile(bridge, "statusline.txt");
  if (!file) return "";
  const command = `(${config.command}) > ${shellQuote(file)} 2>/dev/null; echo done`;
  const done = await bridge.runStatus(command, 10, active, JSON.stringify(input)).catch(() => null);
  const text = done === "done" ? await readText(bridge, file) : null;
  void dropTempFile(bridge, file);
  return (text ?? "").replace(/\s+$/, "");
}
