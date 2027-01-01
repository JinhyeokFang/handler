import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { os } from "@handler/shared";
import { Drafts } from "./drafts.js";

test("a draft is there for the next screen, only its owner can read it, and an empty one is removed", () => {
  const folder = mkdtempSync(join(tmpdir(), "drafts-"));
  const path = join(folder, "drafts.json");
  const one = new Drafts(path);
  one.set("s1", "half a sentence");
  assert.equal(one.get("s1"), "half a sentence");
  one.write();
  if (os.name !== "windows") assert.equal(statSync(path).mode & 0o777, 0o600);
  const two = new Drafts(path);
  two.set("s2", "other");
  two.write();
  assert.equal(new Drafts(path).get("s1"), "half a sentence");
  two.set("s1", "");
  two.write();
  assert.equal(new Drafts(path).get("s1"), null);
  assert.equal(new Drafts(path).get("s2"), "other");
  rmSync(folder, { recursive: true });
});
