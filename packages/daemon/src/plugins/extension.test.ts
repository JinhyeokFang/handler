import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveActionId, resolvePluginId } from "./aliases.js";
import { appEntries } from "./app-files.js";
import { options, setOptions } from "../options.js";
import { pluginDefaults, unclaimedConfig } from "./config-layer.js";
import { loadPluginManifest } from "./manifest.js";
import type { InstalledPluginInfo } from "./types.js";

const base = (id: string) => `id = "${id}"\nname = "T"\nversion = "0.1.0"\nplatforms = ["macos", "linux"]\n`;

function plugin(manifest: string, files: Record<string, string> = {}, id = "t.plugin"): InstalledPluginInfo {
  const root = join(mkdtempSync(join(tmpdir(), "handler-extension-")), "plugin");
  mkdirSync(root);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  writeFileSync(join(root, "handler-plugin.toml"), base(id) + manifest);
  return loadPluginManifest(root, true);
}

const byId = (...plugins: InstalledPluginInfo[]) => new Map(plugins.map((item) => [item.plugin_id, item]));

test("a wrong row becomes a warning and the rest is read", () => {
  const read = plugin(
    `[app]\nscript = "app.js"\n[[methods]]\nid = "ok"\ncommand = ["true"]\n[[methods]]\nid = "bad id"\ncommand = ["true"]\n[[settings]]\nkey = "count"\ntype = "number"\ndefault = 3\n[[settings]]\nkey = "mode"\ntype = "select"\n`,
    { "app.js": "" },
  );
  assert.deepEqual(read.app, { script: "app.js", style: null });
  assert.deepEqual(read.methods, [{ id: "ok", command: ["true"], timeout_ms: 15_000 }]);
  assert.deepEqual(read.settings.map(({ key, default: value }) => [key, value]), [["count", 3]]);
  assert.equal(read.warnings.length, 2);
});

test("an app file outside the folder isn't used", () => {
  const outside = join(mkdtempSync(join(tmpdir(), "handler-outside-")), "app.js");
  writeFileSync(outside, "");
  const root = mkdtempSync(join(tmpdir(), "handler-extension-"));
  symlinkSync(outside, join(root, "app.js"));
  writeFileSync(join(root, "handler-plugin.toml"), `${base("t.plugin")}[app]\nscript = "app.js"\n`);
  const read = loadPluginManifest(root, true);
  assert.equal(read.app, null);
  assert.equal(read.warnings.length, 1);
});

test("[config] leaves out values that would run commands and sections that aren't allowed", () => {
  const read = plugin(`[config.ui]\nstatus_indicators = "symbols"\n[[config.ui.tab_bar_right]]\ntype = "command"\ncommand = "date"\n[config.ui.sound]\npath = "/tmp/a.mp3"\n[config.keys]\nprefix = "ctrl+a"\n`);
  assert.deepEqual(read.config, { ui: { status_indicators: "symbols" } });
  assert.equal(read.warnings.length, 3);
});

test("only the [config] of enabled plugins is merged, in order of ID", () => {
  const first = plugin(`[config.ui]\nstatus_indicators = "symbols"\n`, {}, "a.one");
  const second = plugin(`[config.ui]\nstatus_indicators = "dots"\n`, {}, "b.two");
  assert.deepEqual(pluginDefaults([second, first]), { ui: { status_indicators: "dots" } });
  assert.deepEqual(pluginDefaults([{ ...second, enabled: false }, first]), { ui: { status_indicators: "symbols" } });
});

test("old plugin IDs and old action names lead to the new names", () => {
  const renamed = plugin(`aliases = ["old.side"]\n[[actions]]\nid = "toggle"\ntitle = "T"\n[[actions]]\nid = "files"\ntitle = "F"\naliases = ["old.files.open"]\n`, {}, "new.side");
  const plugins = byId(renamed);
  assert.equal(resolvePluginId(plugins, "old.side"), "new.side");
  assert.equal(resolveActionId(plugins, "old.side.toggle"), "new.side.toggle");
  assert.equal(resolveActionId(plugins, "old.files.open"), "new.side.files");
  assert.equal(resolveActionId(plugins, "other.toggle"), "other.toggle");
  const old = plugin(`[[actions]]\nid = "open"\ntitle = "O"\n`, {}, "old.files");
  assert.equal(resolveActionId(byId(renamed, old), "old.files.open"), "old.files.open");
});

test("[plugin_aliases] of an enabled plugin resolves old IDs of other plugins", () => {
  const side = plugin(`[[actions]]\nid = "toggle"\ntitle = "T"\n`, {}, "new.side");
  const defaults = plugin(`[plugin_aliases]\n"old.side" = "new.side"\n"gone.one" = "missing.one"\n`, {}, "my.defaults");
  assert.equal(resolvePluginId(byId(side, defaults), "old.side"), "new.side");
  assert.equal(resolveActionId(byId(side, defaults), "old.side.toggle"), "new.side.toggle");
  assert.equal(resolvePluginId(byId(side, defaults), "gone.one"), "gone.one");
  assert.deepEqual(appEntries([side, defaults]).find((entry) => entry.plugin_id === "new.side")!.aliases, ["old.side"]);
  assert.equal(resolvePluginId(byId(side, { ...defaults, enabled: false }), "old.side"), "old.side");
  assert.equal(resolvePluginId(byId(side, defaults, plugin("", {}, "old.side")), "old.side"), "old.side");
});

test("the revision changes when an app file changes", () => {
  const read = plugin(`[app]\nscript = "app.js"\n`, { "app.js": "1" });
  const before = appEntries([read])[0]!.revision;
  assert.equal(appEntries([read])[0]!.revision, before);
  writeFileSync(join(read.plugin_root, "app.js"), "12");
  assert.notEqual(appEntries([read])[0]!.revision, before);
});

test("[config.session] only sets the permission mode of new Claude panes", () => {
  const read = plugin(`[config.session]\nnew_agent_permission_mode = "auto"\nremote_control = true\n`);
  assert.deepEqual(read.config, { session: { new_agent_permission_mode: "auto" } });
  assert.equal(read.warnings.length, 1);
  assert.deepEqual(unclaimedConfig(read, []), []);
  assert.deepEqual(plugin(`[config.session]\nnew_agent_permission_mode = "anything"\n`).config, {});
});

test("a plugin can't choose permission modes that run or refuse without asking", () => {
  for (const mode of ["bypassPermissions", "dontAsk"]) {
    const read = plugin(`[config.session]\nnew_agent_permission_mode = "${mode}"\n`);
    assert.deepEqual(read.config, {});
    assert.deepEqual(read.warnings, [`[config] session.new_agent_permission_mode: ${mode} cannot be set by a plugin`]);
  }
});

test("an action's shortcut is read under its old name too, and the new name wins", () => {
  const read = plugin(`[[actions]]\nid = "open"\ntitle = "O"\nkey = "prefix+e"\nconfig_key = "notes"\nold_config_keys = ["memo"]\n`);
  assert.deepEqual(read.config_keys.map(({ section, key }) => `${section}.${key}`), ["keys.notes", "keys.memo"]);
  const before = options();
  const keyWith = (keys: Record<string, unknown>) => {
    setOptions({ ...before, plugins: { keys } } as never);
    return appEntries([read])[0]!.actions[0]!.key;
  };
  try {
    assert.equal(keyWith({}), "prefix+e");
    assert.equal(keyWith({ memo: "prefix+u" }), "prefix+u");
    assert.equal(keyWith({ memo: "prefix+u", notes: "prefix+p" }), "prefix+p");
  } finally {
    setOptions(before);
  }
});
