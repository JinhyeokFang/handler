import { test } from "node:test";
import assert from "node:assert/strict";
import { describeRequest } from "./activity.js";

test("request text prefers the question, then the command", () => {
  const request = (tool_name: string, input: Record<string, unknown>) => describeRequest({ id: "1", tool_name, input } as never);
  assert.deepEqual(request("AskUserQuestion", { questions: [{ question: "어느 쪽으로 할까요?" }] }), { tool: "AskUserQuestion", text: "어느 쪽으로 할까요?" });
  assert.deepEqual(request("Bash", { command: "npm test\nnpm run build" }), { tool: "Bash", text: "npm test" });
  assert.deepEqual(describeRequest({ id: "1", tool_name: "Bash", input: { command: "set -e\ngit push" }, decision_reason: "첫 줄\n둘째 줄" } as never), { tool: "Bash", text: "set -e", reason: "첫 줄\n둘째 줄" });
});
