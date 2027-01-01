import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HeadMemory } from "./head-memory.js";

const counted = { sent: 3, said: [[10, 20]] as [number, number][] };

async function inFolder(use: (file: string) => Promise<void>): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "heads-"));
  try {
    await use(join(folder, "talk-heads.json"));
  } finally {
    await rm(folder, { recursive: true });
  }
}

test("a counted head is still known to the next daemon after new messages", () =>
  inFolder(async (file) => {
    await new HeadMemory(() => file).keep("/a", "c1", 100, ["c1", "u1"], counted);
    const found = await new HeadMemory(() => file).recall("/a", "c1", 100, ["c1", "u1", "a1"]);
    assert.deepEqual([found?.sent, found?.said], [3, [[10, 20]]]);
  }));

test("a new compaction, a moved line or another branch is counted again", () =>
  inFolder(async (file) => {
    const memory = new HeadMemory(() => file);
    await memory.keep("/a", "c1", 100, ["c1", "u1"], counted);
    assert.equal(await memory.recall("/a", "c2", 300, ["c2", "u5"]), null);
    assert.equal(await memory.recall("/a", "c1", 90, ["c1", "u1"]), null);
    assert.equal(await memory.recall("/a", "c1", 100, ["c1", "x1"]), null);
    assert.equal(await memory.recall("/a", "c1", 100, ["c1"]), null);
  }));

test("only the 200 talks used last are kept", () =>
  inFolder(async (file) => {
    const memory = new HeadMemory(() => file);
    for (let i = 0; i < 205; i += 1) await memory.keep(`/${i}`, "c1", 1, ["c1"], counted);
    assert.equal(Object.keys(JSON.parse(await readFile(file, "utf8")) as object).length, 200);
  }));
