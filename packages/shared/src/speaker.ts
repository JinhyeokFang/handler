import { language } from "./i18n.js";
import { talkPatterns } from "./talk-patterns.js";

export type Speaker = "user" | "task" | "team" | "note" | "sent" | "summary" | "hidden";

export interface SpeakerEntry {
  text: string;
  origin?: { kind?: string } | null;
  isMeta?: boolean;
  isSummary?: boolean;
}

export const HUMAN_ORIGIN = { kind: "human" } as const;

const LAST_ANSWER = /^#?\s*\[(?:[^\]\n]{1,80} 세션의 마지막 답|Last answer from the [^\]\n]{1,80} session)\]/;
const AUTOMATIC = /^#?\s*\[(?:Handler 자동 메시지|Automatic message from Handler)\]/;

export const automaticMark = (): string => (language() === "ko" ? "[Handler 자동 메시지]" : "[Automatic message from Handler]");
export const lastAnswerMark = (from: string): string => (language() === "ko" ? `[${from} 세션의 마지막 답]` : `[Last answer from the ${from} session]`);
const NOTE = /^\[Handler [^\]\n]{1,40}\]/;
const WHOLE_NOTE = /^\[Handler [^\]\n]{1,40}\][^\n]*\n[^\n]+\n\n/;
const ENGINE = /^(?:(?:<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|bash-input|bash-stdout|bash-stderr)>(?:(?!<\/\1>)[\s\S])*<\/\1>\s*)+|\[Request interrupted by user(?: for tool use)?\])$/;

export function plainPrompt(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<\/?pasted_content(?: [^>]*)?>/g, "")
    .trim();
}

export function speakerOf(entry: SpeakerEntry): Speaker {
  const text = plainPrompt(entry.text);
  const kind = entry.origin?.kind;
  if (entry.isSummary || /^(<artifact-content-authored-by-others\/>\s*)?This session is being continued from a previous conversation/.test(text)) return "summary";
  if (kind === "task-notification" || text.startsWith("<task-notification")) return "task";
  if (AUTOMATIC.test(text) || talkPatterns.automatic.test(text)) return "hidden";
  if ((kind === "human" ? WHOLE_NOTE : NOTE).test(text)) return "note";
  if (LAST_ANSWER.test(text) || talkPatterns.sent.test(text)) return "team";
  if (kind === "peer" || kind === "channel" || kind === "coordinator" || kind === "observer") return "sent";
  if (entry.isMeta || kind === "auto-continuation") return "hidden";
  if (!text && entry.text.trim()) return "sent";
  return kind === "human" || ENGINE.test(text) ? "user" : "sent";
}
