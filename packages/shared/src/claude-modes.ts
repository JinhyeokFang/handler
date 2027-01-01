import type { AgentUiMode } from "./agent-pane.js";
import { tr } from "./i18n.js";

export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export function claudeModes(): AgentUiMode[] {
  return [
    { id: "default", name: tr("chat.ask_before_edits"), description: null },
    { id: "acceptEdits", name: tr("chat.accept_edits"), description: null },
    { id: "plan", name: tr("chat.plan_mode"), description: null },
    { id: "auto", name: tr("chat.auto_mode"), description: null },
    { id: "bypassPermissions", name: tr("chat.bypass_permissions"), description: null, skipped: true, hidden: true },
    { id: "dontAsk", name: tr("chat.deny_if_approval_is_needed"), description: null, skipped: true, hidden: true },
  ];
}
