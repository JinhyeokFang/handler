import assert from "node:assert/strict";
import { test } from "node:test";
import { applyTodo, deliveryText, emptyTodos, finishSent, markSent, parseMarkers, parseTodoOp, propose, publicTodos, rebindSent, reopenSent } from "./todos.js";

test("markers count only at the head of a line outside code", () => {
  assert.deepEqual(parseMarkers("끝났습니다.\n[todo] 문서 고치기\n- **[proposal]** 표 나누기\n글 안의 [todo] 는 아님\n```\n[todo] 예시\n```"), ["문서 고치기", "표 나누기"]);
});

test("a proposal is added once and becomes a todo when approved", () => {
  let list = propose(emptyTodos(), ["문서  고치기", "문서 고치기"]);
  assert.equal(list.items.length, 1);
  assert.equal(propose(list, ["문서 고치기"]), list);
  list = applyTodo(list, { approve: list.items[0]!.id });
  assert.equal(list.items[0]!.status, "todo");
});

test("a sent todo is done when another user turn begins and reopens when cancelled", () => {
  const added = applyTodo(emptyTodos(), { add: " 첫째 " });
  const sent = markSent(added, added.items[0]!.id, "m1");
  assert.equal(finishSent(sent, new Set(["m1"])), sent);
  assert.equal(finishSent(sent, new Set(["m2"])).items[0]!.status, "done");
  assert.equal(reopenSent(sent, "m1").items[0]!.status, "todo");
  assert.equal(reopenSent(sent, "other"), sent);
  assert.equal(rebindSent(sent, "m1", "m9").items[0]!.message_uuid, "m9");
  assert.equal("message_uuid" in publicTodos(sent).items[0]!, false);
});

test("move places an item at the given index", () => {
  let list = emptyTodos();
  for (const add of ["1", "2", "3"]) list = applyTodo(list, { add });
  assert.deepEqual(applyTodo(list, { move: { id: list.items[2]!.id, to: 0 } }).items.map((item) => item.text), ["3", "1", "2"]);
});

test("unknown or malformed ops are rejected", () => {
  assert.deepEqual(parseTodoOp({ add: "일" }), { add: "일" });
  assert.equal(parseTodoOp({ add: " " }), null);
  assert.equal(parseTodoOp({ add: "일", auto: true }), null);
  assert.equal(parseTodoOp({ move: { id: "a" } }), null);
});

test("commands are sent as they are", () => {
  assert.equal(deliveryText("/compact"), "/compact");
  assert.match(deliveryText("문서 고치기"), /^문서 고치기\n\n\(Handler 할 일/);
});
