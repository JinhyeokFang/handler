import assert from "node:assert/strict";
import { test } from "node:test";
import type { Daemon } from "../daemon.js";
import type { PluginRuntime } from "./runtime.js";
import type { InstalledPluginInfo, PluginCommandLogInfo, PluginInvocationContext, PluginManifestAction } from "./types.js";
import { WindowActions } from "./window-actions.js";

const plugin = { plugin_id: "t.view" } as InstalledPluginInfo;
const action = { id: "open", title: "Open", command: [], contexts: ["pane"] } as unknown as PluginManifestAction;
const context = { focused_pane_id: "w1:p1", selected_text: null } as unknown as PluginInvocationContext;

function setup(answer: (windowActions: WindowActions, logId: string) => void, takenWithin = 1000) {
  const logs: PluginCommandLogInfo[] = [];
  const asked: unknown[] = [];
  const runtime = {
    startLog: () => {
      const log = { log_id: `plugin-log-${logs.length + 1}`, plugin_id: "t.view", action_id: "open", command: [], status: "running", started_unix_ms: 1, error: null } as unknown as PluginCommandLogInfo;
      logs.push(log);
      return log;
    },
  } as unknown as PluginRuntime;
  const daemon = {
    publish: (event: string, data: { log_id: string }, audience: string) => {
      asked.push([event, data, audience]);
      queueMicrotask(() => answer(windowActions, data.log_id));
    },
  } as unknown as Daemon;
  const windowActions: WindowActions = new WindowActions(daemon, runtime, takenWithin);
  return { windowActions, logs, asked };
}

test("an action without a command is handed to the window, and the log follows what the window reports", async () => {
  const { windowActions, logs, asked } = setup((actions, logId) => actions.report({ logId, status: "running", error: null }));
  const log = await windowActions.start(plugin, action, context);
  assert.deepEqual(asked, [["plugin_action_requested", { log_id: log.log_id, action_id: "t.view.open", context: { focused_pane_id: "w1:p1" } }, "window"]]);
  assert.equal(log.status, "running");
  windowActions.report({ logId: log.log_id, status: "failed", error: "no folder" });
  assert.deepEqual([logs[0]!.status, logs[0]!.error], ["failed", "no folder"]);
  windowActions.report({ logId: log.log_id, status: "succeeded", error: null });
  assert.equal(logs[0]!.status, "failed");
});

test("a window that doesn't have the action, or never answers, is an error", async () => {
  const without = setup((actions, logId) => actions.report({ logId, status: "failed", error: "not here" }));
  await assert.rejects(without.windowActions.start(plugin, action, context), { code: "plugin_action_needs_app", message: "not here" });
  const silent = setup(() => undefined, 10);
  await assert.rejects(silent.windowActions.start(plugin, action, context), { code: "plugin_action_needs_app" });
  assert.equal(silent.logs[0]!.status, "failed");
});
