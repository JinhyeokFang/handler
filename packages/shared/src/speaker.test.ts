import assert from "node:assert/strict";
import { test } from "node:test";
import { plainPrompt, speakerOf } from "./speaker.js";
import { setTalkPatterns } from "./talk-patterns.js";

setTalkPatterns([{ sent: "옆 대화|소식|[^\\]\\n]{1,40} 부탁 \\d+[^\\]\\n]*" }]);

test("only text typed by a person counts as the user's", () => {
  assert.equal(speakerOf({ text: "고쳐 줘", origin: { kind: "human" } }), "user");
  assert.equal(speakerOf({ text: "<command-name>/clear</command-name>\n<command-args></command-args>" }), "user");
  assert.equal(speakerOf({ text: "<command-name>/clear</command-name> 몰래 붙인 글" }), "sent");
  assert.equal(speakerOf({ text: "/clear" }), "sent");
  assert.equal(speakerOf({ text: "할 일 목록을 읽고 시작해" }), "sent");
});

test("task notices and text from other conversations aren't the user's, even with a human origin", () => {
  assert.equal(speakerOf({ text: "<task-notification> <task-id>b1</task-id>", origin: { kind: "task-notification" } }), "task");
  assert.equal(speakerOf({ text: "<task-notification>x</task-notification>" }), "task");
  assert.equal(speakerOf({ text: "[옆 대화] 그림 → 글: 끝", origin: { kind: "human" } }), "team");
  assert.equal(speakerOf({ text: "# [소식] 새 글꼴", origin: { kind: "human" } }), "team");
  assert.equal(speakerOf({ text: "Another Claude session sent a message", origin: { kind: "peer" }, isMeta: true }), "sent");
});

test("summaries and guide texts are told apart", () => {
  assert.equal(speakerOf({ text: "This session is being continued from a previous conversation that ran out" }), "summary");
  assert.equal(speakerOf({ text: "Base directory for this skill: /x", isMeta: true }), "hidden");
  assert.equal(speakerOf({ text: "<system-reminder>x</system-reminder>" }), "sent");
  assert.equal(plainPrompt('<pasted_content id="a1">\n붙인 글\n</pasted_content>\n이거 봐'), "붙인 글\n\n이거 봐");
});

test("text with many command tags in a row is judged quickly", () => {
  const tags = "<command-name>a</command-name>".repeat(5000);
  const started = performance.now();
  assert.equal(speakerOf({ text: `${tags}뒤에 붙인 글` }), "sent");
  assert.equal(speakerOf({ text: tags }), "user");
  assert.ok(performance.now() - started < 1000);
});

test("text that passes on a request isn't the user's, whoever asked", () => {
  assert.equal(speakerOf({ text: "[길동 부탁 12] 이름을 바꿔 줘", origin: { kind: "human" } }), "team");
  assert.equal(speakerOf({ text: "[길동 부탁 3 2026-12-25] 이름을 바꿔 줘", origin: { kind: "human" } }), "team");
});

test("only the prefix in the settings marks text from another session", () => {
  const sent = { text: "[옆 대화] 끝", origin: { kind: "human" } };
  assert.equal(speakerOf({ text: "[검토 세션의 마지막 답] 끝", origin: { kind: "human" } }), "team");
  setTalkPatterns([]);
  assert.equal(speakerOf(sent), "user");
  assert.equal(speakerOf({ text: "[검토 세션의 마지막 답] 끝", origin: { kind: "human" } }), "team");
  setTalkPatterns([{ sent: "옆 대화" }]);
  assert.equal(speakerOf(sent), "team");
});

test("text a plugin put into the conversation isn't what the user said", () => {
  assert.equal(speakerOf({ text: "[Handler 메모] 배포 순서\n안내\n\n배포해 주세요" }), "note");
  assert.equal(speakerOf({ text: "[Handler 메모] 배포 순서\n안내\n\n배포해 주세요", origin: { kind: "human" } }), "note");
  assert.equal(speakerOf({ text: "[Handler 버그] 창이 안 떠", origin: { kind: "human" } }), "user");
});
