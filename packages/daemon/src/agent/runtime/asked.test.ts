import assert from "node:assert/strict";
import { test } from "node:test";
import { quoted } from "@handler/shared";
import { askedPart, readTurn, typedTurn } from "./asked.js";

let count = 0;
const at = () => new Date(Date.parse("2026-12-25T00:00:00Z") + (count += 1) * 60_000).toISOString();
const wrap = (message: object) => ({ message: { uuid: `m${count + 1}`, timestamp: at(), ...message } });
const answer = (text: string) => wrap({ type: "assistant", message: { content: [{ type: "text", text }] } });
const tool = () => wrap({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: {} }] } });
const toolResult = () => wrap({ type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } });
const said = (text: string) => wrap({ type: "user", origin: { kind: "human" }, message: { content: text } });
const notice = () => wrap({ type: "user", origin: { kind: "task-notification" }, message: { content: "<task-notification>끝</task-notification>" } });
const result = () => ({ message: { type: "result" } });
const lines = (messages: { message: unknown }[], running = false, queued: string[] = []) => readTurn(messages, running, queued).asks.map((ask) => ask.line);
const line = (text: string) => askedPart(text)?.line ?? null;

test("the last paragraph asks with a question mark or by asking for a decision", () => {
  assert.equal(line("고쳤습니다.\n\n테스트 12개가 통과했습니다. 이대로 커밋하고 push까지 진행해서 PR을 올릴까요?"), "이대로 커밋하고 push까지 진행해서 PR을 올릴까요?");
  assert.equal(line("고쳤습니다. 커밋할까요?"), "고쳤습니다. 커밋할까요?");
  assert.equal(line("목록 정렬과 색 고르기 가운데 무엇을 먼저 합칠지 정해 주세요."), "목록 정렬과 색 고르기 가운데 무엇을 먼저 합칠지 정해 주세요.");
  assert.equal(line("비 알림의 문구는 길동 님의 답을 기다리고 있습니다."), "비 알림의 문구는 길동 님의 답을 기다리고 있습니다.");
  assert.equal(line("커밋할까요?\n\n지금 옆 탭에서 시험이 돌고 있습니다."), null);
  assert.equal(line("끝나면 알려 드리겠습니다."), null);
  assert.equal(line("대시보드의 「답을 기다리는 것」을 앱에 넣고 있습니다."), null);
  assert.equal(line("「커밋할까요?」 같은 말이 묻힙니다."), null);
  assert.equal(line("「시안 B」로 정할까요?"), "「시안 B」로 정할까요?");
});

test("an offer, a quote and a draft in a code block do not ask", () => {
  assert.equal(line("어두운 배경을 원하시면 말씀해 주세요."), null);
  assert.equal(line("목록에 더할 도시가 있으면 말씀해 주세요."), null);
  assert.equal(line("> 끝난 할 일은 한꺼번에 지우면 안 될까?"), null);
  assert.equal(line("새 도시는 목록 맨 아래에 두고, 다르게 하시려면 말씀해 주세요."), null);
  assert.equal(line("탭 두 개가 아직 그림을 그리는 중입니다. 지금 정하실 일은 없습니다."), null);
  assert.equal(line("초안입니다.\n\n```\n수정자를 알려 주세요.\n```"), null);
});

test("a list at the end keeps the paragraph that introduces it", () => {
  const part = askedPart("끝났습니다.\n\n정해 주실 것은 두 가지입니다.\n\n1. 문구만 고칠지\n2. 지금 고칠지");
  assert.equal(part?.text, "정해 주실 것은 두 가지입니다.\n\n1. 문구만 고칠지\n2. 지금 고칠지");
  assert.equal(part?.line, "정해 주실 것은 두 가지입니다. 1. 문구만 고칠지 2. 지금 고칠지");
});

test("a question stays until the user speaks, even when notices start new turns", () => {
  const asked = [said("고쳐 줘"), tool(), toolResult(), answer("커밋할까요?"), result()];
  assert.deepEqual(lines(asked, false), ["커밋할까요?"]);
  const buried = [...asked, notice(), answer("다 쓴 탭을 닫았습니다."), result()];
  assert.deepEqual(lines(buried, false), ["커밋할까요?"]);
  assert.deepEqual(lines([...buried, notice(), tool()], true), ["커밋할까요?"]);
  assert.deepEqual(lines([...buried, said("ㅇㅇ")], true), []);
  assert.deepEqual(lines([...buried, wrap({ type: "user", origin: { kind: "human" }, message: { content: [{ type: "image" }] } })], true), []);
  assert.deepEqual(lines([...buried, wrap({ type: "user", message: { content: "<bash-input>ls</bash-input>" } })], false), ["커밋할까요?"]);
});

const COMMIT = "할 일 정렬을 고쳤습니다.\n\n이대로 커밋하고 develop 으로 PR을 올릴까요?";
const DATE = "새 아이콘을 그려 두었습니다.\n\n날씨 화면에 쓸 글꼴을 골라 주세요.";
const both = () => [said("고쳐 줘"), answer(COMMIT), result(), notice(), answer(DATE), result()];

