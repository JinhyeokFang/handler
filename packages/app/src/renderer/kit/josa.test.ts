import assert from "node:assert/strict";
import { test } from "node:test";
import { josa } from "./josa.js";

test("the particle fits the final consonant", () => {
  assert.equal(josa("지도", "을"), "지도를");
  assert.equal(josa("날씨", "은"), "날씨는");
  assert.equal(josa("결과.md", "을"), "결과.md를");
  assert.equal(josa("package.json", "이"), "package.json이");
  assert.equal(josa("opus-5-6", "으로"), "opus-5-6으로");
  assert.equal(josa("「서울」", "으로"), "「서울」로");
  assert.equal(josa("팀장", "으로"), "팀장으로");
});
