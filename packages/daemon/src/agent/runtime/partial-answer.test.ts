import assert from "node:assert/strict";
import { test } from "node:test";
import { PartialAnswer } from "./partial-answer.js";

const stream = (event: object, parent: string | null = null) => ({ type: "stream_event", parent_tool_use_id: parent, event });
const start = stream({ type: "message_start", message: { id: "m1" } });
const block = (index: number, type: string) => stream({ type: "content_block_start", index, content_block: { type } });
const write = (index: number, text: string) => stream({ type: "content_block_delta", index, delta: { type: "text_delta", text } });

test("the pieces written so far are joined into one", () => {
  const partial = new PartialAnswer();
  for (const message of [start, block(0, "text"), write(0, "안녕"), write(0, "하세요")]) partial.apply(message);
  const messages = partial.messages();
  assert.equal(messages.length, 3);
  assert.equal(messages[2]!.event.delta.text, "안녕하세요");
});

test("a finished block is left to its recorded message", () => {
  const partial = new PartialAnswer();
  for (const message of [start, block(0, "text"), write(0, "끝"), { type: "assistant", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "끝" }] } }]) partial.apply(message);
  assert.deepEqual(partial.messages(), [start]);
  partial.apply(stream({ type: "content_block_stop", index: 0 }));
  partial.apply(block(1, "text"));
  assert.equal(partial.messages().length, 2);
});

test("nothing is left after the turn ends", () => {
  const partial = new PartialAnswer();
  for (const message of [start, block(0, "text"), write(0, "중간"), { type: "result" }]) partial.apply(message);
  assert.deepEqual(partial.messages(), []);
});
