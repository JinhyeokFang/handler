import type { Dispose } from "@handler/shared/plugin-api";
import type { DaemonWhen } from "@handler/shared/plugin-daemon";

const LEAST_MS = 1_000;
const LONGEST_WAIT_MS = 60_000;

export function nextAt(when: DaemonWhen, from: number): number {
  if ("every" in when) {
    if (!(when.every >= LEAST_MS)) throw new Error(`every must be at least ${LEAST_MS} ms`);
    return from + when.every;
  }
  const found = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(when.at);
  if (!found) throw new Error(`at must look like 09:30: ${when.at}`);
  const next = new Date(from);
  next.setHours(Number(found[1]), Number(found[2]), 0, 0);
  if (next.getTime() <= from) next.setDate(next.getDate() + 1);
  return next.getTime();
}

export function schedule(when: DaemonWhen, run: () => void): Dispose {
  let due = nextAt(when, Date.now());
  let timer: NodeJS.Timeout;
  let stopped = false;
  const wait = () => {
    timer = setTimeout(
      () => {
        if (Date.now() >= due) {
          due = nextAt(when, Date.now());
          run();
        }
        if (!stopped) wait();
      },
      Math.max(0, Math.min(due - Date.now(), LONGEST_WAIT_MS)),
    );
    timer.unref();
  };
  wait();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
