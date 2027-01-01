import assert from "node:assert/strict";
import { test } from "node:test";
import { noticeOf } from "./notice.js";
import type { PaneInfo, SessionSnapshot } from "./protocol.js";

const pane = (more: Partial<PaneInfo>) => ({ pane_id: "w1:p1", tab_id: "w1:t1", agent: "claude", agent_status: "done", ...more }) as PaneInfo;
const snapshot = (...panes: PaneInfo[]) => ({ panes, tabs: [{ tab_id: "w1:t1" }] }) as unknown as SessionSnapshot;

test("a session started by another session ends quietly unless the setting asks for it", () => {
  const child = pane({ pane_id: "w1:p2", parent_pane_id: "w1:p1" });
  const all = snapshot(pane({}), child);
  assert.equal(noticeOf(all, child, "working", false)?.quiet, true);
  assert.equal(noticeOf(all, child, "working", true)?.quiet, false);
  assert.equal(noticeOf(all, pane({}), "working", false)?.quiet, false);
});

test("approval, a limit and a failure are requests, and nothing is said when nothing ended", () => {
  assert.equal(noticeOf(snapshot(), pane({ agent_status: "blocked" }), "working", false)?.title, "window.waiting_for_an_answer");
  assert.equal(noticeOf(snapshot(), pane({ agent_limit: { kind: null, resets_at: null, resume: false } }), "working", false)?.title, "window.stopped_by_a_limit");
  assert.equal(noticeOf(snapshot(), pane({ agent_end: { failed: true, typed: true } }), "working", false)?.title, "window.stopped_by_an_error");
  assert.equal(noticeOf(snapshot(), pane({}), "idle", false), null);
});
