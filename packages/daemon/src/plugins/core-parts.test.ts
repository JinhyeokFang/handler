import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveActionId, resolvePluginId } from "./aliases.js";
import { appEntries } from "./app-files.js";
import { forgetBundled, installBundledPlugins } from "./bundled.js";
import { adoptCoreParts, coreParts, withCoreParts } from "./core-parts.js";
import { loadPluginManifest } from "./manifest.js";
import { managedPluginsDir, pluginConfigDir } from "./paths.js";
import { readRegistry } from "./registry.js";

function installOld(ids: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "handler-core-"));
  process.env.HANDLER_CONFIG_DIR = join(root, "config");
  process.env.HANDLER_STATE_DIR = join(root, "state");
  const source = join(root, "bundled");
  mkdirSync(source, { recursive: true });
  for (const id of ids) {
    mkdirSync(join(source, id), { recursive: true });
    writeFileSync(join(source, id, "handler-plugin.toml"), `id = "${id}"\nname = "${id}"\nversion = "0.1.0"\n`);
  }
  installBundledPlugins(source);
  return source;
}

test("three features that were plugins leave the registry, and their old folders point to the app's scripts", () => {
  installOld(["a.one", "handler.side", "handler.search", "handler.clone"]);
  mkdirSync(pluginConfigDir("handler.side"), { recursive: true });
  writeFileSync(join(pluginConfigDir("handler.side"), "kept.txt"), "1");
  assert.deepEqual(adoptCoreParts().sort(), ["handler.clone", "handler.search", "handler.side"]);
  assert.deepEqual(readRegistry().map((plugin) => plugin.plugin_id), ["a.one"]);
  const old = join(managedPluginsDir(), "handler.side");
  assert.ok(lstatSync(old).isSymbolicLink());
  assert.ok(existsSync(join(old, "showside")));
  assert.equal(readFileSync(join(pluginConfigDir("handler.side"), "kept.txt"), "utf8"), "1");
  assert.deepEqual(adoptCoreParts(), []);
});

test("going back to the old version installs the three plugins again", () => {
  const source = installOld(["handler.side", "handler.search", "handler.clone"]);
  forgetBundled(adoptCoreParts());
  assert.deepEqual(installBundledPlugins(source), ["handler.clone", "handler.search", "handler.side"]);
  assert.ok(lstatSync(join(managedPluginsDir(), "handler.side")).isDirectory());
});

test("a first installation doesn't get the old folders", () => {
  installOld([]);
  adoptCoreParts();
  assert.equal(existsSync(join(managedPluginsDir(), "handler.side")), false);
});

test("every script the built-in parts call exists", () => {
  for (const part of coreParts()) {
    for (const command of [...part.actions.map((action) => action.command), ...part.panes.map((pane) => pane.data ?? [])]) {
      const script = command.find((word) => word.endsWith(".py"));
      if (script) assert.ok(existsSync(join(part.plugin_root, script)), `${part.plugin_id} ${script}`);
    }
  }
  const clone = coreParts().find((part) => part.plugin_id === "handler.clone")!;
  assert.ok(existsSync(join(clone.plugin_root, "clone.sh")));
});

test("names of other plugins aren't read as built-in parts, only names a plugin sets", () => {
  const plain = withCoreParts(new Map());
  for (const id of ["herdr-bar", "herdr-file-viewer"]) assert.equal(resolvePluginId(plain, id), id);
  const root = mkdtempSync(join(tmpdir(), "handler-core-"));
  writeFileSync(join(root, "handler-plugin.toml"), 'id = "a.names"\nname = "a"\nversion = "0.1.0"\n[plugin_aliases]\n"old.bar" = "handler.search"\n"old.files" = "handler.side"\n"old.files.open" = "handler.side.toggle-folder"\n');
  const named = withCoreParts(new Map([["a.names", loadPluginManifest(root, true)]]));
  assert.equal(resolvePluginId(named, "old.bar"), "handler.search");
  assert.equal(resolveActionId(named, "old.bar.open"), "handler.search.open");
  assert.equal(resolveActionId(named, "old.files.open"), "handler.side.toggle-folder");
  const side = appEntries([...named.values()]).find((entry) => entry.plugin_id === "handler.side")!;
  assert.deepEqual(side.actions.find((action) => action.id === "toggle-folder")!.aliases, ["old.files.open"]);
});
