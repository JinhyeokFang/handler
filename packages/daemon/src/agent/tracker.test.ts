import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { Daemon } from "../daemon.js";
import { AgentTracker } from "./tracker.js";

function setup(unseen = false) {
  const leaf = (id: string) => ({ root: { type: "pane", pane_id: id } });
  const pane = (id: string) => ({ id, workspaceId: "w", managedAgentKind: null, agentName: null, agentSession: null, agentResume: null, agentUnseen: unseen });
  const panes = new Map([["a", pane("a")], ["b", pane("b")]]);
  const daemon = Object.assign(new EventEmitter(), {
    terminals: new Map(),
    paneInfoHooks: [],
    state: { panes, focusedWorkspace: () => ({}), activeTab: () => leaf("a") },
    paneInfo: () => ({}),
    publish: () => undefined,
  });
  const tracker = new AgentTracker(daemon as unknown as Daemon);
  const report = (id: string, status: "working" | "idle") => tracker.reportRuntimeStatus(id, { agent: "claude", status, sessionId: null, sessionStartSource: null, reason: null });
  const status = (id: string) => {
    const info: Record<string, unknown> = {};
    tracker.fillPaneInfo(panes.get(id) as never, info as never);
    return info.agent_status;
  };
  const finish = (id: string) => {
    report(id, "idle");
    report(id, "working");
    report(id, "idle");
    return status(id);
  };
  return { daemon, tracker, panes, report, status, finish };
}

test("a session that finishes while no window shows it stays done until a window does", () => {
  const { daemon, tracker, panes, status, finish } = setup();
  daemon.emit("window_attached", "client-1");
  tracker.windowShows("client-1", []);
  assert.equal(finish("a"), "done");
  assert.equal(panes.get("a")!.agentUnseen, true);
  tracker.markActiveTabSeen();
  assert.equal(status("a"), "done");
  tracker.windowShows("client-1", ["a"]);
  assert.equal(status("a"), "idle");
  assert.equal(panes.get("a")!.agentUnseen, false);
  assert.equal(finish("a"), "idle");
  assert.equal(finish("b"), "done");
});

test("a window that never tells what it shows counts as showing the active tab", () => {
  const { daemon, finish } = setup();
  daemon.emit("window_attached", "client-1");
  assert.equal(finish("a"), "idle");
  assert.equal(finish("b"), "done");
});

test("a closed window shows nothing", () => {
  const { daemon, tracker, finish } = setup();
  daemon.emit("window_attached", "client-1");
  tracker.windowShows("client-1", ["a"]);
  daemon.emit("window_gone", "client-1");
  tracker.windowShows("client-1", ["a"]);
  assert.equal(finish("a"), "done");
});

test("a session nobody has seen is still done after the daemon starts again", () => {
  const { report, status } = setup(true);
  report("b", "idle");
  assert.equal(status("b"), "done");
});
