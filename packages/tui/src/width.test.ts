import assert from "node:assert/strict";
import { test } from "node:test";
import { wrap } from "./lines.js";
import { cut, drawable, textWidth } from "./width.js";

test("hangul, emoji and joined emoji take two cells and marks take none", () => {
  assert.equal(textWidth("\uac00\ub098"), 4);
  assert.equal(textWidth("\u1112\u1161\u11ab"), 2);
  assert.equal(textWidth("a\u0301"), 1);
  assert.equal(textWidth("👍"), 2);
  assert.equal(textWidth("👨‍👩‍👧"), 2);
  assert.equal(textWidth("🇰🇷"), 2);
  assert.equal(textWidth("❤️"), 2);
  assert.equal(textWidth("─●…"), 3);
});

test("cut never splits a wide letter", () => {
  assert.equal(cut("\uac00\ub098\ub2e4", 5), "\uac00\ub098…");
  assert.equal(cut("\uac00\ub098\ub2e4", 4), "\uac00…");
  assert.equal(cut("abc", 3), "abc");
});

test("wrapped lines keep every letter and stay inside the width", () => {
  const text = "\uac00\ub098\ub2e4 long-word-that-does-not-fit \ub77c\ub9c8";
  const lines = wrap([{ text, style: 0 }], 10).map((line) => line.map((span) => span.text).join(""));
  assert.ok(lines.every((line) => textWidth(line) <= 10));
  assert.equal(lines.join("").replaceAll(" ", ""), text.replaceAll(" ", ""));
});

test("joined emoji and skin tones are drawn as their first picture so every terminal agrees on two cells", () => {
  assert.equal(drawable("👨‍👩‍👧"), "👨");
  assert.equal(drawable("👍🏽"), "👍");
  assert.equal(drawable("🇰🇷"), "🇰🇷");
  assert.equal(drawable("\uac00"), "\uac00");
});
