import { test } from "node:test";
import assert from "node:assert/strict";
import { decodePublicNumber, encodePublicNumber } from "@handler/shared";
import { SIDE_ENTRYPOINT_ID, SIDE_PLUGIN_ID, SessionState, unavailableDirectoryError, leafPaneIds } from "./state.js";
import { encodeKey } from "./keys.js";
import { captureSession, parseSnapshot, restoreSession } from "./persist.js";
import { planAgentResumes, shellCommandFromArgv } from "./agent-resume.js";
import { paneEnvironment } from "./terminal.js";

test("public ids follow herdr's bijective base-32 alphabet", () => {
  assert.equal(encodePublicNumber(1), "1");
  assert.equal(encodePublicNumber(9), "9");
  assert.equal(encodePublicNumber(10), "A");
  assert.equal(encodePublicNumber(18), "J");
  assert.equal(encodePublicNumber(32), "0");
  assert.equal(encodePublicNumber(33), "11");
  for (const n of [1, 17, 32, 33, 1024, 99999]) assert.equal(decodePublicNumber(encodePublicNumber(n)), n);
});

test("workspace, tab and pane ids use herdr shapes", () => {
  const state = new SessionState();
  const { workspace, tab, pane } = state.createWorkspace(null, { cwd: "/tmp/project" }, true);
  assert.equal(workspace.id, "w1");
  assert.equal(workspace.customName, null);
  assert.equal(state.workspaceLabel(workspace), "project");
  assert.equal(tab.number, 1);
  assert.equal(tab.id, "w1:t1");
  assert.equal(pane.id, "w1:p1");
  const second = state.splitPane(pane.id, "right", 0.5, { cwd: "/tmp" }, true);
  assert.equal(second.id, "w1:p2");
  const created = state.createTab(workspace.id, null, { cwd: "/tmp" }, false);
  assert.equal(created.tab.id, "w1:t2");
  assert.equal(created.pane.id, "w1:p3");
});

test("split and close keep the layout tree consistent", () => {
  const state = new SessionState();
  const { tab, pane } = state.createWorkspace(null, { cwd: "/tmp" }, true);
  const right = state.splitPane(pane.id, "right", 0.5, { cwd: "/tmp" }, true);
  const down = state.splitPane(right.id, "down", 0.5, { cwd: "/tmp" }, false);
  assert.deepEqual(leafPaneIds(tab.root), [pane.id, right.id, down.id]);
  assert.equal(tab.focusedPaneId, right.id);

  state.removePane(right.id);
  assert.deepEqual(leafPaneIds(tab.root), [pane.id, down.id]);
  assert.equal(tab.focusedPaneId, pane.id);
});

test("closing the last pane closes its tab and then its workspace", () => {
  const state = new SessionState();
  const first = state.createWorkspace("a", { cwd: "/tmp" }, true);
  const second = state.createWorkspace("b", { cwd: "/tmp" }, true);
  assert.equal(state.focusedWorkspaceId, second.workspace.id);
  const result = state.removePane(second.pane.id);
  assert.equal(result.closedTabId, second.tab.id);
  assert.equal(result.closedWorkspaceId, second.workspace.id);
  assert.equal(state.focusedWorkspaceId, first.workspace.id);
});

test("session round-trips through herdr session.json version 3", () => {
  const state = new SessionState();
  const { workspace, pane } = state.createWorkspace("할 일 앱", { cwd: "/tmp" }, true);
  const lower = state.splitPane(pane.id, "down", 0.3, { cwd: "/var" }, false);
  lower.agentSession = { source: "herdr:claude", agent: "claude", kind: "id", value: "abc-123" };
  const second = state.createTab(workspace.id, "둘째", { cwd: "/tmp" }, true);
  state.closeTab(state.workspace(workspace.id).tabs[0]!.id);
  state.createTab(workspace.id, null, { cwd: "/usr" }, false);
  const { snapshot } = captureSession(state);
  assert.equal(snapshot.version, 3);
  assert.deepEqual(snapshot.workspaces[0]!.public_tab_numbers, [2, 3]);
  const json = JSON.parse(JSON.stringify(snapshot));
  const restored = restoreSession(parseSnapshot(JSON.stringify(json)), null).state;
  const ws = restored.workspace("w1");
  assert.equal(ws.customName, "할 일 앱");
  assert.deepEqual(ws.tabs.map((t) => t.id), [second.tab.id, "w1:t3"]);
  assert.equal(restored.tabLabel(ws.tabs[0]!), "둘째");
  assert.equal(restored.tabLabel(ws.tabs[1]!), "2");
  assert.equal(ws.activeTabId, second.tab.id);
  assert.equal(restored.nextWorkspaceCounter, 2);
  assert.equal(restored.createWorkspace(null, { cwd: "/tmp" }, false).workspace.id, "w2");
  restored.reserveWorkspaceIds(["w5"]);
  assert.equal(restored.createWorkspace(null, { cwd: "/tmp" }, false).workspace.id, "w6");
  assert.equal(restored.createTab("w1", null, { cwd: "/tmp" }, false).pane.id, "w1:p5");
});

