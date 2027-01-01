import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import type { Daemon } from "../daemon.js";
import type { PaneTerminal } from "../terminal.js";
import { AgentDetector, type DetectorSink } from "./detector.js";
import { AgentTracker, type MetadataEntry } from "./tracker.js";

function quietTerminal(): PaneTerminal {
  const terminal = Object.assign(new EventEmitter(), {
    pid: process.pid,
    exited: false,
    revision: 0,
    activeAt: Date.now() - 60_000,
    screen: { parser: { registerOscHandler: () => undefined } },
    flush: () => Promise.resolve(),
    read: () => ({ text: "" }),
  });
  return terminal as unknown as PaneTerminal;
}

test("a quiet terminal is looked at rarely and again right after it moves", async (t) => {
  const terminal = quietTerminal();
  const looks: number[] = [];
  const sink: DetectorSink = {
    agentProcessDetected: () => undefined,
    stateChanged: () => undefined,
    reportedAgentShellReturned: () => undefined,
    programStatusReported: () => undefined,
    programStatusActive: () => false,
    fullLifecycleActive: () => {
      looks.push(Date.now());
      return false;
    },
    selfReportedAgentActive: () => false,
  };
  const detector = new AgentDetector(new Map([["p", terminal]]), sink);
  t.after(() => detector.stop());
  detector.start();
  await sleep(3_500);
  const quiet = looks.length;
  assert.ok(quiet >= 1 && quiet <= 4, `${quiet} looks while quiet`);
  terminal.activeAt = Date.now();
  await sleep(1_500);
  assert.ok(looks.length - quiet >= 2, `${looks.length - quiet} looks after output`);
});

test("a metadata report that changes nothing tells nobody", () => {
  const published: string[] = [];
  const daemon = Object.assign(new EventEmitter(), {
    terminals: new Map(),
    paneInfoHooks: [],
    state: { panes: new Map([["p", { id: "p", workspaceId: "w", managedAgentKind: null, agentName: null, agentSession: null, agentResume: null }]]) },
    paneInfo: () => ({}),
    publish: (event: string) => published.push(event),
  });
  const tracker = new AgentTracker(daemon as unknown as Daemon);
  const report = (title: string | null, token: string) => {
    published.length = 0;
    const entry: MetadataEntry = { source: "user:test", agent: null, appliesToSource: null, title, displayAgent: null, stateLabels: null, reportedAt: Date.now(), expiresAt: null };
    tracker.reportMetadata("p", entry, null, new Map([["account", token]]), null, { title: false, displayAgent: false, stateLabels: false });
    return [...published];
  };
  assert.deepEqual(report("제목", "a"), ["pane_updated", "pane_agent_status_changed"]);
  assert.deepEqual(report("제목", "a"), []);
  assert.deepEqual(report("제목", "b"), ["pane_updated"]);
  assert.deepEqual(report("새 제목", "b"), ["pane_updated", "pane_agent_status_changed"]);
});
