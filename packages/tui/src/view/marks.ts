import { tr } from "@handler/shared/i18n";
import type { PaneInfo } from "@handler/shared";
import { agentDisplayName, backgroundText } from "@handler/shared";
import type { ShownStatus } from "@handler/shared/status";
import type { Theme } from "../theme.js";

const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

export function statusMark(status: ShownStatus, symbols: boolean): string {
  switch (status) {
    case "blocked":
      return symbols ? "!" : "◉";
    case "working":
      return SPIN[Math.floor(Date.now() / 120) % SPIN.length]!;
    case "done":
      return symbols ? "✓" : "●";
    case "limit":
      return "◔";
    case "idle":
      return symbols ? "-" : "○";
    default:
      return "·";
  }
}

export function statusColor(status: ShownStatus): Parameters<Theme["on"]>[0] {
  return ({ blocked: "red", working: "yellow", done: "teal", limit: "peach", idle: "green", unknown: "overlay0" } as const)[status];
}

export function statusText(status: ShownStatus): string {
  return status === "unknown" ? "" : tr(`tui.status_${status}`);
}

export function paneGist(pane: PaneInfo, known = ""): string {
  const name = pane.display_agent ?? (pane.agent ? agentDisplayName(pane.agent) : (pane.foreground_program ?? tr("window.terminal")));
  const said = pane.agent_requests?.[0]?.text ?? pane.agent_step ?? pane.agent_gist ?? pane.title ?? pane.terminal_title_stripped ?? backgroundText(pane.agent_background ?? []) ?? "";
  const line = said.replace(/\s+/g, " ").trim();
  return [name, line === known ? "" : line].filter(Boolean).join(" · ");
}
