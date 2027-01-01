import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { claudeFlag, paneSection, setPaneAdditions, withPaneAdditions } from "./pane-additions.js";
import type { InstalledPluginInfo } from "./types.js";

const plugin = (pane: unknown, enabled = true) => ({ enabled, pane: paneSection(pane).value }) as InstalledPluginInfo;

afterEach(() => setPaneAdditions([]));

test("a plugin adds variables made from the ones a pane already has", () => {
  setPaneAdditions([plugin({ env: { TEAM_PANE: "${HANDLER_PANE_ID}", TEAM_TAB: "tab ${HANDLER_TAB_ID}", TEAM: "blue" } })]);
  assert.deepEqual(withPaneAdditions({ HANDLER_PANE_ID: "w1:p1" }), { HANDLER_PANE_ID: "w1:p1", TEAM_PANE: "w1:p1", TEAM: "blue" });
});

test("a plugin that is off adds no variables, and a saved flag it renamed is still understood", () => {
  setPaneAdditions([plugin({ env: { TEAM: "blue" }, claude_flags: { "--handler-old": "--handler-new" } }, false)]);
  assert.deepEqual(withPaneAdditions({ A: "1" }), { A: "1" });
  assert.equal(claudeFlag("--handler-old"), "--handler-new");
});

test("names Handler needs for itself and Claude's own flags are refused", () => {
  const { value, warnings } = paneSection({ env: { PATH: "/x", HANDLER_ENV: "0", HERDR_ENV: "0", lower: "1", OK: "1" }, claude_flags: { "--model": "--handler-model", "--handler-old": "--handler-new" } });
  assert.deepEqual(value, { env: { OK: "1" }, claude_flags: { "--handler-old": "--handler-new" } });
  assert.equal(warnings.length, 5);
});
