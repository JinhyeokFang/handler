import assert from "node:assert/strict";
import { test } from "node:test";
import { laterAsk, laterUrl } from "./later.js";

test("the place and size of a picture to fetch later are kept in its address", () => {
  const url = laterUrl({ type: "later", media_type: "image/png", message: "m1", index: 2, width: 800, height: 600, at: 120 }, "t1");
  assert.deepEqual(laterAsk(url), { uuid: "m1", tool_use_id: "t1", index: 2, at: 120, width: 800, height: 600 });
  assert.equal(laterAsk("blob:file:///x"), null);
});
