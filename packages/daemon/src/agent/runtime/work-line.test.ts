import assert from "node:assert/strict";
import { test } from "node:test";
import { setTalkPatterns, type AgentUiMessage } from "@handler/shared";
import { FAILED, recentTalk, remakeAt } from "./work-line.js";

setTalkPatterns([{ routine: "소식.*다시 켰" }]);

const said = (seq: number, text: string): AgentUiMessage => ({ seq, message: { type: "user", uuid: `u${seq}`, origin: { kind: "human" }, message: { content: text } } });
const answered = (seq: number, text: string): AgentUiMessage => ({ seq, message: { type: "assistant", uuid: `a${seq}`, message: { content: [{ type: "text", text }] } } });

test("the talk remembers the last thing the user said and the last answer that says something", () => {
  const talk = recentTalk([said(1, "표를 고쳐줘"), answered(2, "표를 고쳤습니다."), answered(3, "소식 알림을 다시 켰습니다.")])!;
  assert.deepEqual([talk.key, talk.answer], ["u1", "a2"]);
  assert.deepEqual(talk.lines, ["사용자: 표를 고쳐줘", "주 대화: 표를 고쳤습니다."]);
});

test("a line is made again at once for a new request, and half an hour later for new answers", () => {
  const talk = { key: "u1", answer: "a9", lines: [] };
  assert.equal(remakeAt(talk, undefined), 0);
  assert.equal(remakeAt(talk, { key: "u0", answer: "a9", at: 1000, text: "x" }), 0);
  assert.equal(remakeAt(talk, { key: "u1", answer: "a9", at: 1000, text: "x" }), Infinity);
  assert.equal(remakeAt(talk, { key: "u1", answer: "a2", at: 1000, text: "x" }), 1000 + 30 * 60_000);
  assert.equal(remakeAt(talk, { key: "u1", answer: FAILED, at: 1000, text: null }), 1000 + 30 * 60_000);
  assert.equal(remakeAt({ ...talk, key: "" }, { key: "u1", answer: "a9", text: "x" }), Infinity);
});
