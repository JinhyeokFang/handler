import assert from "node:assert/strict";
import { test } from "node:test";
import { settledLength } from "./settled.js";

const settled = (text: string, from = 0) => text.slice(from, settledLength(text, from));

test("once a paragraph starts after an empty line, what came before no longer changes", () => {
  assert.equal(settled("첫 문단"), "");
  assert.equal(settled("첫 문단\n\n"), "");
  assert.equal(settled("첫 문단\n\n둘"), "첫 문단\n\n");
  assert.equal(settled("첫 문단\n\n둘째\n\n## 셋", 6), "둘째\n\n");
});

test("text isn't split where a list or quote may continue", () => {
  assert.equal(settled("- 하나\n\n- 둘"), "");
  assert.equal(settled("1. 하나\n\n   이어진 글\n\n2. 둘"), "");
  assert.equal(settled("- 하나\n\n끝"), "- 하나\n\n");
});

test("a code block opened at the start of a line is split from its neighbors", () => {
  assert.equal(settled("앞 글\n```ts\na"), "앞 글\n");
  assert.equal(settled("- 하나\n```ts\na\n```\n"), "- 하나\n```ts\na\n```\n");
  assert.equal(settled("- 하나\n  ```ts\n  a\n  ```\n"), "");
});

test("code blocks aren't split at empty lines", () => {
  assert.equal(settled("```ts\na\n\nb"), "");
  assert.equal(settled("````\n```\n\nb\n````\n\n끝"), "````\n```\n\nb\n````\n\n");
});
