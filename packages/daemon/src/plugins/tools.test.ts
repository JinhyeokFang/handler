import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appEntries } from "./app-files.js";
import { loadPluginManifest } from "./manifest.js";
import { missingTools } from "./tools.js";

function plugin(requires: string) {
  const root = mkdtempSync(join(tmpdir(), "handler-tools-"));
  writeFileSync(join(root, "handler-plugin.toml"), `id = "t.tools"\nname = "T"\nversion = "0.1.0"\nplatforms = ["macos", "linux"]\nrequires = ${requires}\n\n[[actions]]\nid = "open"\ntitle = "열기"\nkey = "prefix+z"\n`);
  return { root, info: loadPluginManifest(root, true) };
}

test("a tool counts as present only if PATH has a file that can be run", () => {
  const { root, info } = plugin('["found-tool", "plain-file", "folder-tool"]');
  writeFileSync(join(root, "found-tool"), "");
  chmodSync(join(root, "found-tool"), 0o755);
  writeFileSync(join(root, "plain-file"), "");
  mkdirSync(join(root, "folder-tool"));
  assert.deepEqual(missingTools(info, `/nowhere::${root}`), ["plain-file", "folder-tool"]);
});

test("a plugin without its tools only tells the app their names and offers no actions", () => {
  const [entry] = appEntries([plugin('["handler-no-such-tool"]').info]);
  assert.deepEqual(entry!.missing_tools, ["handler-no-such-tool"]);
  assert.deepEqual(entry!.actions, []);
});

test("values that aren't command names are left out with a warning", () => {
  const { info } = plugin('["ok", "../bad", 3]');
  assert.deepEqual(info.requires, ["ok"]);
  assert.equal(info.warnings.length, 2);
});
