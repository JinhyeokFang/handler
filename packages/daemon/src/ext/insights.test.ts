import { test } from "node:test";
import assert from "node:assert/strict";
import { eventsOf, insightsOf, statOf } from "./insight-rules.js";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 22, 0, minute)).toISOString();
const response = (id: string, minute: number, usage: Record<string, number>, content: unknown[] = []) => JSON.stringify({ type: "assistant", uuid: `a-${id}-${minute}`, requestId: id, timestamp: at(minute), message: { id, usage, content } });
const user = (minute: number, content: unknown) => JSON.stringify({ type: "user", uuid: `u-${minute}`, timestamp: at(minute), ...(typeof content === "string" ? { origin: { kind: "human" } } : {}), message: { content } });

test("one response written over several lines is counted once", () => {
  const seen = new Set<string>();
  const usage = { input_tokens: 10, output_tokens: 5 };
  const events = [response("m1", 1, usage), response("m1", 1, usage, [{ type: "tool_use", name: "Edit" }])].flatMap((line) => eventsOf(line, seen));
  assert.deepEqual(events.map((event) => event.k), ["resp", "edit"]);
});

test("only a git commit subcommand counts as a commit", () => {
  const bash = (command: string) => eventsOf(response(command, 1, {}, [{ type: "tool_use", name: "Bash", input: { command } }]), new Set()).filter((event) => event.k === "commit").length;
  assert.equal(bash("git -C /tmp/x commit -m a"), 1);
  assert.equal(bash("git log --grep commit"), 0);
});

test("tool results, interrupts and questions are told apart", () => {
  const kinds = (content: unknown) => eventsOf(user(1, content), new Set()).map((event) => event.k);
  assert.deepEqual(kinds([{ type: "tool_result", is_error: true }]), ["err"]);
  assert.deepEqual(kinds([{ type: "text", text: "[Request interrupted by user]" }]), ["intr"]);
  assert.deepEqual(kinds("고쳐 줘"), ["turn"]);
  assert.deepEqual(kinds("<command-name>/clear</command-name>"), []);
});

test("a long session without edits is reported", () => {
  const lines = [1, 2, 3].flatMap((minute) => [user(minute, "왜 그래?"), response(`m${minute}`, minute, { cache_read_input_tokens: 1_200_000, output_tokens: 100 })]);
  const seen = new Set<string>();
  const found = insightsOf([statOf("s1", lines.flatMap((line) => eventsOf(line, seen)))]);
  const insight = found.find((item) => item.id === "no_landing");
  assert.equal(insight?.sessions, 1);
  assert.equal(insight?.examples[0]?.session_id, "s1");
  assert.equal(found.some((item) => item.id === "low_cache"), false);
});
