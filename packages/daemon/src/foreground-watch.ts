export const FOREGROUND_TICK_MS = 2_000;
const LOGGING_MS = 10_000;
const QUIET_MS = 60_000;
const INPUT_SETTLES_MS = 6_000;
const LOGGING_AFTER_TICKS = 3;

interface Moving {
  readonly activeAt: number;
  readonly lastInputAt: number;
  readonly exited: boolean;
}

export function movedSince({ activeAt, lastInputAt, exited }: Moving, readAt: number): boolean {
  if (exited) return false;
  return lastInputAt >= readAt || (activeAt >= readAt && readAt - lastInputAt < INPUT_SETTLES_MS);
}

export class ForegroundWatch {
  private lookedAt = 0;
  private readAt = Number.NEGATIVE_INFINITY;
  private streaks = new Map<string, number>();

  due(terminals: Iterable<[string, Moving]>, now: number): boolean {
    const streaks = new Map<string, number>();
    let soon = false;
    let logging = false;
    for (const [id, { activeAt, lastInputAt, exited }] of terminals) {
      if (exited) continue;
      const before = this.streaks.get(id) ?? 0;
      const streak = activeAt >= this.lookedAt ? before + 1 : 0;
      streaks.set(id, streak);
      const stopped = before > 0 && streak === 0;
      const started = streak > 0 && streak <= LOGGING_AFTER_TICKS;
      soon ||= stopped || started || now - lastInputAt < INPUT_SETTLES_MS;
      logging ||= streak > 0;
    }
    this.streaks = streaks;
    this.lookedAt = now;
    if (!soon && now - this.readAt < (logging ? LOGGING_MS : QUIET_MS)) return false;
    this.readAt = now;
    return true;
  }
}
