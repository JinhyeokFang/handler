import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_KEYS, parseConfigText } from "@handler/shared";
import { resolveKeymap } from "./keys.js";

function keymap(text: string, suggested: { key: string; action: string; title: string }[]) {
  const parsed = parseConfigText(text, null);
  if ("error" in parsed) throw new Error(parsed.error);
  return resolveKeymap(parsed.config, [], DEFAULT_KEYS as unknown as Record<string, unknown>, suggested);
}

test("plugin shortcuts only take free keys and leave no diagnostics", () => {
  const plain = keymap("", []);
  const taken = [...plain.actions.values()].flat()[0]!.label;
  const found = keymap("", [
    { key: "prefix+alt+f9", action: "t.open", title: "열기" },
    { key: taken, action: "t.taken", title: "겹침" },
    { key: "not a key+", action: "t.bad", title: "틀림" },
  ]);
  assert.deepEqual(found.commands.map(({ command }) => command.command), ["t.open"]);
  assert.deepEqual(found.diagnostics, plain.diagnostics);
});
