import assert from "node:assert/strict";
import { test } from "node:test";
import { press } from "../input.js";
import { Editor } from "./editor.js";

test("backspace removes a whole letter, also a joined emoji", () => {
  const editor = new Editor();
  editor.insert("\ud55c\uae00👨‍👩‍👧");
  editor.key(press("backspace"));
  assert.equal(editor.text, "\ud55c\uae00");
  editor.key(press("backspace"));
  assert.equal(editor.text, "\ud55c");
});

test("letters sent in pieces are joined", () => {
  const editor = new Editor();
  editor.insert("\u1112\u1161\u11ab");
  assert.equal(editor.text, "\ud55c");
});

test("the caret follows wrapped lines", () => {
  const editor = new Editor();
  editor.insert("\uac00\ub098\ub2e4\ub77c\nab");
  assert.deepEqual(editor.rows(4).rows.map(({ text }) => text), ["\uac00\ub098", "\ub2e4\ub77c", "ab"]);
  assert.deepEqual([editor.rows(4).row, editor.rows(4).col], [2, 2]);
  editor.moveRow(4, -1);
  assert.deepEqual([editor.rows(4).row, editor.rows(4).col], [1, 2]);
  editor.set("abcd");
  assert.deepEqual([editor.rows(4).row, editor.rows(4).col], [1, 0]);
});

test("word and line keys", () => {
  const editor = new Editor();
  editor.insert("one two three");
  editor.key(press("w", { ctrl: true }));
  assert.equal(editor.text, "one two ");
  editor.key(press("a", { ctrl: true }));
  editor.key(press("k", { ctrl: true }));
  assert.equal(editor.text, "");
});
