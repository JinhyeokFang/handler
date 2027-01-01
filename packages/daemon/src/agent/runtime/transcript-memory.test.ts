import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readTranscript } from "./fork.js";
import { TranscriptMemory } from "./transcript-memory.js";

const line = (uuid: string, parentUuid: string | null = null) => `${JSON.stringify({ type: "user", uuid, parentUuid, message: { role: "user", content: uuid } })}\n`;

test("a grown transcript is read on from where the last read ended", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "handler-transcript-")), "talk.jsonl");
  const memory = new TranscriptMemory();
  writeFileSync(path, line("a") + line("b", "a"));
  assert.deepEqual(await memory.entries(path), await readTranscript(path));
  const next = line("c", "b");
  appendFileSync(path, next.slice(0, 20));
  assert.deepEqual((await memory.entries(path)).map(({ uuid }) => uuid), ["a", "b"]);
  appendFileSync(path, next.slice(20));
  assert.deepEqual(await memory.entries(path), await readTranscript(path));
});

test("a rewritten transcript is read from the start", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "handler-transcript-")), "talk.jsonl");
  const memory = new TranscriptMemory();
  writeFileSync(path, line("a") + line("b", "a"));
  await memory.entries(path);
  writeFileSync(path, line("x") + line("y", "x") + line("z", "y"));
  assert.deepEqual((await memory.entries(path)).map(({ uuid }) => uuid), ["x", "y", "z"]);
  assert.deepEqual(await memory.entries(`${path}.none`), []);
});
