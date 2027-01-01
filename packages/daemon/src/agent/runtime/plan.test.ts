import assert from "node:assert/strict";
import { test } from "node:test";
import { PlanTracker } from "./plan.js";

const call = (id: string, name: string, input: unknown, parent: string | null = null) => ({ type: "assistant", parent_tool_use_id: parent, message: { content: [{ type: "tool_use", id, name, input }] } });
const answer = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] }, ...extra });
const statuses = (plan: PlanTracker) => plan.list().map(({ id, text, status }) => `${id} ${text} ${status}`);

test("task tools build the list from their structured results or from their text", () => {
  const plan = new PlanTracker();
  plan.apply(call("c1", "TaskCreate", { subject: "읽기", activeForm: "읽는 중" }));
  assert.deepEqual(plan.list(), []);
  plan.apply(answer("c1", "Task #1 created successfully: 읽기", { tool_use_result: { task: { id: "1", subject: "읽기" } } }));
  plan.apply(call("c2", "TaskCreate", { subject: "고치기" }));
  plan.apply(answer("c2", "Task #2 created successfully: 고치기"));
  plan.apply(call("u1", "TaskUpdate", { taskId: "1", status: "in_progress" }));
  plan.apply(answer("u1", "Updated task #1 status"));
  assert.deepEqual(statuses(plan), ["1 읽기 in_progress", "2 고치기 pending"]);
  assert.equal(plan.list()[0]!.active, "읽는 중");
  plan.apply(call("u2", "TaskUpdate", { taskId: "2", status: "deleted" }));
  plan.apply(answer("u2", "Updated task #2 deleted"));
  assert.deepEqual(statuses(plan), ["1 읽기 in_progress"]);
});

test("TodoWrite replaces the list, a subagent's list is left out and a reset empties it", () => {
  const plan = new PlanTracker();
  plan.apply(call("w1", "TodoWrite", { todos: [{ content: "시험", status: "in_progress", activeForm: "시험하는 중" }] }));
  plan.apply(call("w2", "TodoWrite", { todos: [] }, "agent"));
  assert.deepEqual(statuses(plan), ["1 시험 in_progress"]);
  plan.apply({ type: "conversation_reset" });
  assert.deepEqual(plan.list(), []);
});

test("a rewind counts again from what came before the loaded messages", () => {
  const plan = new PlanTracker();
  plan.begin([call("c1", "TaskCreate", { subject: "먼저" }), answer("c1", "Task #1 created successfully: 먼저", { toolUseResult: { task: { id: "1", subject: "먼저" } } })]);
  const later = [call("c2", "TaskCreate", { subject: "나중" }), answer("c2", "Task #2 created successfully: 나중")];
  for (const message of later) plan.apply(message);
  assert.equal(plan.list().length, 2);
  plan.rebuild([]);
  assert.deepEqual(statuses(plan), ["1 먼저 pending"]);
});
