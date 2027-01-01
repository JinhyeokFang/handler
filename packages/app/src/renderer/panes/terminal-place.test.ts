import { test } from "node:test";
import assert from "node:assert/strict";
import { findRow } from "./terminal-place.js";

const reader = (lines: string[]) => (row: number) => lines[row] ?? null;

test("the same lines are found after new output pushed them up", () => {
  const before = Array.from({ length: 40 }, (_, i) => `line ${i}`);
  const after = [...before, "new 1", "new 2", "new 3"];
  const guess = after.length - (before.length - 20);
  assert.equal(findRow(reader(after), after.length, before.slice(20, 28), guess), 20);
});

test("lines that moved down are found below the guess", () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
  assert.equal(findRow(reader(lines), lines.length, lines.slice(30, 38), 10), 30);
});

test("the nearest match above wins when lines repeat", () => {
  const lines = Array.from({ length: 30 }, (_, i) => `tick ${i % 3}`);
  assert.equal(findRow(reader(lines), lines.length, ["tick 0", "tick 1"], 17), 15);
});

test("blank or trimmed lines are not found", () => {
  assert.equal(findRow(reader(["", "", "a"]), 3, ["", ""], 0), null);
  assert.equal(findRow(reader(["a", "b"]), 2, ["gone"], 1), null);
});
