import assert from "node:assert/strict";
import { test } from "node:test";
import { groupStatus, holdKeyOf, shownStatus } from "./status.js";

test("a group shows what needs the user first, then work, then a reached limit", () => {
  assert.equal(groupStatus(["idle", "done", "limit"]), "limit");
  assert.equal(groupStatus(["limit", "working"]), "working");
  assert.equal(groupStatus(["working", "blocked"]), "blocked");
  assert.equal(groupStatus([]), "unknown");
  assert.equal(shownStatus({ agent_status: "idle", agent_limit: { kind: null, resets_at: null, resume: false } }), "limit");
});

test("a held pane is found by its whole id, with or without a reason", () => {
  assert.equal(holdKeyOf(["hold:w1:p2 나중에"], "w1:p2"), "hold:w1:p2 나중에");
  assert.equal(holdKeyOf(["hold:w1:p2"], "w1:p2"), "hold:w1:p2");
  assert.equal(holdKeyOf(["hold:w1:p23"], "w1:p2"), null);
});
