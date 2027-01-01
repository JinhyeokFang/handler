import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseConfigText } from "@handler/shared";
import { handlerCommand, mergedConfig, planConfig } from "./config.js";

function plan(theirs: string, mine: string) {
  const dir = mkdtempSync(join(tmpdir(), "herdr-import-"));
  writeFileSync(join(dir, "herdr.toml"), theirs);
  writeFileSync(join(dir, "config.toml"), mine);
  const { settings, keys } = planConfig(join(dir, "herdr.toml"), join(dir, "config.toml"));
  const text = mergedConfig(mine, [settings, keys]);
  const parsed = parseConfigText(text, null);
  assert.ok(!("error" in parsed), text);
  return { dir, settings, keys, text, ...parsed };
}

test("values already set stay, and only missing ones are added", () => {
  const { settings, config, text } = plan('[theme]\nname = "dracula"\n[ui]\nsidebar_width = 30\nconfirm_close = false\n', "# 내 설정\n[ui]\nsidebar_width = 40\n");
  assert.deepEqual(settings.kept, ["ui.sidebar_width"]);
  assert.equal(config.ui.sidebar_width, 40);
  assert.equal(config.ui.confirm_close, false);
  assert.equal(config.theme.name, "dracula");
  assert.match(text, /^# 내 설정/);
});

test("there is nothing to add the second time", () => {
  const theirs = '[ui]\nconfirm_close = false\n[ui.toast.herdr]\nposition = "bottom-left"\n[keys]\nnew_tab = "prefix+y"\n[[keys.command]]\nkey = "prefix+alt+n"\ntype = "shell"\ncommand = "herdr tab create"\n';
  const first = plan(theirs, "");
  assert.equal(first.settings.count, 2);
  assert.equal(first.keys.count, 2);
  const again = plan(theirs, first.text);
  assert.deepEqual([again.settings.count, again.keys.count, again.settings.kept, again.keys.kept], [0, 0, [], []]);
});

test("unknown settings aren't moved, and their names are kept", () => {
  const { settings, config } = plan('onboarding = false\n[ui]\nmade_up = 1\nsidebar_width = "wide"\n[nowhere]\na = 1\n', "");
  assert.deepEqual(settings.unsupported, ["ui.made_up", "ui.sidebar_width", "nowhere.a"]);
  assert.equal(settings.count, 0);
  assert.equal(config.onboarding, null);
});

test("lists with tables and sound files with relative paths are moved", () => {
  const { dir, settings, config } = plan('[ui.sidebar.agents]\nrows = [["state_icon", { token = "agent", bold = true }]]\n[ui.sound]\ndone_path = "sounds/done.wav"\n', "");
  assert.equal(settings.count, 2);
  assert.equal(JSON.stringify(config.ui.sidebar.agents.rows), JSON.stringify([["state_icon", { token: "agent", bold: true }]]));
  assert.equal(config.ui.sound.done_path, join(dir, "sounds", "done.wav"));
});

test("herdr in a shortcut's command is changed to Handler", () => {
  assert.equal(handlerCommand("herdr tab create --cwd $HERDR_ACTIVE_PANE_CWD; cd ~/herdr && herdr pane list"), "$HANDLER_BIN_PATH tab create --cwd $HANDLER_ACTIVE_PANE_CWD; cd ~/herdr && $HANDLER_BIN_PATH pane list");
});
