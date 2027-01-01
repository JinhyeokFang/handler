import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BUNDLED_CLAUDE_HOOK } from "./bundled.js";

test("the hook inside the app is the same as the hook file it is generated from", () => {
  const file = fileURLToPath(new URL("../../../../hooks/handler-agent-state.sh", import.meta.url));
  assert.equal(BUNDLED_CLAUDE_HOOK, readFileSync(file, "utf8"));
});
