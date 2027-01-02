import type { Talk, TalkNote, TalkNoteMaker, TalkVisit } from "@handler/shared";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setLeadFinder, TalkPort, talksFor } from "./talks.js";

function port(paneId: string, given: TalkNoteMaker[] = []): TalkPort {
  const talk: Talk = { paneId, workspaceId: "w1", agent: "claude", sessionId: "s1", forkedFrom: null, can: () => true, recent: () => [], facts: () => ({ cwd: "/", status: "idle", limit: null, used: { five_hour: 0, weekly: 0 }, asks: 0, background: [], tokens: 0, replaying: false }), messages: () => [], saidByUser: () => false, say: () => undefined, give: async (make) => (given.push(make), "given") };
  return new TalkPort(talk);
}

function visitor(calls: string[], more: TalkVisit = {}): { join(talk: Talk): TalkVisit } {
  return {
    join: (talk) => {
      calls.push(`join ${talk.paneId}`);
      return { opened: (ids) => void calls.push(`opened ${ids ? [...ids].join() : "이어받음"}`), closed: () => void calls.push("closed"), ...more };
    },
  };
}

test("a late guest joins open conversations, and isn't called after it leaves", () => {
  const calls: string[] = [];
  const one = port("p1");
  one.opened(new Set(["u1"]));
  const talks = talksFor("late");
  const leave = talks.attach(visitor(calls, { summarized: (boundary) => void calls.push(boundary) }));
  one.summarized("b1");
  leave();
  one.summarized("b2");
  assert.deepEqual(calls, ["join p1", "opened u1", "b1", "closed"]);
  one.close();
});

test("one guest's error or late answer doesn't hold up the conversation or other guests", async () => {
  const bad = talksFor("bad");
  bad.attach({ join: () => ({ promptNote: () => { throw new Error("망가짐"); }, toolNote: () => new Promise(() => undefined), refuseTool: () => { throw new Error("망가짐"); }, beforePrompt: () => { throw new Error("망가짐"); } }) });
  const broken = talksFor("broken");
  broken.attach({ join: () => { throw new Error("망가짐"); } });
  const good = talksFor("good");
  good.attach({ join: () => ({ promptNote: ({ typed }) => (typed ? "안내" : null), toolNote: ({ name }) => `${name} 다음`, refuseTool: ({ name }) => (name === "Write" ? "Write 는 안 됨" : null), beforePrompt: () => [() => ({ text: "글" })] }) });
  const one = port("p1");
  assert.equal(one.promptNote({ text: "a", typed: true }), "안내");
  assert.equal(one.promptNote({ text: "a", typed: false }), null);
  assert.equal(await one.refuseTool({ name: "Read", input: {}, cwd: "/", helper: null }), null);
  assert.equal(await one.refuseTool({ name: "Write", input: {}, cwd: "/", helper: null }), "Write 는 안 됨");
  assert.equal(await one.toolNote({ name: "Read", input: {}, response: {}, cwd: "/", helper: null, topic: () => "" }), "Read 다음");
  assert.deepEqual(one.beforePrompt().map((make) => make()?.text), ["글"]);
  for (const talks of [bad, broken, good]) talks.end();
  one.close();
});

test("text left by a plugin that ended isn't added", async () => {
  const kept: TalkNoteMaker[] = [];
  const one = port("p1", kept);
  const talks = talksFor("gone");
  const handed: string[] = [];
  const note: TalkNote = { text: "글", handed: (id) => void handed.push(id) };
  assert.equal(await talks.get("p1")!.give(() => note), "given");
  kept[0]!()!.handed!("u1");
  assert.deepEqual(handed, ["u1"]);
  talks.end();
  assert.equal(kept[0]!(), null);
  one.close();
  assert.equal(talksFor("later").get("p1"), null);
});

test("the lead conversation of a workspace is found", () => {
  const one = port("p1");
  setLeadFinder((workspaceId) => (workspaceId === "w1" ? "p1" : null));
  const talks = talksFor("lead");
  assert.equal(talks.leadOf("w1")?.paneId, "p1");
  assert.equal(talks.leadOf("w2"), null);
  setLeadFinder(() => null);
  one.close();
});
