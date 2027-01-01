import assert from "node:assert/strict";
import { test } from "node:test";
import { cloneName, forkNote, forkPoint, ForkPointError, keptUuids, leftText, lightEntry, type TranscriptEntry } from "./fork.js";

const user = (uuid: string, parentUuid: string | null, content: unknown): TranscriptEntry => ({ uuid, parentUuid, type: "user", message: { content: content as string } });
const claude = (uuid: string, parentUuid: string | null, id: string, ...content: unknown[]): TranscriptEntry => ({ uuid, parentUuid, type: "assistant", message: { id, content: content as [] } });
const text = (value: string) => ({ type: "text", text: value });
const tool = (id: string, name = "Bash") => ({ type: "tool_use", id, name });
const result = (id: string) => [{ type: "tool_result", tool_use_id: id }];
const idle = { limit: null, running: false, approvals: [], queued: 0, tasks: [] };

const settledTalk = [user("u1", null, "첫 요청"), claude("a1", "u1", "m1", text("첫 답")), user("u2", "a1", "둘째 요청"), claude("a2", "u2", "m2", text("둘째 답"))];

test("an idle session is cloned up to its last answer", () => {
  const point = forkPoint(settledTalk, idle, null);
  assert.equal(point.at, "a2");
  assert.deepEqual(point.coverage.last, { role: "assistant", text: "둘째 답" });
  assert.equal(point.coverage.prompts, 2);
  assert.equal(point.coverage.busy, false);
  assert.deepEqual(leftText(point.coverage.left), []);
});

test("an unfinished tool batch is cut before its first call", () => {
  const entries = [...settledTalk, user("u3", "a2", "파일 고쳐"), claude("a3", "u3", "m3", text("고칩니다")), claude("a4", "a3", "m3", tool("t1", "Read")), user("r1", "a4", result("t1")), claude("a5", "a4", "m3", tool("t2", "Edit"))];
  const point = forkPoint(entries, { ...idle, running: true, approvals: ["Edit"], queued: 1, tasks: ["dev 서버"] }, null);
  assert.equal(point.at, "a3");
  assert.deepEqual(leftText(point.coverage.left), ["승인을 기다리는 도구 실행 1개(Edit)", "대기 줄에 있는 글 1개", "백그라운드 작업 1개(dev 서버)"]);
});

test("a tool cut off long ago does not cut later turns", () => {
  const entries = [user("u1", null, "하나"), claude("a1", "u1", "m1", tool("t1")), user("u2", "a1", "둘"), claude("a2", "u2", "m2", text("답"))];
  assert.equal(forkPoint(entries, idle, null).at, "a2");
});

test("while an answer is being written only the request is carried over", () => {
  const point = forkPoint([...settledTalk, user("u3", "a2", "길게 써")], { ...idle, running: true }, null);
  assert.equal(point.at, "u3");
  assert.deepEqual(leftText(point.coverage.left), ["지금 쓰고 있는 답"]);
});

test("cloning from a request stops before it and hands its text over", () => {
  const point = forkPoint(settledTalk, idle, "u2");
  assert.equal(point.at, "a1");
  assert.equal(point.draft, "둘째 요청");
  assert.deepEqual(leftText(point.coverage.left), ["이 뒤의 요청 1개와 그 답"]);
  assert.equal(forkPoint(settledTalk, idle, "u1").at, null);
});

test("cloning from an answer includes it", () => {
  const point = forkPoint(settledTalk, idle, "a1");
  assert.equal(point.at, "a1");
  assert.equal(point.draft, null);
  assert.deepEqual([...point.kept], ["a1", "u1"].reverse());
});

test("a slash command goes back to the input as it was typed", () => {
  const entries = [user("u1", null, "<command-name>/review</command-name>\n<command-args>main</command-args>")];
  assert.equal(forkPoint(entries, idle, "u1").draft, "/review main");
});

