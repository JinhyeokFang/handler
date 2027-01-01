import assert from "node:assert/strict";
import { test } from "node:test";
import { assemble, isJamo } from "./hangul.js";

test("letters typed in order are composed into syllables", () => {
  assert.equal(assemble("ㅎㅏㄴㄱㅡㄹ"), "한글");
  assert.equal(assemble("ㅎㅏㄴㅏ"), "하나");
  assert.equal(assemble("ㅇㅇ"), "ㅇㅇ");
  assert.equal(assemble("ㅏㄴ"), "ㅏㄴ");
  assert.equal(assemble("ㄸㅏㅃㅏ"), "따빠");
});

test("compound vowels and finals are made, and the final splits when a vowel follows", () => {
  assert.equal(assemble("ㅇㅗㅐㅇㅏㄴㄷㅗㅐ"), "왜안돼");
  assert.equal(assemble("ㅇㅓㅂㅅㄷㅏ"), "없다");
  assert.equal(assemble("ㅇㅓㅂㅅㅇㅓ"), "없어");
  assert.equal(assemble("ㄱㅏㅂㅅㅣ"), "갑시");
  assert.equal(assemble("ㅇㅣㅆㅇㅓ"), "있어");
});

test("only Hangul letters count as letters", () => {
  assert.equal(isJamo("ㅎ"), true);
  assert.equal(isJamo("ㅣ"), true);
  assert.equal(isJamo("가"), false);
  assert.equal(isJamo("a"), false);
});
