import assert from "node:assert/strict";
import { test } from "node:test";
import { readUtf8 } from "./locale.js";

test("a service started without a language still reads UTF-8, and a chosen language stays", () => {
  const none: NodeJS.ProcessEnv = { PATH: "/bin", LANG: "" };
  readUtf8(none);
  assert.equal(none.LC_CTYPE, "C.UTF-8");
  for (const key of ["LC_ALL", "LC_CTYPE", "LANG"]) {
    const chosen: NodeJS.ProcessEnv = { [key]: "ko_KR.UTF-8" };
    readUtf8(chosen);
    assert.deepEqual(chosen, { [key]: "ko_KR.UTF-8" });
  }
});
