import { tr } from "@handler/shared/i18n";
import type { HostApi } from "../plugin-host.js";
import { errorText, paneOf } from "../kit/call.js";
import { passMessage } from "../message-send.js";

export type DeliveryMode = "paste" | "send";

function refusal(code: string | null, message: string): string {
  if (code === "agent_blocked") return tr("review.claude_is_waiting_for_an_approval");
  if (code === "agent_not_found") return tr("review.theres_no_claude_in_the_current");
  if (code === "agent_not_ready") return tr("review.claude_cant_receive_text_yet");
  if (code === "pane_not_found") return tr("review.the_pane_to_send_to_was");
  return message ? tr("review.couldnt_send", { message }) : tr("review.couldnt_send_2");
}

export function readyRefusal(host: HostApi, paneId: string | null): string | null {
  if (!paneId) return tr("review.the_current_pane_couldnt_be_determined");
  const pane = paneOf(host.snapshot(), paneId);
  if (!pane) return tr("review.the_pane_to_send_to_was");
  if (pane.kind !== "agent" && !pane.agent) return tr("review.theres_no_claude_in_the_current");
  if (pane.agent_status === "blocked") return tr("review.claude_is_waiting_for_an_approval");
  if (pane.agent_status === "unknown") return tr("review.claude_cant_receive_text_yet");
  return null;
}

export async function deliverToAgent(host: HostApi, paneId: string | null, text: string, mode: DeliveryMode): Promise<string | null> {
  const refused = readyRefusal(host, paneId);
  if (refused) return refused;
  try {
    if (mode === "send") await passMessage({ paneId, text }, (message) => host.bridge.request("agent.prompt", { target: paneId, text: message.text }));
    else await host.bridge.request("agent.ui.draft", { pane_id: paneId, text, mode: "append" });
    return null;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null;
    return refusal(code, errorText(error));
  }
}
