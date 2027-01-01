import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_KEYS, parseConfigText } from "@handler/shared";
import { resolveKeymap, workingLabels } from "./keys.js";

function keymap(text: string, userFields: string[] = []) {
  const parsed = parseConfigText(text, null);
  if ("error" in parsed) throw new Error(parsed.error);
  return resolveKeymap(parsed.config, userFields, DEFAULT_KEYS as unknown as Record<string, unknown>);
}

const command = (key: string, action: string) => `[[keys.command]]\nkey = "${key}"\ntype = "plugin_action"\ncommand = "${action}"\n`;

test("keys the app turns into prefix keys are shown together", { skip: process.platform !== "darwin" && "expects macOS keys and symbols" }, () => {
  const km = keymap("");
  assert.deepEqual(workingLabels(km, km.actions.get("new_tab")!), ["cmd+t", "prefix+c"]);
});

test("direct keys the app uses first are left out", { skip: process.platform !== "darwin" && "expects macOS keys and symbols" }, () => {
  const km = keymap(command("prefix+shift+a", "t.first") + command("cmd+shift+a", "t.second"));
  const [first, second] = km.commands;
  assert.deepEqual(workingLabels(km, first!.bindings), ["shift+cmd+a", "prefix+shift+a"]);
  assert.deepEqual(workingLabels(km, second!.bindings), []);
});

test("default keys hidden by a user command are reported", () => {
  const km = keymap(command("prefix+shift+j", "t.taken"));
  assert.deepEqual(km.taken, [{ field: "keys.swap_pane_down", label: "prefix+shift+j", by: "keys.command[0].key" }]);
});
