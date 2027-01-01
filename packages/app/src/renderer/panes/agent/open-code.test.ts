import assert from "node:assert/strict";
import { test } from "node:test";
import { fenceCloses, openFence, pieceEnd } from "./open-code.js";

test("the first line of an open code block is read", () => {
  assert.deepEqual(openFence("```ts\na"), { head: "```ts\n", mark: "```", from: 6 });
  assert.equal(openFence("```ts"), null);
  assert.equal(openFence("글\n```ts\n"), null);
  assert.equal(openFence("```a`b\n"), null);
});

test("only a fence at least as long closes a code block", () => {
  assert.equal(fenceCloses("```ts\na\n```", "```", 6), true);
  assert.equal(fenceCloses("````\n```\n", "````", 5), false);
  assert.equal(fenceCloses("```\n    ```\n", "```", 4), false);
  assert.equal(fenceCloses("```\n```ts\n", "```", 4), false);
});

test("long code is split at line ends", () => {
  assert.equal(pieceEnd("a\n", 0), 0);
  assert.equal(pieceEnd(`${"a".repeat(2000)}\nb`, 0), 2001);
  assert.equal(pieceEnd("a".repeat(3000), 0), 0);
});
