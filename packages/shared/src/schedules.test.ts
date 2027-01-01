import { test } from "node:test";
import assert from "node:assert/strict";
import { describeScheduleWhen, nextScheduleRun, parseScheduleTimes } from "./schedules.js";

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);

test("a schedule counts its next run from the last due time", () => {
  assert.deepEqual(nextScheduleRun({ enabled: true, last_due: at(23, 9).toISOString(), when: { kind: "every", minutes: 30 } }), at(23, 9, 30));
  const daily = { kind: "daily" as const, times: ["18:00", "09:00"], days: [3] };
  assert.deepEqual(nextScheduleRun({ enabled: true, last_due: at(23, 8).toISOString(), when: daily }), at(23, 9));
  assert.deepEqual(nextScheduleRun({ enabled: true, last_due: at(23, 9).toISOString(), when: daily }), at(23, 18));
  assert.deepEqual(nextScheduleRun({ enabled: true, last_due: at(23, 18).toISOString(), when: daily }), at(30, 9));
  assert.equal(nextScheduleRun({ enabled: false, last_due: at(23, 8).toISOString(), when: daily }), null);
});

test("times are cleaned and the rule is written out", () => {
  assert.deepEqual(parseScheduleTimes("18:00, 9:05 25:00 9:05"), ["09:05", "18:00"]);
  assert.equal(describeScheduleWhen({ kind: "every", minutes: 120 }), "2시간마다");
  assert.equal(describeScheduleWhen({ kind: "daily", times: ["09:00"], days: [1, 2, 3, 4, 5] }), "평일 09:00");
  assert.equal(describeScheduleWhen({ kind: "daily", times: ["09:00"], days: [0, 6] }), "일·토 09:00");
});