test("restore keeps panes whose directory is gone and marks them", () => {
  const state = new SessionState();
  state.createWorkspace(null, { cwd: "/definitely/missing/dir" }, true);
  const restored = restoreSession(captureSession(state).snapshot, null).state;
  assert.equal(restored.pane("w1:p1").restoreError, unavailableDirectoryError());
});

test("agent sessions plan claude --resume once per session", () => {
  const state = new SessionState();
  const { workspace, pane } = state.createWorkspace(null, { cwd: "/tmp" }, true);
  pane.agentSession = { source: "herdr:claude", agent: "claude", kind: "id", value: "s-1" };
  const dup = state.createTab(workspace.id, null, { cwd: "/tmp" }, false).pane;
  dup.agentSession = { source: "herdr:claude", agent: "claude", kind: "id", value: "s-1" };
  const plans = planAgentResumes(state);
  assert.deepEqual(plans.map((p) => [p.paneId, p.argv.join(" ")]), [["w1:p1", "claude --resume s-1"]]);
  assert.equal(dup.agentSession, null);
  assert.equal(shellCommandFromArgv(["claude", "--resume", "a b"]), "claude --resume 'a b'");
});

test("send_keys names encode to terminal bytes", () => {
  assert.equal(encodeKey("Enter"), "\r");
  assert.equal(encodeKey("C-c"), "\x03");
  assert.equal(encodeKey("ctrl+c"), "\x03");
  assert.equal(encodeKey("shift+tab"), "\x1b[Z");
  assert.equal(encodeKey("up"), "\x1b[A");
  assert.equal(encodeKey("ctrl+left"), "\x1b[1;5D");
  assert.equal(encodeKey("alt+b"), "\x1bb");
  assert.equal(encodeKey("A"), "A");
  assert.throws(() => encodeKey("nope-key"));
});

test("pane environment sets HANDLER_* and drops HERDR_*", () => {
  const env = paneEnvironment(
    { PATH: "/bin", HERDR_PANE_ID: "wJ:p9", HERDR_ENV: "1", CLAUDECODE: "1", HANDLER_PANE_ID: "old", FPATH: "/grown" },
    { workspaceId: "w1", tabId: "w1:t1", paneId: "w1:p1", socketPath: "/s/handler.sock", binPath: null },
  );
  assert.equal(env.HERDR_PANE_ID, undefined);
  assert.equal(env.HERDR_ENV, undefined);
  assert.equal(env.CLAUDECODE, undefined);
  assert.equal(env.HANDLER_ENV, "1");
  assert.equal(env.HANDLER_PANE_ID, "w1:p1");
  assert.equal(env.HANDLER_TAB_ID, "w1:t1");
  assert.equal(env.HANDLER_WORKSPACE_ID, "w1");
  assert.equal(env.HANDLER_SOCKET_PATH, "/s/handler.sock");
  assert.equal(env.TERM, "xterm-256color");
  assert.equal(env.PATH, "/bin");
  assert.equal(env.FPATH, undefined);
});

test("agent panes survive a restart as agent panes, and herdr claude panes come back as agent panes", () => {
  const state = new SessionState();
  const { workspace, pane } = state.createWorkspace(null, { cwd: "/tmp" }, true);
  pane.kind = "agent";
  const fresh = state.createTab(workspace.id, null, { cwd: "/tmp", kind: "agent" }, false).pane;
  const shell = state.createTab(workspace.id, null, { cwd: "/tmp" }, false).pane;
  const { snapshot } = captureSession(state);
  const saved = snapshot.workspaces[0]!.tabs.flatMap((t) => Object.values(t.panes));
  assert.deepEqual(saved.map((p) => p.handler_kind ?? null), ["agent", "agent", null]);
  const restored = restoreSession(parseSnapshot(JSON.stringify(snapshot)), null).state;
  assert.equal(restored.pane(pane.id).kind, "agent");
  assert.equal(restored.pane(fresh.id).kind, "agent");
  assert.equal(restored.pane(shell.id).kind, "terminal");

  const herdr = parseSnapshot(JSON.stringify({
    version: 3,
    workspaces: [{
      id: "w7", custom_name: "할 일 앱", identity_cwd: "/tmp",
      public_pane_numbers: { "11": 4, "12": 5 }, next_public_pane_number: 6, public_tab_numbers: [3], next_public_tab_number: 4,
      tabs: [{ custom_name: null, layout: { Split: { direction: "Horizontal", ratio: 0.5, first: { Pane: 11 }, second: { Pane: 12 } } },
        panes: { "11": { cwd: "/tmp", agent_session: { source: "herdr:claude", agent: "claude", kind: "id", value: "s-1" } },
                 "12": { cwd: "/tmp", agent_session: { source: "herdr:claude", agent: "claude", kind: "id", value: "s-1" } } },
        zoomed: false, focused: 11, root_pane: 11 }],
      active_tab: 0,
    }],
    active: 0, selected: 0,
  }));
  const imported = restoreSession(herdr, null).state;
  assert.equal(imported.pane("w7:p4").kind, "agent");
  assert.equal(imported.pane("w7:p5").kind, "agent");
  planAgentResumes(imported);
  assert.equal(imported.pane("w7:p4").kind, "agent");
  assert.equal(imported.pane("w7:p5").kind, "terminal");
  assert.equal(imported.pane("w7:p5").agentSession, null);
});

