import assert from "node:assert/strict";
import { test } from "node:test";
import { isSafeKey } from "./safe-key.js";

const press = (given: Partial<Parameters<typeof isSafeKey>[0]>) => ({ type: "keyDown" as const, code: "KeyP", shift: true, alt: true, meta: true, control: false, ...given });

test("one key turns every plugin and theme off, and nothing close to it does", () => {
  assert.equal(isSafeKey(press({}), true), true);
  assert.equal(isSafeKey(press({ meta: false, control: true }), false), true);
  assert.equal(isSafeKey(press({ alt: false }), true), false);
  assert.equal(isSafeKey(press({ control: true }), true), false);
  assert.equal(isSafeKey(press({ type: "keyUp" }), true), false);
  assert.equal(isSafeKey(press({}), false), false);
});
