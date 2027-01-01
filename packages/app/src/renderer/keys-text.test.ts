import assert from "node:assert/strict";
import { test } from "node:test";
import { keyMatches, keyText } from "./keys.js";

test("text written in settings is shown with Mac symbols", { skip: process.platform !== "darwin" && "expects macOS keys and symbols" }, () => {
  assert.equal(keyText("cmd+alt+f"), "⌥⌘F");
  assert.equal(keyText("alt+cmd+up / alt+cmd+down"), "⌥⌘↑ / ⌥⌘↓");
  assert.equal(keyText("prefix+shift+n"), "prefix ⇧N");
  assert.equal(keyText("prefix+shift+tab"), "prefix ⇧Tab");
  assert.equal(keyText("cmd+1..9"), "⌘1~9");
  assert.equal(keyText("cmd+= / cmd+-"), "⌘= / ⌘-");
  assert.equal(keyText("cmd+/"), "⌘/");
  assert.equal(keyText("shift shift"), "⇧ ⇧");
  assert.equal(keyText("esc"), "Esc");
});

test("text that can't be read is shown as it is", () => {
  assert.equal(keyText("unset"), "unset");
});

test("a key is found by its written form, its symbol, or its name", () => {
  for (const query of ["cmd+alt+f", "alt+cmd+f", "⌥⌘F", "⌘⌥f", "option", "command f", "cmd"]) assert.equal(keyMatches("cmd+alt+f", query), true, query);
  for (const query of ["ctrl", "⌃", "cmd+g", "⇧⌘F", "대시보드", ""]) assert.equal(keyMatches("cmd+alt+f", query), false, query);
});

test("keys written side by side only match within one key", () => {
  assert.equal(keyMatches("cmd+f / alt+up", "alt+f"), false);
  assert.equal(keyMatches("cmd+f / alt+up", "⌥↑"), true);
});

test("number keys are found by their digits", () => {
  for (const query of ["cmd+3", "⌘1~9", "cmd+1..9", "⌘1-9"]) assert.equal(keyMatches("cmd+1..9", query), true, query);
});
