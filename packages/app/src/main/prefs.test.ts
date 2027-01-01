import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { putFile } from "./prefs.js";

const gone = () => Object.assign(new Error("gone"), { code: "ENOENT" });

test("a move that worked but says the file is gone counts as done, and one that didn't is tried again", () => {
  const folder = mkdtempSync(join(tmpdir(), "prefs-"));
  const path = join(folder, "app-prefs.json");
  let moves = 0;
  putFile(path, "one", (from, to) => {
    moves += 1;
    renameSync(from, to);
    throw gone();
  });
  assert.deepEqual([readFileSync(path, "utf8"), moves], ["one", 1]);
  putFile(path, "two", (from, to) => {
    moves += 1;
    if (moves === 2) throw gone();
    renameSync(from, to);
  });
  assert.deepEqual([readFileSync(path, "utf8"), moves, readdirSync(folder)], ["two", 3, ["app-prefs.json"]]);
  assert.throws(() => putFile(path, "three", () => { throw gone(); }), /gone/);
  assert.throws(() => putFile(path, "three", () => { throw Object.assign(new Error("no"), { code: "EACCES" }); }), /no/);
});
