import { formatDate, tr } from "@handler/shared/i18n";
import type { Item } from "./transcript.js";

export interface TimeMark {
  time: string | null;
  day: string | null;
}

interface Stamp {
  source: string;
  time: string;
  date: string;
  order: number;
}

const TIME: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit", hour12: true };
const DATE: Intl.DateTimeFormatOptions = { year: "numeric", month: "long", day: "numeric", weekday: "long" };
const SHORT_DATE: Intl.DateTimeFormatOptions = { month: "long", day: "numeric" };
const YEAR_DATE: Intl.DateTimeFormatOptions = { year: "numeric", month: "long", day: "numeric" };

function dated(at: Date): string {
  return `${formatDate(at, at.getFullYear() === new Date().getFullYear() ? SHORT_DATE : YEAR_DATE)}\n${formatDate(at, TIME)}`;
}

const stamps = new WeakMap<Item, Stamp>();

function stampOf(item: Item): Stamp | null {
  if ((item.kind !== "user" && item.kind !== "text") || !item.timestamp) return null;
  if (item.kind === "user" && item.text.startsWith("[Request interrupted by user")) return null;
  const known = stamps.get(item);
  if (known?.source === item.timestamp) return known;
  const at = new Date(item.timestamp);
  if (Number.isNaN(at.getTime())) return null;
  const stamp = { source: item.timestamp, time: dated(at), date: formatDate(at, DATE), order: new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() };
  stamps.set(item, stamp);
  return stamp;
}

export function lasted(seconds: number): string {
  if (seconds < 60) return tr("chat.s", { seconds });
  if (seconds < 3600) return tr("chat.m_s", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 });
  return tr("chat.h_m", { hours: Math.floor(seconds / 3600), minutes: Math.floor((seconds % 3600) / 60) });
}

export function sentAt(timestamp: string | null): string {
  return timestamp ? dated(new Date(timestamp)) : "";
}

export function timeMarks(items: Item[]): Map<Item, TimeMark> {
  const marks = new Map<Item, TimeMark>();
  let lastDay = Number.NEGATIVE_INFINITY;
  let answer: { mark: TimeMark; stamp: Stamp } | null = null;
  let opener: Item | null = null;
  for (const item of items) {
    if (item.kind === "user" || item.kind === "incoming") answer = null;
    if (item.kind === "incoming") opener ??= item;
    const stamp = stampOf(item);
    if (!stamp) continue;
    const mark: TimeMark = { time: stamp.time, day: stamp.order > lastDay ? stamp.date : null };
    lastDay = Math.max(lastDay, stamp.order);
    if (opener && mark.day) {
      marks.set(opener, { time: null, day: mark.day });
      mark.day = null;
    }
    opener = null;
    if (item.kind === "text") {
      if (answer && answer.stamp.time === stamp.time) answer.mark.time = null;
      answer = { mark, stamp };
    }
    marks.set(item, mark);
  }
  return marks;
}
