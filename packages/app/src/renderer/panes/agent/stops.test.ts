import assert from "node:assert/strict";
import { test } from "node:test";
import { speakerOf } from "@handler/shared/speaker";
import { limitOf, RESUME_TEXT, stopOf } from "./stops.js";
import { Transcript } from "./transcript.js";

const user = (uuid: string, content: string) => ({ type: "user", uuid, message: { role: "user", content }, origin: { kind: "human" } });
const synthetic = (uuid: string, text: string) => ({ type: "assistant", uuid, timestamp: "2026-12-01T03:00:00Z", message: { id: uuid, model: "<synthetic>", content: [{ type: "text", text }] } });
const failed = (result: string) => ({ type: "result", uuid: "r", subtype: "success", is_error: true, result });

test("a lost connection says in Korean what stopped and can be continued", () => {
  assert.match(stopOf("API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)")!.text, /인터넷/);
  assert.match(stopOf("API Error: Your computer went to sleep mid-response. The response above may be incomplete.")!.text, /잠들어/);
  assert.match(stopOf("API Error: Connection lost mid-response. The response above may be incomplete.")!.text, /연결이 끊겼습니다/);
  assert.deepEqual(stopOf("API Error: 500 Internal")!, { text: "API 오류로 멈췄습니다: 500 Internal", actions: ["resume"] });
  assert.equal(stopOf("오류 이야기"), null);
});

test("a known error type is recognized even if its wording changes", () => {
  assert.match(stopOf("API Error: new words", { api_error: "computer_slept" })!.text, /잠들어/);
  assert.match(stopOf("new words", { api_error: "stream_idle_timeout" })!.text, /더 오지 않아/);
  assert.match(stopOf("new words", { api_error: "connection_failed" })!.text, /연결이 끊겼습니다/);
  assert.match(stopOf("API Error: Can't reach the API server", { api_error: "connection_failed" })!.text, /인터넷/);
  assert.deepEqual(stopOf("new words", { error: "oauth_org_not_allowed" })!.actions, ["profile", "resume"]);
  assert.deepEqual(stopOf("new words", { api_error: "stored_login_refused" })!.actions, ["profile"]);
  assert.equal(stopOf("new words", { error: "rate_limit" }), null);
});

test("the text sent to continue doesn't appear as my message", () => {
  assert.equal(speakerOf({ text: RESUME_TEXT }), "hidden");
});

test("which limit it was and when it resets are read from the limit message", () => {
  const said = new Date(2026, 10, 30, 23, 0);
  assert.deepEqual(limitOf("You've hit your 5-hour limit · resets 1:20am (Asia/Seoul)", said, "Asia/Seoul")!.limit, { kind: "five_hour", resets_at: new Date(2026, 11, 1, 1, 20).getTime() / 1000 });
  assert.deepEqual(limitOf("You've hit your weekly limit · resets Dec 3 at 2pm (Asia/Seoul)", said, "Asia/Seoul")!.limit, { kind: "seven_day", resets_at: new Date(2026, 11, 3, 14).getTime() / 1000 });
  assert.deepEqual(limitOf("You've hit your weekly limit · resets Jan 2 at 2pm (Asia/Seoul)", said, "Asia/Seoul")!.limit.resets_at, new Date(2027, 0, 2, 14).getTime() / 1000);
  assert.equal(limitOf("You've hit your 5-hour limit · resets 3pm (UTC)", said, "Asia/Seoul")!.limit.resets_at, null);
  assert.equal(limitOf("한도 이야기", said), null);
});

test("one error leaves one line, and an answer that there is nothing to say leaves none", () => {
  const transcript = new Transcript();
  const cut = "API Error: Connection lost mid-response. The response above may be incomplete.";
  transcript.apply(user("u1", "일"));
  transcript.apply(synthetic("a1", cut));
  transcript.apply(failed(cut));
  transcript.apply(synthetic("a2", "No response requested."));
  assert.deepEqual(transcript.items.map((item) => item.kind), ["user", "system"]);
  assert.equal(transcript.lastStop(), transcript.items[1]);
  assert.equal(transcript.unansweredText(), null);
});

test("a line stopped by a limit is recognized in a reloaded conversation too", () => {
  const transcript = new Transcript();
  const text = "You've hit your 5-hour limit · resets 3pm";
  transcript.apply(user("u1", "일"));
  transcript.apply(synthetic("a1", text), undefined, true);
  transcript.apply(failed(text));
  assert.deepEqual(transcript.items.map((item) => item.kind), ["user", "limit"]);
  assert.equal(transcript.lastLimit()!.limit.kind, "five_hour");
});
