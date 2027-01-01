import { test } from "node:test";
import assert from "node:assert/strict";
import { expandEqualsArgs, parseU64Flag, rustDebugString, toJsonLine } from "./common.js";
import { removeKeybindingSections, upsertSectionValue } from "./config.js";
import { parseMachinePrefix, validateMachineCommand } from "./machine.js";
import { expandDeclaredOptions } from "./help.js";

test("json lines sort keys like serde_json::Value", () => {
  assert.equal(toJsonLine({ result: { type: "tab_info", tab: { label: "1", agent_status: "idle" } }, id: "cli:tab:get" }), '{"id":"cli:tab:get","result":{"tab":{"agent_status":"idle","label":"1"},"type":"tab_info"}}');
});

test("io errors print as rust debug strings", () => {
  assert.equal(rustDebugString('a "b"\n'), '"a \\"b\\"\\n"');
  assert.throws(() => parseU64Flag("--seq", "abc"), /invalid value for --seq: abc/);
  assert.equal(parseU64Flag("--seq", "+5"), 5);
});

test("only value options split on equals", () => {
  assert.deepEqual(expandEqualsArgs(["--match=a=b", "--raw=value", "--timeout=5000"], ["--match", "--timeout"]), ["--match", "a=b", "--raw=value", "--timeout", "5000"]);
});

test("declared value options split on equals in every command", () => {
  assert.deepEqual(expandDeclaredOptions(["workspace", "create", "--label=a=b", "--cwd=/tmp", "--focus"]), ["workspace", "create", "--label", "a=b", "--cwd", "/tmp", "--focus"]);
  assert.deepEqual(expandDeclaredOptions(["tab", "create", "--workspace=w1", "--label=x"]), ["tab", "create", "--workspace", "w1", "--label", "x"]);
  assert.deepEqual(expandDeclaredOptions(["notification", "show", "t", "--body=hi", "--", "--body=raw"]), ["notification", "show", "t", "--body", "hi", "--", "--body=raw"]);
  assert.deepEqual(expandDeclaredOptions(["pane", "read", "p1", "--ansi=1"]), ["pane", "read", "p1", "--ansi=1"]);
  assert.deepEqual(expandDeclaredOptions(["nope", "--label=x"]), ["nope", "--label=x"]);
});

test("config edits keep comments and drop only key tables", () => {
  const [updated, removed] = removeKeybindingSections('onboarding = false\n\n[theme]\nname = "x"\n\n[keys]\nprefix = "ctrl+a"\n\n[[keys.command]]\nkey = "a"\n\n[ui]\nsidebar = true\n');
  assert.equal(removed, true);
  assert.equal(updated, 'onboarding = false\n\n[theme]\nname = "x"\n\n[ui]\nsidebar = true\n');
  assert.equal(upsertSectionValue("[update]\nchannel = \"stable\"\n", "update", "channel", '"preview"'), '[update]\nchannel = "preview"\n');
  assert.equal(upsertSectionValue("a = 1\n", "update", "channel", '"preview"'), 'a = 1\n\n[update]\nchannel = "preview"\n');
});

test("machine prefix rules match herdr", () => {
  assert.deepEqual(parseMachinePrefix(["--machine", "box", "pane", "list"]), { selector: "box", args: ["pane", "list"] });
  assert.equal(parseMachinePrefix(["pane", "list"]), null);
  assert.equal(parseMachinePrefix(["--session", "x", "--machine", "box", "pane"]), "--machine cannot be combined with other launch options; it uses the saved machine's session");
  assert.equal(parseMachinePrefix(["--machine", "box"]), "usage: handler --machine <label-or-id> <command>");
  assert.equal(validateMachineCommand(["api", "snapshot"]), null);
  assert.match(validateMachineCommand(["session", "list"]) ?? "", /not an API-backed machine command/);
});
