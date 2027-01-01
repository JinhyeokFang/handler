import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SessionExtra } from "./attachments.js";
import { earlierEntry, earlierHead, earlierMessages, earlierPage, earlierPicture, loadEarlier, type EarlierEntry } from "./earlier.js";

const entries = (...raws: object[]): EarlierEntry[] => raws.map((raw) => earlierEntry(raw)!);
const user = (uuid: string, parentUuid: string | null, content: unknown) => ({ uuid, parentUuid, type: "user", message: { role: "user", content } });
const claude = (uuid: string, parentUuid: string | null, ...content: object[]) => ({ uuid, parentUuid, type: "assistant", message: { id: uuid, content } });
const boundary = (uuid: string, logicalParentUuid: string) => ({ uuid, parentUuid: null, logicalParentUuid, type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "auto" } });
const text = (value: string) => ({ type: "text", text: value });
const ids = (messages: { uuid?: string }[]) => messages.map(({ uuid }) => uuid);

test("what came before the compaction is given back up to its boundary", () => {
  const talk = entries(user("u1", null, "하나"), claude("a1", "u1", text("답")), boundary("c1", "a1"), user("u2", "c1", "둘"), claude("a2", "u2", text("답")));
  assert.deepEqual(ids(earlierMessages(talk, ["c1", "u2", "a2"], [])), ["u1", "a1", "c1"]);
});

test("a boundary whose parent was never written still reaches the talk before it", () => {
  const talk = entries(user("u1", null, "하나"), claude("a1", "u1", text("답")), boundary("c1", "gone"), user("u2", "c1", "둘"));
  assert.deepEqual(ids(earlierMessages(talk, ["c1", "u2"], [])), ["u1", "a1", "c1"]);
});

test("a rewound branch and messages already shown are left out", () => {
  const talk = entries(user("u1", null, "하나"), claude("a1", "u1", text("답")), user("x1", "a1", "되감은 글"), user("u2", "a1", "둘"), claude("a2", "u2", text("답")), boundary("c1", "a2"), user("u3", "c1", "셋"));
  assert.deepEqual(ids(earlierMessages(talk, ["c1", "a2", "u3"], [])), ["u1", "a1", "u2", "c1"]);
});

test("a talk that was never compacted has nothing earlier", () => {
  assert.deepEqual(earlierMessages(entries(user("u1", null, "하나"), claude("a1", "u1", text("답"))), ["u1", "a1"], []), []);
});

test("a picture goes after the message it was shown with", () => {
  const talk = entries(user("u1", null, "하나"), claude("a1", "u1", text("답")), user("u2", "a1", "둘"), boundary("c1", "u2"), user("u3", "c1", "셋"));
  const picture = { type: "handler_image", uuid: "p1", after_uuid: "a1" } as SessionExtra;
  const lost = { type: "handler_image", uuid: "p2", after_uuid: "nowhere" } as SessionExtra;
  assert.deepEqual(ids(earlierMessages(talk, ["c1", "u3"], [picture, lost])), ["u1", "a1", "p1", "u2", "c1"]);
});

test("a message sent while Claude was working comes back as the user's", () => {
  const queued = { uuid: "q1", parentUuid: "a1", type: "attachment", timestamp: "2026-12-25T01:00:00.000Z", attachment: { type: "queued_command", prompt: "이것도", source_uuid: "s1", origin: { kind: "human" } } };
  const talk = entries(user("u1", null, "하나"), claude("a1", "u1", text("답")), queued, boundary("c1", "q1"), user("u2", "c1", "둘"));
  const found = earlierMessages(talk, ["c1", "u2"], []);
  assert.deepEqual(ids(found), ["u1", "a1", "s1", "c1"]);
  assert.deepEqual([found[2]!.type, found[2]!.message.content, found[2]!.origin.kind], ["user", "이것도", "human"]);
});

test("long results are cut and pictures inside them are left out", () => {
  const result = { type: "tool_result", tool_use_id: "t1", content: [text("가".repeat(9000)), { type: "image", source: { type: "base64", data: "AAAA" } }] };
  const { content } = earlierEntry(user("r1", null, [result]))!.shown!.message;
  assert.ok(content[0].content[0].text.length < 4100);
  assert.deepEqual(content[0].content[1], { type: "image" });
});

async function written(raws: object[], use: (path: string) => Promise<void>): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "earlier-"));
  try {
    const path = join(folder, "talk.jsonl");
    await writeFile(path, raws.map((raw) => `${JSON.stringify(raw)}\n`).join(""));
    await use(path);
  } finally {
    await rm(folder, { recursive: true });
  }
}

