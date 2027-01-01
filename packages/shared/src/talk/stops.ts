import { automaticMark } from "../speaker.js";
import { tr } from "../i18n.js";
import { stoppedText } from "./limits.js";
import type { LimitItem } from "./transcript.js";

export type StopAction = "resume" | "profile";

export interface Stop {
  text: string;
  actions: StopAction[];
}

export interface StopError {
  error?: string;
  api_error?: string | null;
}

export const RESUME_TEXT = tr("chat.resume_after_error", { mark: automaticMark() });
export const NOTHING_SAID = "No response requested.";

const CUTS: { said: RegExp; kind?: string; text: string }[] = [
  { said: /can't reach the api server|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|ENETDOWN/i, text: tr("chat.stopped_because_theres_no_internet_connection") },
  { said: /computer went to sleep/i, kind: "computer_slept", text: tr("chat.the_mac_went_to_sleep_and") },
  { said: /connection lost|ECONNRESET|socket hang up/i, kind: "connection_failed", text: tr("chat.the_connection_was_lost_while_receiving") },
  { said: /stopped arriving/i, kind: "stream_idle_timeout", text: tr("chat.stopped_because_no_more_of_the") },
];
const LIMIT = /^You've hit your (.{1,40}?) limit\b(?: · resets ([^(·\n]+?)\s*(?:\(([^)]+)\))?(?=$|\s·|\n))?/;
const RESET = /^(?:([A-Z][a-z]{2}) (\d{1,2}) at )?(\d{1,2})(?::(\d{2}))?(am|pm)$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LIMIT_KINDS: Record<string, string> = { "5-hour": "five_hour", session: "five_hour", weekly: "seven_day" };

export function stopOf(text: string, { error, api_error: kind }: StopError = {}): Stop | null {
  if (error === "oauth_org_not_allowed" || /^Your organization has disabled Claude subscription access/.test(text)) return { text: tr("chat.your_organization_doesnt_allow_this_account"), actions: ["profile", "resume"] };
  if (kind === "stored_login_refused" || /^This session belongs to another account/.test(text)) return { text: tr("chat.not_sent_because_this_conversation_belongs"), actions: ["profile"] };
  const byKind = kind ? CUTS.find((cut) => cut.kind === kind) : undefined;
  if (!byKind && !text.startsWith("API Error")) return null;
  const known = CUTS.find(({ said }) => said.test(text)) ?? byKind;
  return { text: known ? known.text : tr("chat.stopped_by_an_api_error", { text: text.replace(/^API Error:?\s*/, "") }), actions: ["resume"] };
}

function resetAt(text: string, after: Date): number | null {
  const [, month, day, hour, minute, half] = RESET.exec(text.trim()) ?? [];
  if (!hour) return null;
  const at = new Date(after);
  at.setHours((Number(hour) % 12) + (half === "pm" ? 12 : 0), Number(minute ?? 0), 0, 0);
  if (month) at.setMonth(MONTHS.indexOf(month), Number(day));
  if (at.getTime() < after.getTime()) {
    if (month) at.setFullYear(at.getFullYear() + 1);
    else at.setDate(at.getDate() + 1);
  }
  return Math.floor(at.getTime() / 1000);
}

export function limitOf(text: string, said: Date, zone = Intl.DateTimeFormat().resolvedOptions().timeZone): Pick<LimitItem, "limit" | "text"> | null {
  const match = LIMIT.exec(text);
  if (!match) return null;
  const [, name, reset, where] = match;
  const limit = { kind: LIMIT_KINDS[name!.toLowerCase()] ?? null, resets_at: reset && (!where || where === zone) ? resetAt(reset, said) : null };
  return { limit, text: stoppedText(limit) };
}