test("environment workspaces keep their kind through session.json", () => {
  const state = new SessionState();
  state.createWorkspace("할 일 앱", { cwd: "/tmp" }, true);
  const backend = state.createWorkspace("backend", { cwd: "/tmp" }, false, "environment").workspace;
  assert.deepEqual(state.teams().map((w) => w.id), ["w1"]);
  assert.deepEqual(state.workspaces.filter((w) => w.kind === "environment").map((w) => w.id), [backend.id]);
  const { snapshot } = captureSession(state);
  assert.equal(snapshot.workspaces[0]!.handler_kind, undefined);
  assert.equal(snapshot.workspaces[1]!.handler_kind, "environment");
  const restored = restoreSession(parseSnapshot(JSON.stringify(snapshot)), null).state;
  assert.deepEqual(restored.workspaces.map((w) => [w.id, w.kind, w.customName]), [
    ["w1", "team", "할 일 앱"],
    ["w2", "environment", "backend"],
  ]);
  restored.setWorkspaceKind("w2", "team");
  assert.equal(restored.workspace("w2").kind, "team");
});

const sideRequest = { cwd: "/tmp", kind: "plugin" as const, label: "사이드", plugin: { plugin_id: SIDE_PLUGIN_ID, entrypoint_id: SIDE_ENTRYPOINT_ID, placement: "split" as const, params: {} } };

test("closing and opening the side panel again keeps its last width", () => {
  const state = new SessionState();
  const { tab } = state.createWorkspace(null, { cwd: "/tmp" }, true);
  const first = state.addSidePane(tab.id, sideRequest);
  state.setSplitRatio(tab.id, "", 0.7);
  state.removePane(first.id);
  assert.equal(state.sidePane(tab), null);
  state.addSidePane(tab.id, sideRequest);
  assert.equal(tab.root.type === "split" && tab.root.ratio, 0.7);
});

test("the side panel's view, folder, and console are the same after saving and reading", () => {
  const state = new SessionState();
  const { tab } = state.createWorkspace(null, { cwd: "/tmp" }, true);
  state.addSidePane(tab.id, sideRequest);
  const shell = state.createDetachedPane(tab.id, { cwd: "/usr", popupId: `side:${tab.id}` });
  Object.assign(state.side(tab), { view: "console", folder: "/usr", consolePaneId: shell.id });
  const restored = restoreSession(parseSnapshot(JSON.stringify(captureSession(state).snapshot)), null).state;
  const again = restored.tab(tab.id);
  assert.deepEqual(again.side, { view: "console", ratio: 0.5, folder: "/usr", consolePaneId: shell.id });
  assert.equal(restored.pane(shell.id).popupId, `side:${tab.id}`);
  assert.ok(restored.sidePane(again));
  assert.notEqual(restored.createDetachedPane(tab.id, { cwd: "/tmp" }).id, shell.id);
});

test("when the console shell ends, the tab stays and only the console goes away", () => {
  const state = new SessionState();
  const { tab } = state.createWorkspace(null, { cwd: "/tmp" }, true);
  const side = state.addSidePane(tab.id, sideRequest);
  const shell = state.createDetachedPane(tab.id, { cwd: "/tmp", popupId: `side:${tab.id}` });
  state.side(tab).consolePaneId = shell.id;
  assert.equal(state.focusPane(shell.id).id, side.id);
  assert.deepEqual(state.removePane(shell.id), { closedTabId: null, closedWorkspaceId: null });
  assert.equal(state.side(tab).consolePaneId, null);
  assert.equal(leafPaneIds(tab.root).length, 2);
});
