import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fsTree } from "./files.js";

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "handler-tree-"));
  await mkdir(join(root, "a", "b"), { recursive: true });
  await mkdir(join(root, "node_modules"));
  await writeFile(join(root, "one.txt"), "");
  await writeFile(join(root, "a", "b", "two.txt"), "");
  await writeFile(join(root, "node_modules", "three.js"), "");
  return root;
}

test("an unchanged list isn't sent again, and new and deleted files appear right away", async () => {
  const root = await folder();
  try {
    const first = await fsTree({ root, plain: true });
    assert.deepEqual([...first.files].sort(), ["a/b/two.txt", "one.txt"]);
    assert.equal(first.same, false);

    const again = await fsTree({ root, plain: true, known: first.digest });
    assert.equal(again.same, true);
    assert.deepEqual(again.files, []);

    await writeFile(join(root, "a", "b", "new.txt"), "");
    const added = await fsTree({ root, plain: true, known: first.digest });
    assert.equal(added.same, false);
    assert.deepEqual([...added.files].sort(), ["a/b/new.txt", "a/b/two.txt", "one.txt"]);

    await rm(join(root, "a"), { recursive: true });
    const removed = await fsTree({ root, plain: true, known: added.digest });
    assert.deepEqual(removed.files, ["one.txt"]);
    assert.deepEqual(removed.dirs, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a new file is found even if the folder's change time is set back", async () => {
  const root = await folder();
  const past = new Date(Date.now() - 60_000);
  try {
    await utimes(join(root, "a", "b"), past, past);
    const first = await fsTree({ root, plain: true });
    await writeFile(join(root, "a", "b", "new.txt"), "");
    await utimes(join(root, "a", "b"), past, past);
    const next = await fsTree({ root, plain: true, known: first.digest });
    assert.ok(next.files.includes("a/b/new.txt"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