const asked = (uuid: string, parentUuid: string | null, content: unknown) => ({ ...user(uuid, parentUuid, content), origin: { kind: "human" } });
const call = (id: string) => ({ type: "tool_use", id, name: "Bash", input: {} });
const result = (id: string) => [{ type: "tool_result", tool_use_id: id, content: "끝" }];
const long = [
  asked("u1", null, "하나"),
  claude("a1", "u1", text("답 하나")),
  asked("x1", "a1", "되감은 글"),
  asked("u2", "a1", "둘"),
  claude("t2", "u2", call("b1")),
  user("r2", "t2", result("b1")),
  claude("a2", "r2", text("답 둘")),
  boundary("c1", "a2"),
  asked("u3", "c1", "셋"),
  claude("a3", "u3", text("답 셋")),
  boundary("c2", "gone"),
  asked("u4", "c2", "넷"),
];

test("pages read from the end join up to the whole earlier talk", async () => {
  await written(long, async (path) => {
    const loaded = ["c2", "u4"];
    const pages: string[][] = [];
    for (let before: number | null = null; ; ) {
      const page = await earlierPage(path, loaded, [], 2, before);
      pages.unshift(ids(page.messages) as string[]);
      before = page.before;
      if (before === null) break;
    }
    assert.ok(pages.length > 1);
    assert.deepEqual(pages.flat(), ids(await loadEarlier(path, loaded, [])));
    assert.deepEqual(pages.flat(), ["u1", "a1", "u2", "t2", "r2", "a2", "c1", "u3", "a3", "c2"]);
  });
});

test("a page starts at a message the user sent, so a tool keeps its result", async () => {
  await written(long, async (path) => {
    const { messages, before } = await earlierPage(path, ["c1", "u3"], [], 2, null);
    assert.deepEqual(ids(messages), ["u2", "t2", "r2", "a2", "c1"]);
    assert.deepEqual(ids((await earlierPage(path, ["c1", "u3"], [], 2, before)).messages), ["u1", "a1"]);
  });
});

test("a page carries the pictures shown with its messages", async () => {
  await written(long, async (path) => {
    const picture = (uuid: string, after_uuid: string) => ({ type: "handler_image", uuid, after_uuid }) as SessionExtra;
    const extras = [picture("p1", "a1"), picture("p2", "a2"), picture("p3", "nowhere")];
    const last = await earlierPage(path, ["c1", "u3"], extras, 2, null);
    assert.deepEqual(ids(last.messages), ["u2", "t2", "r2", "a2", "p2", "c1"]);
    assert.deepEqual(ids((await earlierPage(path, ["c1", "u3"], extras, 2, last.before)).messages), ["u1", "a1", "p1"]);
  });
});

test("the head counts what the user sent and gives the last answers", async () => {
  await written(long, async (path) => {
    assert.deepEqual(await earlierHead(path, ["c2", "u4"]), { messages: [], sent: 3, said: ["답 하나", "답 둘", "답 셋"] });
  });
});

test("a talk that was never compacted has no earlier page", async () => {
  await written([asked("u1", null, "하나"), claude("a1", "u1", text("답"))], async (path) => {
    assert.deepEqual(await earlierPage(path, ["u1", "a1"], [], 2, null), { messages: [], before: null });
    assert.deepEqual(await earlierHead(path, ["u1", "a1"]), { messages: [], sent: 0, said: [] });
  });
});

test("a picture in an earlier page says where it is and is read back from there", async () => {
  const shot = [{ type: "tool_result", tool_use_id: "b1", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }] }];
  await written([asked("u1", null, "하나"), claude("t1", "u1", call("b1")), user("r1", "t1", shot), claude("a1", "r1", text("답")), boundary("c1", "a1"), asked("u2", "c1", "둘")], async (path) => {
    const { messages } = await earlierPage(path, ["c1", "u2"], [], 10, null, true);
    const { source } = messages.find(({ uuid }) => uuid === "r1")!.message.content[0].content[0];
    assert.deepEqual([source.type, source.message, source.index, typeof source.at], ["later", "r1", 1, "number"]);
    const ask = { message: "r1", toolUseId: "b1", index: 1 };
    assert.equal((await earlierPicture(path, { ...ask, at: source.at }))?.data, "AAAA");
    assert.equal((await earlierPicture(path, { ...ask, at: null }))?.data, "AAAA");
  });
});
