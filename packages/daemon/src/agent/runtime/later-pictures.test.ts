import assert from "node:assert/strict";
import { test } from "node:test";
import { pictureOf, withLaterPictures } from "./later-pictures.js";

const picture = (data: string) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
const result = (id: string, ...content: object[]) => ({ type: "tool_result", tool_use_id: id, content });
const message = (...content: object[]) => ({ type: "user", uuid: "m1", message: { role: "user", content } });

test("pictures in tool results are left for later and can be asked for one by one", () => {
  const full = message(result("t1", { type: "text", text: "글" }, picture("AA"), picture("BB")), result("t2", picture("CC")));
  const sent = withLaterPictures([{ seq: 1, message: full }])[0]!.message as any;
  const later = sent.message.content[0].content[2].source;
  assert.deepEqual(later, { type: "later", media_type: "image/png", message: "m1", index: 2 });
  assert.equal(pictureOf(full, { message: "m1", toolUseId: "t1", index: later.index, at: null })?.data, "BB");
  assert.equal(pictureOf(full, { message: "m1", toolUseId: "t2", index: 1, at: null })?.data, "CC");
  assert.equal(pictureOf(full, { message: "m1", toolUseId: "t2", index: 2, at: null }), null);
  assert.equal(JSON.stringify(full).includes("AA"), true);
});

test("messages without pictures and pictures the user pasted go as they are", () => {
  const entries = [{ seq: 1, message: message(result("t1", { type: "text", text: "글" })) }, { seq: 2, message: message(picture("AA")) }];
  const sent = withLaterPictures(entries);
  assert.equal(sent[0], entries[0]);
  assert.equal(sent[1], entries[1]);
});
