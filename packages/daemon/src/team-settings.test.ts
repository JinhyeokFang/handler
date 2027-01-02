import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { NewAgentPermissionMode, TeamSettings } from "@handler/shared";
import { emptyLaunch } from "./agent/runtime/claude-args.js";
import { withNewPaneDefaults } from "./agent/runtime/host.js";
import { captureSession, parseSnapshot, restoreSession } from "./persist.js";
import { SessionState } from "./state.js";
import { options, setOptions } from "./options.js";
import { addTeamSetting, patchTeamSettings, teamFolder } from "./team-settings.js";

test("workspace settings change only the given values, and null and empty text clear them", () => {
  const first = patchTeamSettings({}, { color: "blue", icon: " 🚚 ", model: "claude-opus-5-6", muted: true });
  assert.deepEqual(first, { color: "blue", icon: "🚚", model: "claude-opus-5-6", muted: true });
  assert.deepEqual(patchTeamSettings(first, { color: null, icon: "", muted: false }), { model: "claude-opus-5-6" });
});

test("workspace settings refuse unknown names and wrong values", () => {
  for (const patch of [{ colour: "blue" }, { color: "#123456" }, { effort: "huge" }, { permission_mode: "root" }, { cwd: "/없는/폴더" }, { muted: "yes" }]) assert.throws(() => patchTeamSettings({}, patch));
});

test("a workspace folder that is gone isn't used", () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-team-"));
  const settings = patchTeamSettings({}, { cwd: `${dir}/` });
  assert.equal(teamFolder(settings), dir);
  rmSync(dir, { recursive: true });
  assert.equal(teamFolder(settings), null);
});

test("workspace settings stay in the session file and come back", () => {
  const state = new SessionState();
  const { workspace } = state.createWorkspace("날씨 앱", { cwd: tmpdir() }, true);
  workspace.settings = { color: "teal", instructions: "한국어로 답한다" };
  state.createWorkspace("설정 없음", { cwd: tmpdir() }, false);
  const snapshot = parseSnapshot(JSON.stringify(captureSession(state).snapshot));
  assert.equal("handler_settings" in snapshot.workspaces[1]!, false);
  assert.deepEqual(restoreSession(snapshot, null).state.workspaces.map((w) => w.settings), [{ color: "teal", instructions: "한국어로 답한다" }, {}]);
});

test("workspace defaults only fill what a new pane left empty", () => {
  const team = { model: "claude-sonnet-5-6", effort: "high", permission_mode: "bypassPermissions" } as const;
  const fresh = withNewPaneDefaults({ ...emptyLaunch(), model: "claude-opus-5-6" }, team, "auto");
  assert.deepEqual([fresh.model, fresh.effort, fresh.permissionMode, fresh.allowDangerouslySkipPermissions], ["claude-opus-5-6", "high", "bypassPermissions", true]);
  const resumed = withNewPaneDefaults({ ...emptyLaunch(), resume: "a" }, team, "auto");
  assert.deepEqual([resumed.model, resumed.effort, resumed.permissionMode], [null, null, "bypassPermissions"]);
});

test("the permission mode of a new pane comes from the given value, the workspace settings, then the config file", () => {
  const mode = (launch: Partial<ReturnType<typeof emptyLaunch>>, team: TeamSettings, configured: NewAgentPermissionMode) => withNewPaneDefaults({ ...emptyLaunch(), ...launch }, team, configured).permissionMode;
  assert.equal(mode({}, {}, "auto"), "auto");
  assert.equal(mode({ resume: "a" }, {}, "auto"), "auto");
  assert.equal(mode({}, { permission_mode: "plan" }, "auto"), "plan");
  assert.equal(mode({ permissionMode: "acceptEdits" }, { permission_mode: "plan" }, "auto"), "acceptEdits");
  assert.equal(mode({}, {}, "inherit"), null);
  assert.equal(withNewPaneDefaults(emptyLaunch(), {}, "bypassPermissions").allowDangerouslySkipPermissions, true);
});

test("an item a plugin adds is read by that plugin, and refused once it is removed", () => {
  const off = addTeamSetting("kind_of_work", (value) => (value === "" ? undefined : String(value).toUpperCase()));
  assert.deepEqual(patchTeamSettings({}, { kind_of_work: "a" }), { kind_of_work: "A" });
  assert.deepEqual(patchTeamSettings({ kind_of_work: "A" } as object, { kind_of_work: "" }), {});
  off();
  assert.throws(() => patchTeamSettings({}, { kind_of_work: "a" }));
});

test("a workspace keeps its own themes, and an empty list is the plain look", () => {
  const worn = patchTeamSettings({}, { theme: ["paper"] });
  assert.deepEqual(worn, { theme: ["paper"] });
  assert.deepEqual(patchTeamSettings(worn, { theme: [] }), { theme: [] });
  assert.deepEqual(patchTeamSettings(worn, { theme: null }), {});
  assert.throws(() => patchTeamSettings({}, { theme: "paper" }));
});

test("a model chosen for a workspace belongs to one agent", () => {
  const before = options();
  try {
    setOptions({ ...before, agents: { ...before.agents, default: "codex" } });
    assert.deepEqual(patchTeamSettings({ model: "opus", effort: "max" }, { model: "gpt" }), { agent: "codex", model: "gpt" });
    assert.deepEqual(patchTeamSettings({ model: "opus" }, { color: "blue" }), { model: "opus", color: "blue" });
    assert.deepEqual(patchTeamSettings({ agent: "gemini", model: "deep" }, { effort: "high" }), { agent: "gemini", model: "deep", effort: "high" });
  } finally {
    setOptions(before);
  }
});
