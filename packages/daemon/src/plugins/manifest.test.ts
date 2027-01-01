import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiFailure } from "../state.js";
import { contextForEvent } from "./context.js";
import { urlRangeAt } from "./links.js";
import { loadPluginManifest } from "./manifest.js";
import { managedPathComponent, pluginPathComponent } from "./paths.js";
import { popupTerminalSize } from "./popup.js";
import { rustRegex } from "./rust-regex.js";
import { dotName, PLUGIN_HOOK_EVENT_NAMES } from "./types.js";

const BASE = `id = "t.plugin"
name = "T"
version = "0.1.0"
min_herdr_version = "0.9.0"
platforms = ["macos", "linux"]
`;

function dir(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "handler-plugin-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  return root;
}

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return err instanceof ApiFailure ? err.code : String(err);
  }
  return "ok";
}

test("handler-plugin.toml wins over herdr-plugin.toml in the same folder", () => {
  const root = dir({ "herdr-plugin.toml": BASE, "handler-plugin.toml": BASE.replace('name = "T"', 'name = "H"') });
  const plugin = loadPluginManifest(root, true);
  assert.equal(plugin.name, "H");
  assert.ok(plugin.manifest_path.endsWith("handler-plugin.toml"));
});

test("unknown hook events load with a warning like herdr", () => {
  const root = dir({ "herdr-plugin.toml": `${BASE}\n[[events]]\non = "pane.updated"\ncommand = ["true"]\n` });
  assert.deepEqual(loadPluginManifest(root, true).warnings, ["unknown event 'pane.updated'"]);
});

test("herdr manifests need a command on panes, handler manifests may omit it", () => {
  const pane = `\n[[panes]]\nid = "v"\ntitle = "V"\nplacement = "split"\n`;
  assert.equal(code(() => loadPluginManifest(dir({ "herdr-plugin.toml": BASE + pane }), true)), "plugin_manifest_parse_failed");
  assert.equal(code(() => loadPluginManifest(dir({ "herdr-plugin.toml": `${BASE}${pane}command = []\n` }), true)), "invalid_plugin_command");
  const plugin = loadPluginManifest(dir({ "handler-plugin.toml": `${BASE}${pane}data = ["python3", "x.py"]\n` }), true);
  assert.deepEqual(plugin.panes[0]!.data, ["python3", "x.py"]);
});

test("manifest validation codes follow herdr", () => {
  assert.equal(code(() => loadPluginManifest(dir({ "herdr-plugin.toml": BASE.replace("0.9.0", "9.0.0") }), true)), "plugin_requires_newer_herdr");
  assert.equal(code(() => loadPluginManifest(dir({ "herdr-plugin.toml": BASE.replace('id = "t.plugin"', 'id = "bad id"') }), true)), "invalid_plugin_id");
  const dotted = `${BASE}\n[[actions]]\nid = "a.b"\ntitle = "A"\ncommand = ["true"]\n`;
  assert.equal(code(() => loadPluginManifest(dir({ "herdr-plugin.toml": dotted }), true)), "invalid_plugin_action_id");
  const dup = `${BASE}\n[[actions]]\nid = "a"\ntitle = "A"\ncommand = ["true"]\n\n[[actions]]\nid = "a"\ntitle = "B"\ncommand = ["true"]\n`;
  assert.equal(code(() => loadPluginManifest(dir({ "herdr-plugin.toml": dup }), true)), "duplicate_plugin_action_id");
  const link = `${BASE}\n[[link_handlers]]\nid = "l"\ntitle = "L"\npattern = "^x"\naction = "missing"\n`;
  assert.equal(code(() => loadPluginManifest(dir({ "herdr-plugin.toml": link }), true)), "invalid_plugin_link_handler_action");
  const size = `${BASE}\n[[panes]]\nid = "v"\ntitle = "V"\nplacement = "split"\nwidth = 10\ncommand = ["true"]\n`;
  assert.equal(code(() => loadPluginManifest(dir({ "herdr-plugin.toml": size }), true)), "invalid_plugin_pane_size");
});

test("manifest values that herdr refuses are refused with the same code", () => {
  const herdr = (text: string) => code(() => loadPluginManifest(dir({ "herdr-plugin.toml": text }), true));
  assert.equal(herdr(BASE.replace('id = "t.plugin"\n', "")), "plugin_manifest_parse_failed");
  assert.equal(herdr(BASE.replace('name = "T"', 'name = " "')), "invalid_plugin_name");
  assert.equal(herdr(BASE.replace(/platforms = .*/, "platforms = []")), "invalid_plugin_platform");
  assert.equal(herdr(BASE.replace(/platforms = .*/, 'platforms = ["beos"]')), "plugin_manifest_parse_failed");
  assert.equal(herdr(BASE.replace("0.9.0", "0.9")), "invalid_plugin_min_herdr_version");
  assert.equal(herdr(BASE.replace("0.9.0", "v0.9.0")), "ok");
  assert.equal(herdr(`${BASE}\n[[events]]\non = ""\ncommand = ["true"]\n`), "invalid_plugin_event");
});

