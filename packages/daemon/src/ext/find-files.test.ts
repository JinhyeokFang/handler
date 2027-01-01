import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { walk } from "./find-files.js";

test("without Claude's own finder the folder is walked, leaving out git and packages", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "handler-find-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of [".git", "node_modules/a", "src/.hidden"]) mkdirSync(join(root, folder), { recursive: true });
  for (const file of [".git/config", "node_modules/a/index.js", "src/.hidden/b.ts", "src/a.ts", "README.md"]) writeFileSync(join(root, file), "");
  const found: string[] = [];
  await walk(root, new AbortController().signal, (path) => found.push(path));
  assert.deepEqual(found.sort(), ["README.md", join("src", ".hidden", "b.ts"), join("src", "a.ts")]);
  const stopped = new AbortController();
  stopped.abort();
  await walk(root, stopped.signal, () => assert.fail("walked after it was stopped"));
});
