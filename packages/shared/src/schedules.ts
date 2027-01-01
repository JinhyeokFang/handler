import { tr } from "./i18n.js";
export type ScheduleWhen = { kind: "every"; minutes: number } | { kind: "daily"; times: string[]; days: number[] };

export interface Schedule {
  id: string;
  name: string;
  command: string;
  cwd: string;
  when: ScheduleWhen;
  enabled: boolean;
  timeout_minutes: number;
  notify_on_fail: boolean;
  catch_up: boolean;
  created_at: string;
  last_due: string;
}

export type ScheduleInput = Partial<Omit<Schedule, "id" | "created_at" | "last_due">> & { id?: string };

export type ScheduleRunStatus = "running" | "success" | "failed" | "timeout" | "stopped" | "interrupted";

export interface ScheduleRun {
  id: string;
  schedule_id: string;
  trigger: "schedule" | "manual" | "catch_up";
  started_at: string;
  ended_at: string | null;
  status: ScheduleRunStatus;
  exit_code: number | null;
  pid: number | null;
  tail: string;
}

export interface ScheduleInfo extends Schedule {
  next: string | null;
  running: boolean;
}

export const scheduleDayNames = (): string[] => [tr("schedules.sun"), tr("schedules.mon"), tr("schedules.tue"), tr("schedules.wed"), tr("schedules.thu"), tr("schedules.fri"), tr("schedules.sat")];

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export function parseScheduleTimes(text: string): string[] {
  const times = text
    .split(/[,\s]+/)
    .filter((time) => TIME.test(time))
    .map((time) => time.padStart(5, "0"));
  return [...new Set(times)].sort();
}

export function nextScheduleRun(schedule: Pick<Schedule, "when" | "enabled" | "last_due">): Date | null {
  if (!schedule.enabled) return null;
  const base = new Date(schedule.last_due);
  if (schedule.when.kind === "every") return new Date(base.getTime() + Math.max(1, schedule.when.minutes) * 60_000);
  const { times, days } = schedule.when;
  for (let offset = 0; offset <= 7; offset++) {
    const day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
    if (!days.includes(day.getDay())) continue;
    for (const time of [...times].sort()) {
      const [hour, minute] = time.split(":").map(Number);
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
      if (at > base) return at;
    }
  }
  return null;
}

export function describeScheduleWhen(when: ScheduleWhen): string {
  if (when.kind === "every") {
    if (when.minutes % 1440 === 0) return tr("schedules.every_days", { count: when.minutes / 1440 });
    if (when.minutes % 60 === 0) return tr("schedules.every_hours", { count: when.minutes / 60 });
    return tr("schedules.every_minutes", { count: when.minutes });
  }
  const days = [...when.days].sort();
  const label = days.length === 7 ? tr("schedules.every_day") : days.join() === "1,2,3,4,5" ? tr("schedules.weekdays") : days.map((day) => scheduleDayNames()[day]).join("·");
  return `${label} ${when.times.join(", ")}`;
}
