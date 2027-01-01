import assert from "node:assert/strict";
import { test } from "node:test";
import { EarlierTalk, type EarlierSource } from "./earlier.js";

type Ask = Parameters<EarlierSource["ask"]>[0];

const answer = (messages: string[], rest: Record<string, unknown> = {}) => ({ type: "agent_earlier" as const, messages: messages.map((uuid) => ({ uuid })), ...rest });

function talkOf(reply: (ask: Ask) => ReturnType<typeof answer>) {
  const asked: Ask[] = [];
  const shown: string[] = [];
  const talk = new EarlierTalk(
    {
      ask: async (params) => {
        asked.push(params);
        return reply(params);
      },
      prepend: (messages) => {
        shown.unshift(...messages.map(({ uuid }) => uuid as string));
        return { items: messages.length, sent: messages.filter(({ uuid }) => uuid.startsWith("u")).length };
      },
      shown: () => undefined,
    },
    true,
  );
  return { talk, asked, shown };
}

const pages = (ask: Ask) => {
  if ("head" in ask) return answer([], { sent: 3, said: ["앞의 답"] });
  if (ask.before === undefined) return answer(["u3", "a3"], { before: 200 });
  return ask.before === 200 ? answer(["u2", "a2"], { before: 100 }) : answer(["u1", "a1"], { before: null });
};

test("earlier messages arrive one page at a time, and the count of my remaining messages goes down", async () => {
  const { talk, asked, shown } = talkOf(pages);
  assert.equal(talk.above, null);
  await talk.head();
  assert.deepEqual([talk.above, talk.said], [3, ["앞의 답"]]);
  assert.equal(await talk.page(), true);
  assert.deepEqual([shown, talk.above, talk.reach], [["u3", "a3"], 2, 200]);
  await talk.page();
  await talk.page();
  assert.deepEqual(shown, ["u1", "a1", "u2", "a2", "u3", "a3"]);
  assert.deepEqual([talk.more, talk.above, talk.said, asked.length], [false, 0, [], 4]);
  assert.equal(await talk.page(), false);
});

test("pages asked for at the same time are fetched once", async () => {
  const { talk, asked } = talkOf(pages);
  await Promise.all([talk.page(), talk.page()]);
  assert.equal(asked.length, 1);
});

test("pages are fetched only until the wanted message appears", async () => {
  const { talk, shown } = talkOf(pages);
  await talk.to("a2");
  assert.deepEqual([shown, talk.more], [["u2", "a2", "u3", "a3"], true]);
});

test("a reloaded conversation is fetched up to where it was before", async () => {
  const { talk } = talkOf(pages);
  assert.deepEqual((await talk.downTo(150)).map(({ uuid }) => uuid), ["u2", "a2", "u3", "a3"]);
  assert.equal((await talkOf(pages).talk.downTo(Infinity)).length, 2);
});

test("when an old daemon gives everything at once, nothing more is asked", async () => {
  const { talk, asked, shown } = talkOf(() => answer(["u1", "a1"]));
  await talk.head();
  assert.deepEqual([shown, talk.more, talk.above], [["u1", "a1"], false, 0]);
  await talk.page();
  assert.equal(asked.length, 1);
});

test("fetching stops when the daemon can't answer, and works again next time", async () => {
  let broken = true;
  const { talk, shown } = talkOf((ask) => {
    if (broken) throw new Error("closed");
    return pages(ask);
  });
  assert.equal(await talk.page(), false);
  assert.equal(talk.more, true);
  broken = false;
  assert.equal(await talk.page(), true);
  assert.deepEqual(shown, ["u3", "a3"]);
});

test("late text isn't added to a closed conversation", async () => {
  const { talk, shown } = talkOf(pages);
  const late = talk.page();
  talk.close();
  assert.equal(await late, false);
  assert.deepEqual([shown, talk.more, talk.above], [[], false, 0]);
});
