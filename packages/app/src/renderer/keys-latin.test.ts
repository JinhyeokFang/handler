import assert from "node:assert/strict";
import { test } from "node:test";
import { latinKey, readAsLatin, typedKey } from "./keys.js";

const press = (key: string, code: string, mods: { shiftKey?: boolean; altKey?: boolean } = {}) => ({ key, code, shiftKey: false, altKey: false, ...mods });

test("keys typed in Hangul are read by their Latin position", () => {
  assert.equal(latinKey(press("ㅓ", "KeyJ")), "j");
  assert.equal(latinKey(press("ㅓ", "KeyJ", { shiftKey: true })), "J");
  assert.equal(latinKey(press("Process", "KeyK")), "k");
  assert.equal(latinKey(press("₩", "Backquote")), "`");
});

test("Latin keys, named keys, and Option characters stay as they are", () => {
  assert.equal(latinKey(press("j", "KeyJ")), null);
  assert.equal(latinKey(press("?", "Slash", { shiftKey: true })), null);
  assert.equal(latinKey(press("Escape", "Escape")), null);
  assert.equal(latinKey(press("∆", "KeyJ", { altKey: true })), null);
  assert.equal(latinKey(press("j", "")), null);
});

test("the typed character stays even when the key is read differently", () => {
  const event = press("ㅓ", "KeyJ") as KeyboardEvent;
  readAsLatin(event);
  assert.equal(event.key, "j");
  assert.equal(typedKey(event), "ㅓ");
  const plain = press("j", "KeyJ") as KeyboardEvent;
  readAsLatin(plain);
  assert.equal(typedKey(plain), "j");
});
