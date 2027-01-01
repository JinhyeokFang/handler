import assert from "node:assert/strict";
import { test } from "node:test";
import { keepUndo, takeUndo } from "./undo.js";

test("the undo history continues only when the text and the editor match", () => {
  const kept = keepUndo("lines", "가나다", [1, 2], [3]);
  assert.deepEqual(takeUndo("lines", "가나다", kept), { past: [1, 2], future: [3] });
  assert.equal(takeUndo("lines", "가나라", kept), null);
  assert.equal(takeUndo("blocks", "가나다", kept), null);
  assert.equal(takeUndo("lines", "가나다", undefined), null);
});

test("nothing is handed over without a history", () => {
  assert.equal(keepUndo("lines", "가나다", [], []), null);
});

test("a large history drops the oldest entries first", () => {
  const long = "a".repeat(600_000);
  assert.deepEqual(keepUndo("lines", "", ["처음", long, "나중", long], [])?.past, ["나중", long]);
});
