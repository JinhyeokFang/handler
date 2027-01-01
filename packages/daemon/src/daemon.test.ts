import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyLaunch } from "./agent/runtime/claude-args.js";
import { AgentPaneHost } from "./agent/runtime/host.js";
import { Daemon } from "./daemon.js";
import { SessionState } from "./state.js";

function daemonWithPane() {
  const state = new SessionState();
  const { pane } = state.createWorkspace(null, { cwd: tmpdir() }, true);
  return { daemon: new Daemon(state, { socketPath: join(tmpdir(), "none.sock"), sessionPath: join(tmpdir(), "none.json"), binPath: null }), pane };
}

test("a pane whose Claude config folder has no plugin yet is still in the snapshot, with its title", () => {
  const { daemon, pane } = daemonWithPane();
  const host = new AgentPaneHost(daemon, { resumeOnRestore: false, continueInterrupted: false, keepAlive: false, holder: null, startupDelayMs: 0, claudeExecutable: () => null });
  daemon.agentPanes = host;
  host.register();
  const session = host.convert(pane, { ...emptyLaunch(), profile: "work", profileFixed: true }, {});
  assert.throws(() => session.env, /work/);
  const [info] = daemon.snapshot().panes;
  assert.equal(info!.terminal_title, `✳ ${session.title}`);
  assert.deepEqual(host.liveSessions(), []);
  host.kill(pane.id);
});

test("one part that fails does not take the rest of a pane's facts or the daemon with it", () => {
  const { daemon, pane } = daemonWithPane();
  daemon.paneInfoHooks.push(
    () => {
      throw new Error("broken part");
    },
    (_, info) => {
      info.title = "later part";
    },
  );
  assert.equal(daemon.paneInfo(pane).title, "later part");
});

test("an event reaches every listener when one of them fails, and a once listener hears it once", () => {
  const { daemon } = daemonWithPane();
  const heard: string[] = [];
  daemon.on("event", () => {
    throw new Error("broken listener");
  });
  daemon.once("event", ({ event }) => heard.push(`once ${event}`));
  daemon.on("event", ({ event }) => heard.push(event));
  daemon.publish("made_changed", {});
  daemon.publish("made_changed", {});
  assert.deepEqual(heard, ["once made_changed", "made_changed", "made_changed"]);
});