test("a message outside the current branch is refused", () => {
  assert.throws(() => forkPoint(settledTalk, { ...idle, limit: "a1" }, "a2"), ForkPointError);
  assert.throws(() => forkPoint(settledTalk, idle, "없음"), ForkPointError);
});

test("a point before a compaction is marked", () => {
  const boundary = { uuid: "c1", parentUuid: null, logicalParentUuid: "a2", type: "system", subtype: "compact_boundary" };
  const entries = [...settledTalk, boundary, user("u3", "c1", "셋째"), claude("a3", "u3", "m3", text("셋째 답"))];
  assert.equal(forkPoint(entries, idle, "a1").compacted, true);
  assert.equal(forkPoint(entries, idle, null).compacted, false);
});

test("parallel tool results outside the parent chain are kept", () => {
  const entries = [user("u1", null, "둘 다"), claude("a1", "u1", "m1", tool("t1")), claude("a2", "a1", "m1", tool("t2")), user("r1", "a1", result("t1")), user("r2", "a2", result("t2")), claude("a3", "r2", "m2", text("끝"))];
  assert.equal(keptUuids(entries, "a3").has("r1"), true);
});

test("clone names stay unique and do not pile up", () => {
  assert.equal(cloneName("할 일 앱", new Set()), "할 일 앱 (복제)");
  assert.equal(cloneName("할 일 앱 (복제)", new Set(["할 일 앱 (복제)"])), "할 일 앱 (복제 2)");
  assert.equal(cloneName("할 일 앱", new Set(["할 일 앱 (복제)", "할 일 앱 (복제 2)"])), "할 일 앱 (복제 3)");
});

test("the note names the source and what stayed behind", () => {
  const { coverage } = forkPoint([...settledTalk, user("u3", "a2", "길게 써")], { ...idle, running: true }, null);
  assert.match(forkNote("할 일 앱", coverage, false), /「할 일 앱」에서 복제한[\s\S]*일하는 중에 복제해서 넘어오지 않은 것: 지금 쓰고 있는 답$/);
});

test("a compaction whose parent was never written does not cut the talk", () => {
  const boundary = { uuid: "c1", parentUuid: null, logicalParentUuid: "gone", type: "system", subtype: "compact_boundary" };
  const entries = [...settledTalk, boundary, user("u3", "c1", "셋째 요청"), claude("a3", "u3", "m3", text("셋째 답"))];
  assert.equal(forkPoint(entries, idle, null).coverage.prompts, 3);
  assert.equal(forkPoint(entries, idle, "a1").at, "a1");
});

test("a light entry drops what a clone does not read and keeps the to-do calls", () => {
  const calls = new Set<string>();
  const use = lightEntry(claude("a1", null, "m1", { type: "thinking", thinking: "긴 생각" }, { ...tool("t1"), input: { command: "ls" } }, { ...tool("t2", "TaskCreate"), input: { subject: "읽기" } }), calls);
  assert.deepEqual(use.message, { id: "m1", content: [{ type: "thinking" }, tool("t1"), { ...tool("t2", "TaskCreate"), input: { subject: "읽기" } }] });
  const big = { ...user("r1", "a1", [{ ...result("t1")[0], content: "긴 결과" }]), toolUseResult: { stdout: "긴 결과" } };
  assert.deepEqual(lightEntry(big, calls).message!.content, result("t1"));
  assert.equal("toolUseResult" in lightEntry(big, calls), false);
  const made = { ...user("r2", "a1", [{ ...result("t2")[0], content: "Task #1 created successfully: 읽기" }]), toolUseResult: { task: { id: "1" } } };
  assert.deepEqual(lightEntry(made, calls).toolUseResult, { task: { id: "1" } });
  assert.deepEqual(lightEntry(user("u1", null, [text("그림"), { type: "image", source: { data: "AAAA" } }]), calls).message!.content, [text("그림"), { type: "image" }]);
});
