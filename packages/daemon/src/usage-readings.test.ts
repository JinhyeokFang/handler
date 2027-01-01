import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyAt, followed, openWindows, readingsOf } from "./usage-readings.js";

test("every window in one rate limit event is kept", () => {
  const info = {
    status: "allowed",
    rateLimitType: "five_hour",
    resetsAt: 1800000000,
    unifiedWindows: { five_hour: { utilization: 0.3, resetsAt: 1800000000 }, seven_day: { utilization: 0.2, resetsAt: 1800400000 }, seven_day_opus: null },
  };
  assert.deepEqual(readingsOf(info, 5), { five_hour: { used: 30, resets_at: 1800000000, at: 5 }, seven_day: { used: 20, resets_at: 1800400000, at: 5 } });
});

test("an event without the window list falls back to its own window", () => {
  assert.deepEqual(readingsOf({ rateLimitType: "seven_day", utilization: 0.9, resetsAt: 1800400000 }, 5), { seven_day: { used: 90, resets_at: 1800400000, at: 5 } });
  assert.deepEqual(readingsOf({ rateLimitType: "five_hour", resetsAt: 1800000000 }, 5), {});
  assert.deepEqual(readingsOf(null, 5), {});
});

test("a window that already reset is not shown", () => {
  const readings = { five_hour: { used: 30, resets_at: 100, at: 1 }, seven_day: { used: 20, resets_at: 200, at: 1 } };
  assert.deepEqual(Object.keys(openWindows(readings, 100_000)), ["seven_day"]);
});

const HOUR = 3600 * 1000;

test("a window that runs out before it resets says when", () => {
  const first = followed(undefined, { used: 40, resets_at: 5 * 3600, at: 0 });
  const second = followed(first, { used: 60, resets_at: 5 * 3600, at: HOUR });
  assert.equal(emptyAt("five_hour", second, HOUR), 3 * 3600);
  assert.equal(emptyAt("five_hour", { ...second, resets_at: 2 * 3600 }, HOUR), null);
  assert.equal(emptyAt("five_hour", second, 3 * HOUR), null);
});

test("a window without a pace says nothing", () => {
  const first = followed(undefined, { used: 40, resets_at: 5 * 3600, at: 0 });
  assert.equal(emptyAt("five_hour", first, HOUR), null);
  assert.equal(emptyAt("five_hour", followed(first, { used: 60, resets_at: 5 * 3600, at: 60_000 }), HOUR), null);
  assert.equal(emptyAt("five_hour", undefined, HOUR), null);
});

test("an older reading keeps the trail and a reset starts a new one", () => {
  const first = followed(undefined, { used: 40, resets_at: 5 * 3600, at: 0 });
  const second = followed(first, { used: 42, resets_at: 5 * 3600, at: 1000 });
  assert.deepEqual(followed(second, { used: 41, resets_at: 5 * 3600, at: 2000 }).trail, [[0, 40], [1000, 42]]);
  assert.deepEqual(followed(second, { used: 1, resets_at: 10 * 3600, at: 2000 }).trail, [[2000, 1]]);
});

test("a limit that was hit stays full until it resets or clearly drops", () => {
  const hit = { used: 100, resets_at: 500, at: 1, hit: true };
  assert.equal(followed(hit, { used: 98, resets_at: 500, at: 2 }), hit);
  assert.equal(followed(hit, { used: 3, resets_at: 500, at: 2 }).used, 3);
  assert.equal(followed(hit, { used: 98, resets_at: 9000, at: 2 }).used, 98);
});
