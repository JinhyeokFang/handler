import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveOver } from "./save.js";

test("a file that is gone is written again only when the writer knows it is gone", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "handler-save-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "a.md");
  await assert.rejects(saveOver(path, "앞\n", "뒤\n"), { code: "ENOENT" });
  assert.equal(existsSync(path), false);
  assert.equal((await saveOver(path, "앞\n", "뒤\n", true)).saved, true);
  assert.equal(readFileSync(path, "utf8"), "뒤\n");
  writeFileSync(path, "남이 고침\n");
  assert.equal((await saveOver(path, "뒤\n", "내가 고침\n", true)).saved, false);
  assert.equal(readFileSync(path, "utf8"), "남이 고침\n");
});
