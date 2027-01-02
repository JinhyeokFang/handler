import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fsSearch, fsSearchStop, fsTree } from "./files.js";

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

test("text in a deep folder outside git is found, with and without Claude's own finder", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "handler-deep-"));
  const claude = process.env.HANDLER_CLAUDE_EXECUTABLE;
  t.after(async () => {
    if (claude === undefined) delete process.env.HANDLER_CLAUDE_EXECUTABLE;
    else process.env.HANDLER_CLAUDE_EXECUTABLE = claude;
    await rm(root, { recursive: true, force: true });
  });
  const deep = Array.from({ length: 12 }, (_, index) => `d${index}`);
  await mkdir(join(root, ...deep), { recursive: true });
  await mkdir(join(root, "node_modules"));
  await writeFile(join(root, "node_modules", "skipped.js"), "buried umbrella");
  await writeFile(join(root, ...deep, "deep.txt"), "first\nA Buried umbrella here\n");
  const expected = [{ path: `${deep.join("/")}/deep.txt`, line: 2, text: "A Buried umbrella here" }];
  for (const finder of [claude, join(root, "no-claude")]) {
    if (finder === undefined) delete process.env.HANDLER_CLAUDE_EXECUTABLE;
    else process.env.HANDLER_CLAUDE_EXECUTABLE = finder;
    const whole = await fsSearch({ root, query: "buried umbrella" });
    assert.deepEqual([whole.matches, whole.truncated, whole.stopped, whole.cancelled], [expected, false, false, false]);
    const one = await fsSearch({ root, query: "umbrella", limit: 1, ignored: true });
    assert.deepEqual([one.matches.length, one.truncated], [1, true]);
    const short = await fsSearch({ root, query: "not there", timeout_ms: 1 });
    assert.deepEqual([short.matches, short.stopped], [[], true]);
  }
  const first = fsSearch({ root, query: "not there", search_id: "one" });
  const second = fsSearch({ root, query: "buried umbrella", search_id: "two" });
  await fsSearchStop({ search_id: "one" });
  assert.equal((await first).cancelled, true);
  assert.deepEqual((await second).matches, expected);
  const notFinder = join(root, "claude-script");
  await writeFile(notFinder, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  process.env.HANDLER_CLAUDE_EXECUTABLE = notFinder;
  assert.deepEqual((await fsSearch({ root, query: "buried umbrella" })).matches, expected);
  for (let index = 0; index < 60; index += 1) {
    await mkdir(join(root, `m${String(index).padStart(2, "0")}`));
    await writeFile(join(root, `m${String(index).padStart(2, "0")}`, "same.txt"), "same\nsame\n");
  }
  for (const finder of [claude, claude, claude, join(root, "no-claude")]) {
    if (finder === undefined) delete process.env.HANDLER_CLAUDE_EXECUTABLE;
    else process.env.HANDLER_CLAUDE_EXECUTABLE = finder;
    const { matches, truncated } = await fsSearch({ root, query: "same", limit: 5 });
    assert.deepEqual([matches.map(({ path, line }) => `${path}:${line}`), truncated], [["m00/same.txt:1", "m00/same.txt:2", "m01/same.txt:1", "m01/same.txt:2", "m02/same.txt:1"], true]);
  }
});
