import assert from "node:assert/strict";
import { test } from "node:test";
import { blamed, blaming } from "./plugin-blame.js";
import { pluginIn, spotOf } from "./plugin-place.js";

test("the plugin file and line come out of an error stack", () => {
  const stack = "TypeError: x is not a function\n    at create (handler-plugin://local/sample.one/ab12-cd/lib/view%20one.js?3:12:5)\n    at part (file:///app/renderer.js:1:2)";
  assert.deepEqual(spotOf(stack), { file: "lib/view one.js", line: 12 });
  assert.deepEqual(spotOf("at handler-plugin://local/sample.one/ab/app.js:7:1"), { file: "app.js", line: 7 });
  assert.deepEqual(spotOf("handler-plugin://local/sample.one/ab/work/one.js?2:3"), { file: "work/one.js", line: 3 });
  assert.equal(spotOf("at file:///app/renderer.js:1:2"), null);
});

test("a promise that fails is blamed on the plugin that asked, and others on nobody", async () => {
  assert.equal(pluginIn("handler-plugin://local/sample%2Eone/ab/app.js:3:1"), "sample.one");
  assert.equal(pluginIn("file:///app/renderer.js"), null);
  const error = new Error("daemon said no");
  await assert.rejects(blaming("sample.one", async () => { throw error; }), /daemon said no/);
  assert.equal(blamed(error)?.owner, "sample.one");
  assert.equal(blamed(Object.assign(new Error("x"), { stack: "at run (handler-plugin://local/sample.two/ab/app.js:7:1)" }))?.owner, "sample.two");
  assert.equal(blamed(new Error("own")), null);
  assert.equal(blamed("text"), null);
});
