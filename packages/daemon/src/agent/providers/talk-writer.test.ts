import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TalkWriter } from "./talk-writer.js";

const PICTURE = { media_type: "image/png", data: "AAAA" };

function heard(feed: (writer: TalkWriter) => void, kept: TalkWriter["keptPictures"] = null): { text: string; images: number }[] {
  const said: { text: string; images: number }[] = [];
  const writer = new TalkWriter((message) => {
    const { content } = message.message as { content: string | { type: string; text?: string }[] };
    said.push(typeof content === "string" ? { text: content, images: 0 } : { text: content.map((part) => part.text ?? "").join(""), images: content.filter(({ type }) => type === "image").length });
  });
  writer.live = false;
  writer.keptPictures = kept;
  feed(writer);
  writer.close();
  return said;
}

test("messages without an id stay apart, and their pictures stay with them", () => {
  assert.deepEqual(
    heard((writer) => {
      writer.heard({ text: "slow work" }, null);
      writer.heard({ text: "see this" }, null);
      writer.heard({ image: PICTURE }, null);
      writer.heard({ text: "after" }, null);
    }),
    [{ text: "slow work", images: 0 }, { text: "see this", images: 1 }, { text: "after", images: 0 }],
  );
});

test("pieces with one id are one message", () => {
  assert.deepEqual(
    heard((writer) => {
      for (const text of ["slow ", "work"]) writer.heard({ text }, "m1");
      writer.heard({ image: PICTURE }, "m1");
      writer.heard({ text: "after" }, "m2");
    }),
    [{ text: "slow work", images: 1 }, { text: "after", images: 0 }],
  );
});

test("a picture the agent doesn't give back comes from what was kept", async () => {
  process.env.HANDLER_CONFIG_DIR = mkdtempSync(join(tmpdir(), "handler-kept-"));
  const { keepPictures, keptPictures } = await import("./kept-pictures.js");
  keepPictures("gemini", "s1", "see this", [PICTURE]);
  const again = (writer: TalkWriter) => {
    for (const text of ["hello", "see this", "see this"]) writer.heard({ text }, null);
  };
  assert.deepEqual(heard(again, keptPictures("gemini", "s1")).map(({ images }) => images), [0, 1, 0]);
  assert.deepEqual(heard(again, keptPictures("gemini", "s2")).map(({ images }) => images), [0, 0, 0]);
});