test("link patterns are read as Rust regular expressions", () => {
  assert.ok(rustRegex("(?i)^HTTPS://github\\.com/[^/]+/(?P<repo>[[:alnum:]-]+)$").test("https://GitHub.com/a/b-1"));
  assert.ok(rustRegex("\\Ahttps?://[\\w.\\-]+/(issues|pull)/\\d+\\z").test("https://github.com/issues/12"));
  assert.ok(!rustRegex("\\Ahttps://a\\z").test("https://a\n"));
  assert.ok(rustRegex("a(?i)b|c").test("C"));
  assert.ok(!rustRegex("a(?i)b|c").test("Ab"));
  assert.ok(rustRegex("(?x) ^obsidian : // # note").test("obsidian://open"));
  assert.ok(rustRegex("^\\x{68}ttp[s]{0,1}:\\/\\/\\p{Greek}+").test("http://αβ"));
  assert.throws(() => rustRegex("("));
  for (const pattern of ["(?=a)a", "(?<!a)b", "[[a-c]x]", "[a-z&&[^b]]", "(?#note)a"]) assert.throws(() => rustRegex(pattern), pattern);
});

test("plain web links are cut where herdr cuts them", () => {
  const at = (text: string, part: string) => {
    const range = urlRangeAt(text, text.indexOf(part));
    return range && text.slice(...range);
  };
  assert.equal(at("see https://example.com/a(b)c.", "example"), "https://example.com/a(b)c");
  assert.equal(at("[docs](https://example.com/docs),", "example"), "https://example.com/docs");
  assert.equal(at("[docs](https://example.com/docs)", "docs"), null);
  assert.equal(at("open file:///tmp/report", "file"), null);
});

test("popup sizes follow herdr's popup geometry", () => {
  const area = { width: 200, height: 50 };
  assert.deepEqual(popupTerminalSize(null, null, area), { cols: 97, rows: 23 });
  assert.deepEqual(popupTerminalSize("80%", 20, area), { cols: 157, rows: 18 });
  assert.deepEqual(popupTerminalSize(1, 1, area), { cols: 4, rows: 2 });
  assert.equal(popupTerminalSize(null, null, { width: 5, height: 3 }), null);
});

test("a removed worktree gives its last known workspace as context", () => {
  const snapshot = { version: "", handler_version: "", protocol: 22, focused_workspace_id: null, focused_tab_id: null, focused_pane_id: null, workspaces: [], tabs: [], panes: [], layouts: [], agents: [] };
  const worktree = { checkout_path: "/w/fix" };
  const context = contextForEvent(snapshot, { event: "worktree_removed", data: { workspace_id: "w2", workspace: { workspace_id: "w2", label: "fix", active_tab_id: "w2:t1", worktree } } }, "worktree.removed");
  assert.equal(context.workspace_label, "fix");
  assert.equal(context.workspace_cwd, "/w/fix");
  assert.equal(context.tab_id, "w2:t1");
  assert.deepEqual(context.worktree, worktree);
});

test("plugin path components match herdr plugin_paths.rs", () => {
  assert.equal(pluginPathComponent("examples.agent-telegram-notify"), "examples.agent-telegram-notify");
  assert.equal(pluginPathComponent("example:a"), "example%3Aa");
  assert.equal(pluginPathComponent("Example"), "%45xample");
  assert.equal(pluginPathComponent("con"), "%con");
  assert.equal(pluginPathComponent("example."), "example%2E");
  assert.ok(pluginPathComponent("A".repeat(120)).length <= 120);
  assert.equal(managedPathComponent("sample"), "sample-af2bdbe1aa9b");
  assert.ok(managedPathComponent("con.example").startsWith("con-example-"));
});

test("hook event names are the 22 herdr names", () => {
  assert.equal(PLUGIN_HOOK_EVENT_NAMES.length, 22);
  assert.equal(dotName("pane_agent_status_changed"), "pane.agent_status_changed");
  assert.ok(PLUGIN_HOOK_EVENT_NAMES.includes("worktree.created"));
});

test("closed events carry only the closed ids in their context", () => {
  const snapshot = { version: "", handler_version: "", protocol: 22, focused_workspace_id: null, focused_tab_id: null, focused_pane_id: null, workspaces: [], tabs: [], panes: [], layouts: [], agents: [] };
  const context = contextForEvent(snapshot, { event: "pane_closed", data: { pane_id: "w1:p2", workspace_id: "w1" } }, "pane.closed");
  assert.equal(context.focused_pane_id, "w1:p2");
  assert.equal(context.workspace_id, "w1");
  assert.equal(context.tab_id, null);
});

test("plugin commands never inherit the caller's Claude session markers", async () => {
  const { baseEnvironment } = await import("./runtime.js");
  const saved = { ...process.env };
  process.env.CLAUDE_CODE_SESSION_ID = "should-not-leak";
  process.env.CLAUDECODE = "1";
  process.env.CLAUDE_CODE_ENTRYPOINT = "cli";
  process.env.HERDR_PANE_ID = "w1:p1";
  process.env.HANDLER_PANE_ID = "w9:p9";
  try {
    const env = baseEnvironment();
    assert.equal(env.CLAUDE_CODE_SESSION_ID, undefined);
    assert.equal(env.CLAUDECODE, undefined);
    assert.equal(env.CLAUDE_CODE_ENTRYPOINT, undefined);
    assert.equal(env.HERDR_PANE_ID, undefined);
    assert.equal(env.HANDLER_PANE_ID, undefined);
  } finally {
    process.env = saved;
  }
});
