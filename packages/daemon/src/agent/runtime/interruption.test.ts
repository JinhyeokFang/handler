import assert from "node:assert/strict";
import { test } from "node:test";
import { continueText, interruptionText, stoppedTasks } from "./interruption.js";

test("a cut turn asks to check half-done commands and lists stopped background tasks", () => {
  const run = { stopped: false, turn: true, tasks: ["dev 서버"], queued: [{ uuid: "u1", text: "다음 일", images: [] }] };
  assert.equal(interruptionText(run, true, "claude"), "Claude 프로세스가 갑자기 꺼져 하던 일이 끊겼습니다. 함께 꺼진 백그라운드 작업: 「dev 서버」");
  assert.match(interruptionText(run, false) ?? "", /보내지 못한 글: 다음 일$/);
  assert.match(continueText(run), /^\[Handler 자동 메시지\].*결과부터 확인.*「dev 서버」/);
});

test("an idle pane that lost background tasks is not told a turn was cut", () => {
  const run = { stopped: false, turn: false, tasks: ["dev 서버"], queued: [] };
  assert.equal(interruptionText(run, true, "claude"), "Claude 프로세스가 갑자기 꺼져 백그라운드 작업이 꺼졌습니다: 「dev 서버」");
  assert.doesNotMatch(continueText(run), /하던 일/);
});

test("the inbox wait is left out of what the user reads, and Claude is still told", () => {
  const wait = { id: "b1", name: "새 소식 기다리기", kind: null, type: "local_bash", waits: true };
  const run = { stopped: false, turn: true, tasks: ["새 소식 기다리기"], background: [wait], queued: [] };
  assert.equal(interruptionText(run, true), null);
  assert.equal(interruptionText(run, true, "claude"), "Claude 프로세스가 갑자기 꺼져 하던 일이 끊겼습니다.");
  assert.deepEqual(stoppedTasks(run), []);
  assert.match(continueText(run), /「새 소식 기다리기」/);
});
