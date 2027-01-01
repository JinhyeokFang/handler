import assert from "node:assert/strict";
import { test } from "node:test";
import { shownTools } from "./acp-tools.js";

const shown = (call: Record<string, unknown>) => {
  const [tool] = shownTools({ toolCallId: "1", ...call });
  return { name: tool!.name, input: tool!.input, rest: tool!.rest };
};

test("a command and arguments sent in parts are shown on one line", () => {
  assert.deepEqual(shown({ kind: "execute", title: "bash", rawInput: { command: "bash", args: ["-c", "rm -rf build"] } }), { name: "Bash", input: { command: "bash -c 'rm -rf build'" }, rest: {} });
  assert.equal(shown({ kind: "execute", title: "x", rawInput: { cmd: ["git", "commit", "-m", "it's done"] } }).input.command, "git commit -m 'it'\\''s done'");
  assert.deepEqual(shown({ kind: "execute", title: "`ls`", rawInput: { description: "List", workdir: "/x", env: { A: "1" }, args: "y" } }), { name: "Bash", input: { command: "ls", description: "List", cwd: "/x" }, rest: { env: { A: "1" }, args: "y" } });
});

test("an edit without a diff is passed on as received", () => {
  assert.deepEqual(shown({ kind: "edit", title: "Write a.sh", locations: [{ path: "/x/a.sh" }], rawInput: { path: "/x/a.sh", content: "echo hi" } }), { name: "Edit", input: { file_path: "/x/a.sh" }, rest: { content: "echo hi" } });
  assert.deepEqual(shown({ kind: "edit", title: "Move", locations: [{ path: "/x/a" }], rawInput: { path: "/x/b" } }).rest, { path: "/x/b" });
});

test("values of an unknown shape aren't dropped", () => {
  assert.deepEqual(shown({ kind: "execute", title: "Run", rawInput: ["a", "b"] }), { name: "Bash", input: { command: "Run" }, rest: { input: ["a", "b"] } });
  assert.deepEqual(shown({ kind: "delete", title: "Delete", rawInput: { target: "/x" } }), { name: "Delete", input: { target: "/x" }, rest: {} });
  assert.deepEqual(shown({ kind: "fetch", title: "Get", rawInput: { url: "https://a.test", method: "POST" } }), { name: "WebFetch", input: { url: "https://a.test" }, rest: { method: "POST" } });
});
