import { test } from "node:test";
import assert from "node:assert/strict";
import { hunksBetween, hunksOfDiff, wholeFile } from "./patch.js";

test("two separate edits become two hunks with three lines around each", () => {
  const before = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  const after = before.with(4, "five").toSpliced(24, 1);
  const hunks = hunksBetween(`${before.join("\n")}\n`, `${after.join("\n")}\n`);
  assert.deepEqual(hunks.map(({ oldStart, oldLines, newStart, newLines }) => [oldStart, oldLines, newStart, newLines]), [[2, 7, 2, 7], [22, 7, 22, 6]]);
  assert.deepEqual(hunks[0]!.lines, [" line 2", " line 3", " line 4", "-line 5", "+five", " line 6", " line 7", " line 8"]);
});

test("the same text and a new file", () => {
  assert.deepEqual(hunksBetween("a\n", "a\n"), []);
  assert.deepEqual(hunksBetween("", "a\nb\n")[0]!.lines, ["+a", "+b"]);
  assert.deepEqual(wholeFile("a\n", "-"), [{ oldStart: 1, newStart: 1, oldLines: 1, newLines: 0, lines: ["-a"] }]);
});

test("a unified diff is read", () => {
  const hunks = hunksOfDiff("--- a/x\n+++ b/x\n@@ -3,2 +3,2 @@ fn\n keep\n-old\n+new\n@@ -9 +9 @@\n-x\n+y\n\\ No newline at end of file\n");
  assert.deepEqual(hunks.map(({ oldStart, lines }) => [oldStart, lines]), [[3, [" keep", "-old", "+new"]], [9, ["-x", "+y"]]]);
});