test("different questions all stay, the oldest first", () => {
  assert.deepEqual(lines(both()), ["이대로 커밋하고 develop 으로 PR을 올릴까요?", "날씨 화면에 쓸 글꼴을 골라 주세요."]);
  assert.deepEqual(lines([...both(), said("ㅇㅇ")]), []);
});

test("asking the same thing again keeps the last wording, the first time and the id", () => {
  const messages = [...both(), notice(), answer("다 쓴 탭을 닫았습니다.\n\ndevelop 으로 PR을 올릴지는 아직 답을 기다리고 있습니다."), result()];
  const { asks } = readTurn(messages, false);
  assert.deepEqual(asks.map((ask) => ask.line), ["날씨 화면에 쓸 글꼴을 골라 주세요.", "develop 으로 PR을 올릴지는 아직 답을 기다리고 있습니다."]);
  const first = messages[1]!.message as { uuid: string; timestamp: string };
  assert.deepEqual([asks[1]!.id, asks[1]!.at], [first.uuid, first.timestamp]);
  assert.notEqual(asks[1]!.uuid, first.uuid);
});

test("a question that lists every earlier one replaces them", () => {
  const list = "정해 주실 것은 두 가지입니다.\n\n1. 커밋하고 develop 으로 PR을 올릴까요?\n2. 날씨 화면에 쓸 글꼴을 골라 주세요.";
  assert.equal(readTurn([...both(), notice(), answer(list), result()], false).asks.length, 1);
});

test("an answer that quotes one question leaves the others", () => {
  const commit = "이대로 커밋하고 develop 으로 PR을 올릴까요?";
  assert.deepEqual(lines([...both(), said(quoted(commit, "네"))], true), ["날씨 화면에 쓸 글꼴을 골라 주세요."]);
  assert.deepEqual(lines([...both(), said(quoted(commit, "네")), answer("PR을 올렸습니다."), result(), said(quoted("날씨 화면에 쓸 글꼴을 골라 주세요.", "고딕"))], true), []);
  assert.deepEqual(lines([...both(), notice(), answer("develop 으로 PR을 올릴지는 아직 답을 기다리고 있습니다."), result(), said(quoted(commit, "네"))], true), ["날씨 화면에 쓸 글꼴을 골라 주세요."]);
  assert.deepEqual(lines([...both(), said(quoted("다른 문서에서 가져온 글", "이거 봐"))], true), []);
});

test("an answer waiting in the queue counts as an answer", () => {
  assert.deepEqual(lines(both(), true, [quoted("날씨 화면에 쓸 글꼴을 골라 주세요.", "고딕")]), ["이대로 커밋하고 develop 으로 PR을 올릴까요?"]);
  assert.deepEqual(lines(both(), true, ["둘 다 네"]), []);
});

test("text before a tool or in a turn that still runs is not an answer yet", () => {
  assert.deepEqual(lines([said("고쳐 줘"), answer("무엇이 문제일까요?"), tool(), toolResult()], false), []);
  assert.deepEqual(lines([said("고쳐 줘"), answer("무엇이 문제일까요?")], true), []);
  assert.deepEqual(lines([said("고쳐 줘"), answer("무엇이 문제일까요?"), wrap({ type: "user", message: { content: "[Request interrupted by user]" } })], false), []);
});

test("a running turn starts at the message that began it", () => {
  const first = said("고쳐 줘");
  assert.equal(readTurn([first, tool(), toolResult(), answer("보는 중")], true).since, first.message.timestamp);
  const next = notice();
  assert.equal(readTurn([first, answer("끝"), result(), next, tool(), toolResult()], true).since, next.message.timestamp);
  assert.equal(readTurn([first, answer("끝"), next, tool(), toolResult()], true).since, next.message.timestamp);
  assert.equal(readTurn([first, answer("끝"), result()], false).since, null);
});

test("a turn is the user's when a typed message is in it, not in the turn before", () => {
  const sent = () => wrap({ type: "user", message: { content: "[옆 대화] 확인해 주세요" } });
  assert.equal(typedTurn([said("고쳐 줘"), tool(), toolResult()]), true);
  assert.equal(typedTurn([said("고쳐 줘"), tool(), toolResult(), notice(), tool(), toolResult()]), true);
  assert.equal(typedTurn([sent(), tool(), toolResult(), answer("끝")]), false);
  assert.equal(typedTurn([said("고쳐 줘"), answer("끝"), result(), sent(), tool(), toolResult()]), false);
  assert.equal(typedTurn([said("고쳐 줘"), answer("끝"), sent(), tool(), toolResult()]), false);
  assert.equal(typedTurn([said("고쳐 줘"), answer("끝"), result()]), true);
  assert.equal(typedTurn([]), false);
});
