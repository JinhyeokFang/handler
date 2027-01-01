import assert from "node:assert/strict";
import { test } from "node:test";
import { hookAnswers, replayedMessages, withoutHooks } from "./held-process.js";

test("replay keeps conversation messages and drops transport frames and cut lines", () => {
  const lines = [{ type: "assistant", uuid: "a" }, { type: "stream_event" }, { type: "stream_event", event: { type: "assistant", text: "\n" }, uuid: "s" }, { type: "control_request" }, { type: "keep_alive" }, { type: "result", uuid: "r" }].map((line) => JSON.stringify(line));
  const replay = Buffer.from(`t_cut"}\n${lines.join("\n")}\n{"type":"assi`);
  assert.deepEqual(replayedMessages(replay).map((message) => message.uuid), ["a", "r"]);
});

test("empty answers are made only for hooks that fell behind", () => {
  const hook = (id: string) => ({ type: "control_request", request_id: id, request: { subtype: "hook_callback", callback_id: "hook_0", input: { prompt: "안녕" } } });
  const lines = [hook("h1"), { type: "control_request", request_id: "p1", request: { subtype: "can_use_tool" } }, { type: "assistant", message: { content: JSON.stringify(hook("x")) } }, hook("h2")].map((line) => JSON.stringify(line));
  const answers = hookAnswers(Buffer.from(`${lines.join("\n")}\n{"type":"control_request","request_id":"cut","request":{"subtype":"hook_callback"`));
  assert.deepEqual(answers.trim().split("\n").map((line) => JSON.parse(line).response), ["h1", "h2"].map((id) => ({ subtype: "success", request_id: id, response: {} })));
  assert.equal(hookAnswers(Buffer.alloc(0)), "");
});

test("the hook list is left out only of the initialize sent when reconnecting", () => {
  const line = (message: object) => Buffer.from(`${JSON.stringify(message)}\n`);
  const initialize = { request_id: "i1", type: "control_request", request: { subtype: "initialize", hooks: { UserPromptSubmit: [{ hookCallbackIds: ["hook_0"] }] }, promptSuggestions: true } };
  assert.deepEqual(JSON.parse(withoutHooks(line(initialize)).toString("utf8")), { request_id: "i1", type: "control_request", request: { subtype: "initialize", promptSuggestions: true } });
  for (const other of [{ type: "user", message: { content: JSON.stringify(initialize) } }, { type: "control_response", response: { subtype: "initialize", hooks: 1 } }]) {
    const sent = line(other);
    assert.equal(withoutHooks(sent), sent);
  }
});
