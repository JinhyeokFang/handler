import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installBundledPlugins } from "./bundled.js";
import { loadPluginManifest } from "./manifest.js";
import { managedPluginsDir, replacedPluginsDir } from "./paths.js";
import { readRegistry, updateRegistry } from "./registry.js";

function setup(): { source: string; write(id: string, extra?: string, file?: string): void } {
  const root = mkdtempSync(join(tmpdir(), "handler-bundled-"));
  process.env.HANDLER_CONFIG_DIR = join(root, "config");
  process.env.HANDLER_STATE_DIR = join(root, "state");
  const source = join(root, "bundled");
  return {
    source,
    write(id, extra = "", file = "1") {
      mkdirSync(join(source, id), { recursive: true });
      writeFileSync(join(source, id, "handler-plugin.toml"), `id = "${id}"\nname = "${id}"\nversion = "0.1.0"\nplatforms = ["macos", "linux"]\n${extra}`);
      writeFileSync(join(source, id, "file.txt"), file);
    },
  };
}

const states = () => Object.fromEntries(readRegistry().map((plugin) => [plugin.plugin_id, plugin.enabled]));

test("everything is installed at first, and what was turned off stays off after an update", () => {
  const { source, write } = setup();
  write("a.one");
  write("b.two", "enabled_by_default = false\n");
  assert.deepEqual(installBundledPlugins(source), ["a.one", "b.two"]);
  assert.deepEqual(states(), { "a.one": true, "b.two": false });
  assert.deepEqual(installBundledPlugins(source), []);
  updateRegistry((plugins) => void (plugins.get("a.one")!.enabled = false));
  write("a.one", "", "2");
  assert.deepEqual(installBundledPlugins(source), ["a.one"]);
  assert.equal(states()["a.one"], false);
  assert.equal(readFileSync(join(managedPluginsDir(), "a.one", "file.txt"), "utf8"), "2");
});

test("a bundled plugin the user deleted isn't installed again", () => {
  const { source, write } = setup();
  write("a.one");
  installBundledPlugins(source);
  updateRegistry((plugins) => plugins.delete("a.one"));
  assert.deepEqual(installBundledPlugins(source), []);
  assert.deepEqual(states(), {});
});

test("a renamed plugin keeps whether it was on and its old path", () => {
  const { source, write } = setup();
  write("old.side");
  installBundledPlugins(source);
  updateRegistry((plugins) => void (plugins.get("old.side")!.enabled = false));
  const renamed = setupRenamed(source);
  assert.deepEqual(installBundledPlugins(renamed), ["new.side"]);
  assert.deepEqual(states(), { "new.side": false });
  assert.ok(lstatSync(join(managedPluginsDir(), "old.side")).isSymbolicLink());
  assert.ok(existsSync(join(managedPluginsDir(), "old.side", "file.txt")));
  assert.ok(existsSync(replacedPluginsDir()));
  assert.equal(loadPluginManifest(join(managedPluginsDir(), "old.side"), true).plugin_id, "new.side");
});

function setupRenamed(source: string): string {
  const next = `${source}-next`;
  mkdirSync(join(next, "new.side"), { recursive: true });
  writeFileSync(join(next, "new.side", "handler-plugin.toml"), `id = "new.side"\nname = "new"\nversion = "0.2.0"\nplatforms = ["macos", "linux"]\naliases = ["old.side"]\n`);
  writeFileSync(join(next, "new.side", "file.txt"), "1");
  return next;
}

test("when plugins are merged, the first alias decides whether it is on, and every old path leads to the new folder", () => {
  const { source, write } = setup();
  write("old.side");
  write("old.files");
  installBundledPlugins(source);
  updateRegistry((plugins) => void (plugins.get("old.files")!.enabled = false));
  const next = `${source}-merged`;
  mkdirSync(join(next, "new.side"), { recursive: true });
  writeFileSync(join(next, "new.side", "handler-plugin.toml"), `id = "new.side"\nname = "new"\nversion = "0.2.0"\nplatforms = ["macos", "linux"]\naliases = ["old.side", "old.files"]\n`);
  assert.deepEqual(installBundledPlugins(next), ["new.side"]);
  assert.deepEqual(states(), { "new.side": true });
  for (const id of ["old.side", "old.files"]) assert.equal(loadPluginManifest(join(managedPluginsDir(), id), true).plugin_id, "new.side");
});
