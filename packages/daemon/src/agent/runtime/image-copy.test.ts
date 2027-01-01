import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutCopies } from "./image-copy.js";

test("a picture that was read stays only in the tool result, without its extra copy", () => {
  const content = [{ type: "tool_result", tool_use_id: "t", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }] }];
  const message = { type: "user", message: { content }, tool_use_result: { type: "image", file: { base64: "AAAA", type: "image/png", originalSize: 3 } } };
  assert.deepEqual(withoutCopies(message), { type: "user", message: { content }, tool_use_result: { type: "image", file: { type: "image/png", originalSize: 3 } } });
  assert.equal(message.tool_use_result.file.base64, "AAAA");
});

test("the full old content of an edited file is left out and the edited part stays", () => {
  const patch = [{ oldStart: 1, lines: ["-a", "+b"] }];
  assert.deepEqual(withoutCopies({ type: "user", tool_use_result: { filePath: "/a", originalFile: "a", structuredPatch: patch } }), { type: "user", tool_use_result: { filePath: "/a", structuredPatch: patch } });
});

test("other results stay as they are", () => {
  for (const message of [{ type: "user", tool_use_result: { type: "text", file: { content: "a" } } }, { type: "user", tool_use_result: "글" }, { type: "assistant" }]) assert.equal(withoutCopies(message), message);
});
