import { tr } from "../i18n.js";
import type { Speaker } from "../speaker.js";

export interface Incoming {
  label: string;
  line: string;
  body: string;
  failed: boolean;
  taskId: string | null;
  toolUseId: string | null;
}

const TASK_LABELS: Record<string, string> = { completed: tr("chat.background_task_finished"), failed: tr("chat.background_task_failed"), stopped: tr("chat.background_task_stopped"), killed: tr("chat.background_task_stopped") };
const LABELS: Partial<Record<Speaker, string>> = { sent: tr("chat.sent_automatically"), summary: tr("chat.summary_of_earlier_conversation") };

const firstLine = (text: string): string => text.split("\n").find((line) => line.trim())?.trim() ?? "";

function tag(text: string, name: string): string {
  return new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim() ?? "";
}

export function taskNotice(status: string, summary: string, description: string, body: string, taskId: string | null, toolUseId: string | null): Incoming {
  const named = /"([\s\S]+)"/.exec(summary)?.[1];
  return { label: TASK_LABELS[status] ?? tr("chat.background_task_notification"), line: firstLine(named || description || summary), body: body || summary, failed: status === "failed", taskId, toolUseId };
}

export function describeIncoming(speaker: Speaker, raw: string): Incoming[] {
  const text = raw.trim();
  if (speaker === "task") {
    const blocks = text.match(/<task-notification>[\s\S]*?(?:<\/task-notification>|$)/g) ?? [text];
    return blocks.map((block) => {
      const summary = tag(block, "summary");
      const body = [summary, tag(block, "event"), tag(block, "result"), tag(block, "output-file")].filter(Boolean).join("\n\n");
      return taskNotice(tag(block, "status"), summary, "", body, tag(block, "task-id") || null, tag(block, "tool-use-id") || null);
    });
  }
  if (speaker === "note") {
    const [, label = "", name = "", body = ""] = /^\[Handler ([^\]\n]*)\] ?([^\n]*)(?:\n[^\n]*\n\n([\s\S]*))?$/.exec(text) ?? [];
    return [{ label: label || (LABELS.sent ?? ""), line: name && `· ${name}`, body: body || text, failed: false, taskId: null, toolUseId: null }];
  }
  const team = /^#?\s*\[([^\]]+)\]\s*([\s\S]*)$/.exec(text);
  if (speaker === "team" && team) return [{ label: team[1]!, line: firstLine(team[2]!), body: team[2]!, failed: false, taskId: null, toolUseId: null }];
  return [{ label: LABELS[speaker] ?? tr("chat.notification"), line: speaker === "summary" ? "" : firstLine(text), body: text, failed: false, taskId: null, toolUseId: null }];
}
