import assert from "node:assert/strict";
import { test } from "node:test";
import { Transcript } from "./transcript.js";

const user = (uuid: string, content: string) => ({ type: "user", uuid, message: { role: "user", content }, origin: { kind: "human" } });
const stream = (event: Record<string, unknown>) => ({ type: "stream_event", event });

test("the message just sent is returned only until an answer or tool appears", () => {
  const transcript = new Transcript();
  transcript.apply(user("u1", "먼저 한 말"));
  transcript.apply({ type: "assistant", uuid: "a1", message: { id: "m1", content: [{ type: "text", text: "답" }] } });
  assert.equal(transcript.unansweredText(), null);
  transcript.apply(user("u2", "잘못 쓴 말"));
  transcript.apply(stream({ type: "message_start", message: { id: "m2" } }));
  transcript.apply(stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }));
  assert.equal(transcript.unansweredText(), "잘못 쓴 말");
  transcript.apply(stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "네" } }));
  assert.equal(transcript.unansweredText(), null);
});

test("a usage limit error becomes one Korean line, and a 429 that isn't a limit keeps its text", () => {
  const transcript = new Transcript();
  const content = [{ type: "text", text: "You've hit your 5-hour limit" }];
  transcript.apply(user("u1", "일"));
  transcript.apply({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1000 } });
  transcript.apply({ type: "assistant", uuid: "a1", error: "rate_limit", message: { id: "m1", content } });
  assert.equal(transcript.lastLimit(), undefined);
  transcript.apply({ type: "assistant", uuid: "a2", error: "rate_limit", api_error: "usage_limit_reached", api_error_params: { rate_limit_info: { rateLimitType: "five_hour", resetsAt: 1000 } }, message: { id: "m2", content } });
  transcript.apply({ type: "result", uuid: "r1", subtype: "success", is_error: true, api_error: "usage_limit_reached", result: "You've hit your 5-hour limit" });
  assert.deepEqual(transcript.items.map((item) => item.kind), ["user", "text", "limit"]);
  assert.deepEqual(transcript.lastLimit()?.limit, { kind: "five_hour", resets_at: 1000 });
  assert.equal(transcript.notice, null);
});

test("an answer that you aren't signed in becomes one line with the sign-in command", () => {
  const transcript = new Transcript();
  transcript.loginCommand = () => "CLAUDE_CONFIG_DIR='/tmp/a' claude auth login";
  const text = "Not logged in · Please run /login";
  transcript.apply(user("u1", "일"));
  transcript.apply({ type: "assistant", uuid: "a1", error: "authentication_failed", message: { id: "m1", model: "<synthetic>", content: [{ type: "text", text }] } });
  transcript.apply({ type: "result", uuid: "r1", subtype: "success", is_error: true, result: text });
  assert.deepEqual(transcript.items.map((item) => item.kind), ["user", "system"]);
  assert.match((transcript.items[1] as { text: string }).text, /CLAUDE_CONFIG_DIR='\/tmp\/a' claude auth login/);
});

const said = (uuid: string, text: string) => ({ type: "assistant", uuid, message: { id: uuid, content: [{ type: "text", text }] } });

test("earlier messages before a summary don't clash with later names and can't be rewound to", () => {
  const transcript = new Transcript();
  transcript.apply(user("u2", "나중 말"), 1);
  transcript.apply(said("a2", "나중 답"), 2);
  assert.equal(transcript.prepend([user("u1", "처음 말"), said("a1", "처음 답"), user("u2", "나중 말")]).length, 2);
  assert.deepEqual(transcript.items.map((item) => item.uuid), ["u1", "a1", "u2", "a2"]);
  assert.equal(new Set(transcript.items.map((item) => item.id)).size, 4);
  assert.deepEqual(transcript.userMessages.map(({ uuid }) => uuid), ["u2"]);
});

test("the line that a background task finished stays after reloading", () => {
  const transcript = new Transcript();
  const notice = { type: "user", uuid: "n1", origin: { kind: "task-notification" }, message: { role: "user", content: "<task-notification><task-id>t1</task-id><status>completed</status><summary>빌드</summary></task-notification>" } };
  for (let round = 0; round < 2; round += 1) {
    transcript.reset();
    transcript.apply(notice);
    assert.deepEqual(transcript.items.map((item) => item.kind), ["incoming"]);
  }
});

test("a reloaded conversation counts working time from when the message was sent", () => {
  const transcript = new Transcript();
  transcript.apply({ ...user("u1", "일"), timestamp: "2026-12-25T01:00:00.000Z" }, 1, true);
  assert.equal(transcript.totals.turnStartedAt, Date.parse("2026-12-25T01:00:00.000Z"));
});

const PIXEL = Buffer.from("그림").toString("base64");
const read = (id: string) => [
  { type: "assistant", uuid: `a-${id}`, message: { id: `m-${id}`, content: [{ type: "tool_use", id, name: "Read", input: { file_path: "/r/a.png" } }] } },
  {
    type: "user",
    uuid: `r-${id}`,
    tool_use_result: { type: "image", file: { base64: PIXEL, type: "image/png" } },
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: PIXEL } }] }] },
  },
];

test("pictures aren't kept as text, and reloading uses the same address", () => {
  const transcript = new Transcript();
  const result = () => transcript.tool("t1")!.result!;
  for (const message of read("t1")) transcript.apply(message);
  const [url] = result().imageUrls;
  assert.match(url!, /^blob:/);
  assert.equal(JSON.stringify(transcript.items).includes(PIXEL), false);
  transcript.refill(() => {
    for (const message of read("t1")) transcript.apply(message);
  });
  assert.equal(result().imageUrls[0], url);
  transcript.dispose();
});

test("only commands run after the last message are given", () => {
  const bash = (id: string, command: string) => ({ type: "assistant", uuid: `a-${id}`, message: { id: `m-${id}`, content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
  const transcript = new Transcript();
  for (const message of [user("u1", "하나"), bash("t1", "git push"), user("u2", "둘"), bash("t2", "git status")]) transcript.apply(message);
  assert.deepEqual(transcript.commandsOfTurn(), ["git status"]);
});

const uses = (uuid: string, id: string, command: string) => ({ type: "assistant", uuid, message: { id: uuid, content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
const finished = (uuid: string, id: string) => ({ type: "user", uuid, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "끝" }] } });

test("a tool in earlier pages is joined with the result that arrived first", () => {
  const transcript = new Transcript();
  transcript.apply(user("u9", "지금"));
  transcript.prepend([finished("r1", "b1"), user("u2", "둘")]);
  transcript.prepend([user("u1", "하나"), uses("t1", "b1", "ls")]);
  assert.deepEqual(transcript.items.map(({ kind, uuid }) => `${kind} ${uuid}`), ["user u1", "tool t1", "user u2", "user u9"]);
  assert.equal(transcript.tool("b1")?.result?.text, "끝");
  assert.equal(new Set(transcript.items.map(({ id }) => id)).size, 4);
});
