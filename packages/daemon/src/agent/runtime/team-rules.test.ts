import assert from "node:assert/strict";
import { test } from "node:test";
import { handover, noRules, openedWith, summarized, typedPrompt, type HandedRules } from "./team-rules.js";

const team = (rules: string | null, covered = true) => ({ prompt: rules, rules, covered });

function told(handed: HandedRules, rules: string | null): HandedRules {
  const next = handover(handed, rules);
  assert.ok(next);
  return { ...handed, told: next.mark };
}

test("a session opened without rules gets rules turned on later only once", () => {
  const opened = openedWith(noRules(), team(null), true);
  assert.equal(handover(opened, null), null);
  assert.match(handover(opened, "규칙 A")!.text, /규칙 A$/);
  assert.equal(handover(told(opened, "규칙 A"), "규칙 A"), null);
});

test("rules given in the system prompt aren't given again after a summary", () => {
  const opened = openedWith(noRules(), team("규칙 A"), true);
  assert.equal(handover(opened, "규칙 A"), null);
  assert.equal(handover(summarized(opened, "b1"), "규칙 A"), null);
});

test("changed and removed rules are given once, and again after a summary", () => {
  const opened = openedWith(noRules(), team("규칙 A"), true);
  const changed = told(opened, "규칙 B");
  assert.equal(handover(changed, "규칙 B"), null);
  assert.ok(handover(summarized(changed, "b1"), "규칙 B"));
  const off = told(changed, null);
  assert.match(handover(changed, null)!.text, /이제 따르지 않는다/);
  assert.equal(handover(off, null), null);
  assert.ok(handover(summarized(off, "b2"), null));
  assert.ok(handover(off, "규칙 A"));
});

test("reading a summary again doesn't forget what was given", () => {
  const after = told(summarized(told(noRules(), "규칙 A"), "b1"), "규칙 A");
  assert.equal(handover(summarized(after, "b1"), "규칙 A"), null);
});

test("a session opened with another system prompt or for another step counts as not having the workspace rules", () => {
  assert.ok(handover(openedWith(noRules(), team("규칙 A"), false), "규칙 A"));
  assert.ok(handover(openedWith(noRules(), team("규칙 A", false), true), "규칙 A"));
});

test("a restarted session remembers that rules were turned off in the conversation", () => {
  const off = told(openedWith(noRules(), team("규칙 A"), true), null);
  assert.ok(handover(openedWith(off, team("규칙 A"), true), "규칙 A"));
});

test("long rules come with a line that asks to read the file", () => {
  assert.match(handover(noRules(), "가".repeat(10_000))!.text, /파일을 Read 로 끝까지/);
  assert.doesNotMatch(handover(noRules(), "가".repeat(9_000))!.text, /파일을 Read 로 끝까지/);
});

test("rules are given only with messages typed by a person", () => {
  const sent = (content: unknown, human: boolean, more: object = {}) => ({ type: "user", message: { role: "user", content }, ...(human ? { origin: { kind: "human" } } : {}), ...more });
  const image = { type: "image", source: {} };
  assert.equal(typedPrompt([sent("이어서 해줘 ", true)], "이어서 해줘"), true);
  assert.equal(typedPrompt([sent("이어서 해줘", true), sent("이어서 해줘", false)], "이어서 해줘"), false);
  assert.equal(typedPrompt([sent("[Handler 자동 메시지] 이어서", false)], "[Handler 자동 메시지] 이어서"), false);
  assert.equal(typedPrompt([sent([image], true), sent([{ type: "tool_result", content: "" }], false)], ""), true);
  assert.equal(typedPrompt([sent([image, { type: "text", text: "  무슨 색?\n" }], true)], "무슨 색?"), true);
  assert.equal(typedPrompt([sent("이어서 해줘", true)], "<task-notification>끝남</task-notification>"), false);
});

test("starting claude again clears the record of its hooks", () => {
  assert.equal(openedWith({ ...noRules(), hooked: "1 UserPromptSubmit" }, team(null), true).hooked, null);
  assert.equal(summarized({ ...noRules(), hooked: "1 UserPromptSubmit" }, "b1").hooked, "1 UserPromptSubmit");
});

test("messages typed in a row and joined into one still count as typed", () => {
  const said = (text: string, kind: string) => ({ type: "user", message: { content: text }, origin: { kind } });
  const answer = { type: "assistant", message: { content: [{ type: "text", text: "네" }] } };
  const sent = [said("앞의 말", "human"), answer, said("첫째", "human"), said("둘째  줄", "human"), said("알림", "task-notification")];
  assert.equal(typedPrompt(sent, "첫째\n둘째 줄"), true);
  assert.equal(typedPrompt(sent, "둘째 줄\n알림"), true);
  assert.equal(typedPrompt(sent, "알림"), false);
  assert.equal(typedPrompt(sent, "첫째\n알림"), false);
});
