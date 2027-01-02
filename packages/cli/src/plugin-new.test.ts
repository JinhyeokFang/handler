import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PLUGIN_KINDS } from "./plugin-kinds.js";
import { checkPlugin, createPlugin, type CheckedPlugin } from "./plugin-new.js";

async function load(folder: string): Promise<CheckedPlugin> {
  const { loadPluginManifest } = (await import("@handler/daemon/plugins/manifest")) as unknown as { loadPluginManifest(path: string, enabled: boolean): CheckedPlugin };
  return loadPluginManifest(folder, true);
}

test("a newly made plugin passes its check", async () => {
  const folder = createPlugin("sample.hello", join(mkdtempSync(join(tmpdir(), "plugin-new-")), "sample.hello"));
  assert.deepEqual(checkPlugin(await load(folder)).problems, []);
  assert.throws(() => createPlugin("sample.hello", folder), /already exists/);
  assert.throws(() => createPlugin("bad/id", `${folder}-2`), /invalid plugin id/);
});

test("every kind makes a plugin without problems", async () => {
  for (const kind of PLUGIN_KINDS) {
    const folder = createPlugin(`sample.${kind}`, join(mkdtempSync(join(tmpdir(), "plugin-kind-")), kind), kind);
    assert.deepEqual(checkPlugin(await load(folder)).problems, [], kind);
  }
});

test("unknown keys, missing commands, and a script without activate are reported", async () => {
  const folder = mkdtempSync(join(tmpdir(), "plugin-check-"));
  writeFileSync(join(folder, "app.js"), "const a = 1;\n");
  writeFileSync(join(folder, "handler-plugin.toml"), `id = "t.x"\nname = "x"\nversion = "1.0.0"\nplatforms = ["macos", "linux"]\ntitel = "z"\n[app]\nscript = "app.js"\n[[methods]]\nid = "m"\ncommand = ["no-such-command-here"]\n`);
  assert.equal(checkPlugin(await load(folder)).problems.length, 3);
});
