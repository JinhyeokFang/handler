import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sessionDataDir } from "@handler/shared";

export interface UsageReading {
  used: number;
  resets_at: number;
  at: number;
  trail?: [number, number][];
  hit?: boolean;
}

export type Readings = Record<string, UsageReading>;

type Window = { utilization?: unknown; resetsAt?: unknown };
type RateLimitInfo = Window & { rateLimitType?: string; unifiedWindows?: Record<string, Window | null> | null };

const DEFAULT = "default";

export function readingsOf(info: unknown, at: number): Readings {
  const { unifiedWindows, rateLimitType, utilization, resetsAt } = (info ?? {}) as RateLimitInfo;
  const windows = unifiedWindows ?? (rateLimitType ? { [rateLimitType]: { utilization, resetsAt } } : {});
  const out: Readings = {};
  for (const [key, window] of Object.entries(windows)) {
    if (typeof window?.utilization !== "number" || typeof window.resetsAt !== "number") continue;
    out[key] = { used: Math.round(window.utilization * 100), resets_at: window.resetsAt, at };
  }
  return out;
}

export function openWindows(readings: Readings, now: number): Readings {
  return Object.fromEntries(Object.entries(readings).filter(([, reading]) => reading.resets_at * 1000 > now));
}

const SAME_RESET_SECS = 60;
const REREAD_DROP = 5;
const HOUR_MS = 3600 * 1000;
const PACE: Record<string, { span: number; least: number }> = { five_hour: { span: HOUR_MS, least: HOUR_MS / 6 } };
const LONG_PACE = { span: 24 * HOUR_MS, least: 3 * HOUR_MS };

export function followed(before: UsageReading | undefined, reading: UsageReading): UsageReading {
  const same = before !== undefined && Math.abs(before.resets_at - reading.resets_at) <= SAME_RESET_SECS;
  if (same && before.hit && before.used - reading.used < REREAD_DROP) return before;
  const trail: [number, number][] = same ? (before.trail ?? [[before.at, before.used]]) : [];
  const last = trail[trail.length - 1];
  if (last && last[1] - reading.used >= REREAD_DROP) return { ...reading, trail: [[reading.at, reading.used]] };
  if (last && reading.used <= last[1]) return { ...reading, trail };
  return { ...reading, trail: [...trail, [reading.at, reading.used]] };
}

export function emptyAt(key: string, reading: UsageReading | undefined, now: number): number | null {
  const trail = reading?.trail ?? [];
  if (!reading || trail.length < 2 || reading.used >= 100) return null;
  const { span, least } = PACE[key] ?? LONG_PACE;
  const from = reading.at - span;
  const [baseAt, baseUsed] = [...trail].reverse().find(([at]) => at <= from) ?? trail[0]!;
  const elapsed = reading.at - Math.max(baseAt, from);
  const gained = reading.used - baseUsed;
  if (elapsed < least || gained < 2) return null;
  const at = Math.round((reading.at + ((100 - reading.used) * elapsed) / gained) / 1000);
  return at * 1000 > now && at < reading.resets_at ? at : null;
}

class UsageReadings {
  private profiles: Record<string, Readings> = {};
  private saving: Promise<void> = Promise.resolve();

  private get path(): string {
    return join(sessionDataDir(), "claude-usage.json");
  }

  async load(): Promise<void> {
    const saved = await readFile(this.path, "utf8").then((text) => JSON.parse(text) as Record<string, Readings>).catch(() => ({}));
    this.profiles = { ...saved, ...this.profiles };
  }

  note(profile: string | null, info: unknown): void {
    const before = this.profiles[profile ?? DEFAULT] ?? {};
    this.keep(profile, Object.fromEntries(Object.entries(readingsOf(info, Date.now())).map(([window, reading]) => [window, followed(before[window], reading)])));
  }

  noteHit(profile: string | null, { kind, resets_at }: { kind: string | null; resets_at: number | null }): void {
    if (resets_at !== null) this.keep(profile, { [kind ?? "limit"]: { used: 100, resets_at, at: Date.now(), hit: true } });
  }

  private keep(profile: string | null, readings: Readings): void {
    const key = profile ?? DEFAULT;
    this.profiles[key] = { ...this.profiles[key], ...readings };
    const text = `${JSON.stringify(this.profiles, null, 2)}\n`;
    this.saving = this.saving
      .then(async () => {
        await mkdir(sessionDataDir(), { recursive: true });
        await writeFile(this.path, text, { mode: 0o600 });
      })
      .catch((error: Error) => console.error(`claude usage: ${error.message}`));
  }

  of(profile: string | null): Readings {
    return openWindows(this.profiles[profile ?? DEFAULT] ?? {}, Date.now());
  }
}

export const usageReadings = new UsageReadings();
