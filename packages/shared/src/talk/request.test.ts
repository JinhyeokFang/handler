import assert from "node:assert/strict";
import { test } from "node:test";
import { changedFiles, givenEdits, requestShape } from "./request.js";

const choices = [{ id: "yes", name: "Allow", kind: "allow" as const }];
const change = { path: "/work/a.ts", hunks: [{ lines: ["+one"] }] };
const shape = (tool_name: string, input: Record<string, unknown>, more: object = {}) => requestShape({ tool_name, input, ...more });

test("a tool we do not know shows everything it was given", () => {
  const input = { changes: [change], hunks: [{ lines: ["+two"] }], file_path: "/x", old_string: "a", new_string: "b", target: "production" };
  for (const more of [{}, { choices }]) assert.deepEqual(shape("mcp__files__apply", input, more), { kind: "plain", changes: [], look: [], rest: input });
  assert.deepEqual(shape("Task", { prompt: "go", description: "it" }).rest, { prompt: "go", description: "it" });
});

test("changes are only drawn as changes when they come from an agent we translate", () => {
  assert.deepEqual(shape("Edit", { file_path: "/work/a.ts", changes: [change] }, { choices }), { kind: "changes", changes: [change], look: [], rest: {} });
  assert.deepEqual(shape("Edit", { file_path: "/work/a.ts", changes: [change] }).rest, { changes: [change] });
  for (const odd of ["text", [null], [{ path: 1, hunks: [] }], [{ path: "/a" }], [{ ...change, more: 1 }], [{ path: "/a", hunks: [{ lines: [1] }] }]]) assert.deepEqual(shape("Edit", { changes: odd }, { choices }).rest, { changes: odd });
});

test("what the usual drawing has no place for is left over", () => {
  assert.deepEqual(shape("Bash", { command: "ls", description: "list", timeout: 5, run_in_background: false }).rest, { timeout: 5, run_in_background: false });
  assert.deepEqual(shape("Bash", { command: ["ls"], description: "list" }), { kind: "plain", changes: [], look: [], rest: { command: ["ls"], description: "list" } });
  assert.deepEqual(shape("Edit", { file_path: "/a", old_string: "a", new_string: "b", replace_all: false, content: "c" }).rest, { content: "c" });
  assert.deepEqual(shape("Edit", { file_path: "/a", old_string: "a", new_string: "b", replace_all: true }).rest, { replace_all: true });
  assert.deepEqual(shape("Read", { file_path: "/a", limit: 3 }), { kind: "look", changes: [], look: [{ value: "/a", path: true }], rest: { limit: 3 } });
  assert.deepEqual(shape("Grep", { pattern: 3, path: "/a" }).rest, { pattern: 3, path: "/a" });
});

test("what an agent added is shown by name, also when the name is taken", () => {
  assert.deepEqual(shape("Bash", { command: "ls", timeout: 1, received: { timeout: 2, grantRoot: "/work" } }, { choices }).rest, { timeout: 1, "received.timeout": 2, grantRoot: "/work" });
  assert.deepEqual(shape("Bash", { command: "ls", received: { a: 1 } }).rest, { received: { a: 1 } });
  assert.deepEqual(shape("Edit", { file_path: "/work", changes: [], received: { grantRoot: "/work" } }, { choices }), { kind: "look", changes: [], look: [{ value: "/work", path: true }], rest: { grantRoot: "/work" } });
});

test("several edits are drawn only when every one is plain", () => {
  const edit = { old_string: "a", new_string: "b" };
  assert.deepEqual(givenEdits("MultiEdit", { edits: [edit] }), [{ lines: ["-a", "+b"] }]);
  assert.equal(givenEdits("MultiEdit", { edits: [edit, { ...edit, replace_all: true }] }), null);
  assert.equal(givenEdits("mcp__x__y", edit), null);
  assert.equal(changedFiles([change, { path: "/work/b.sh", hunks: [] }, change], "/work"), "a.ts, b.sh");
});
