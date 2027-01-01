import assert from "node:assert/strict";
import { test } from "node:test";
import { spotOf } from "./plugin-place.js";

test("the plugin file and line come out of an error stack", () => {
  const stack = "TypeError: x is not a function\n    at create (handler-plugin://local/sample.one/ab12-cd/lib/view%20one.js?3:12:5)\n    at part (file:///app/renderer.js:1:2)";
  assert.deepEqual(spotOf(stack), { file: "lib/view one.js", line: 12 });
  assert.deepEqual(spotOf("at handler-plugin://local/sample.one/ab/app.js:7:1"), { file: "app.js", line: 7 });
  assert.deepEqual(spotOf("handler-plugin://local/sample.one/ab/work/one.js?2:3"), { file: "work/one.js", line: 3 });
  assert.equal(spotOf("at file:///app/renderer.js:1:2"), null);
});
