import assert from "node:assert/strict";
import { test } from "node:test";
import { limitText, resetText, stoppedText, waitingText } from "./limits.js";

const now = new Date(2026, 11, 24, 11, 0);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime() / 1000;

test("the name, share, and reset time of the limit that warned come first", () => {
  const five = { utilization: 0.4, resetsAt: at(24, 12, 30), status: "allowed" };
  const week = { utilization: 0.76, resetsAt: at(28, 14), status: "allowed_warning" };
  assert.equal(limitText("seven_day", week, { five_hour: five, seven_day: week }, now), "주간 한도 76% 씀 · 12월 28일(월) 오후 2시에 초기화 · 5시간 한도 40%");
});

test("limits that are used up and limits without a share", () => {
  assert.equal(limitText("five_hour", { utilization: 1.02, resetsAt: at(24, 12, 30), status: "rejected" }, {}, now), "5시간 한도를 다 썼습니다 · 오후 12:30에 초기화");
  assert.equal(limitText("new_kind", { utilization: null, resetsAt: null, status: "allowed_warning" }, {}, now), "사용량 한도를 거의 다 썼습니다");
});

test("midnight is written as 12 AM", () => {
  assert.equal(resetText(at(25, 0), now), "12월 25일(금) 오전 12시에 초기화");
});

test("a line stopped by a limit shows its name and reset time, with the date unless it is the 5-hour limit", () => {
  assert.equal(stoppedText({ kind: "five_hour", resets_at: at(24, 12, 30) }, now), "5시간 한도를 다 썼습니다 · 오후 12:30에 초기화");
  assert.equal(stoppedText({ kind: "five_hour", resets_at: at(25, 1) }, now), "5시간 한도를 다 썼습니다 · 12월 25일(금) 오전 1시에 초기화");
  assert.equal(stoppedText({ kind: "seven_day", resets_at: at(24, 14) }, now), "주간 한도를 다 썼습니다 · 12월 24일(목) 오후 2시에 초기화");
  assert.equal(stoppedText({ kind: "overage", resets_at: at(31, 9) }, now), "추가 사용량 한도를 다 썼습니다 · 12월 31일(목) 오전 9시에 초기화");
  assert.equal(stoppedText({ kind: null, resets_at: null }, now), "사용량 한도를 다 썼습니다");
  assert.equal(waitingText({ kind: "five_hour", resets_at: at(24, 12, 30), resume: true }, now), "5시간 한도를 다 썼습니다 · 오후 12:30에 초기화 · 풀리면 이어서 합니다");
});
