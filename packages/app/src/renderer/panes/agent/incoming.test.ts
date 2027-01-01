import assert from "node:assert/strict";
import { test } from "node:test";
import { describeIncoming } from "./incoming.js";

test("a task notice is shortened to one line", () => {
  const [item] = describeIncoming("task", '<task-notification>\n<task-id>b7</task-id>\n<status>failed</status>\n<summary>Background command "전체 시험 돌리기" failed with exit code 1</summary>\n</task-notification>');
  assert.deepEqual(item, { label: "백그라운드 작업 실패", line: "전체 시험 돌리기", body: 'Background command "전체 시험 돌리기" failed with exit code 1', failed: true, taskId: "b7", toolUseId: null });
  assert.equal(describeIncoming("task", "<task-notification><summary>가</summary></task-notification><task-notification><summary>나</summary></task-notification>").length, 2);
});

test("text from another conversation shows its sender first", () => {
  const [item] = describeIncoming("team", "[옆 대화] 그림 → 글: 끝났습니다\n자세한 내용");
  assert.equal(item?.label, "옆 대화");
  assert.equal(item?.line, "그림 → 글: 끝났습니다");
});
