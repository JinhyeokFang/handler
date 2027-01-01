import { test } from "node:test";
import assert from "node:assert/strict";
import { setConfigText } from "./config.js";
import { maskJson, maskText, unmaskJson, unmaskText } from "./mask.js";
import { applySettingsOps } from "./settings.js";

test("settings ops keep other keys and drop emptied parents", () => {
  const current = { permissions: { allow: ["Bash(ls)", "Read"] }, model: "opus" };
  assert.deepEqual(applySettingsOps(current, [{ op: "without", path: ["permissions", "allow"], value: "Read" }]), { permissions: { allow: ["Bash(ls)"] }, model: "opus" });
  assert.deepEqual(
    applySettingsOps(current, [
      { op: "without", path: ["permissions", "allow"], value: "Read" },
      { op: "without", path: ["permissions", "allow"], value: "Bash(ls)" },
    ]),
    { model: "opus" },
  );
  assert.deepEqual(current.permissions.allow, ["Bash(ls)", "Read"]);
});

test("settings ops refuse an item that is no longer in the file", () => {
  assert.throws(() => applySettingsOps({ permissions: { deny: ["A"] } }, [{ op: "swap", path: ["permissions", "deny"], from: "B", to: "C" }]), /파일에 없습니다/);
  assert.throws(() => applySettingsOps({ hooks: "x" }, [{ op: "append", path: ["hooks", "Stop"], value: {} }]), /객체가 아닙니다/);
});

test("swap finds the same hook group even when its keys are in another order", () => {
  const group = { matcher: "Bash", hooks: [{ type: "command", command: "a" }] };
  const next = applySettingsOps({ hooks: { PreToolUse: [{ hooks: [{ command: "a", type: "command" }], matcher: "Bash" }] } }, [{ op: "swap", path: ["hooks", "PreToolUse"], from: group, to: { ...group, matcher: "Edit" } }]);
  assert.deepEqual(next, { hooks: { PreToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "a" }] }] } });
});

test("secrets are hidden and come back unchanged", () => {
  const env = { env: { API_TOKEN: "plain-secret-value", PORT: "8080", NAME: "handler" }, mcp: { headers: { "X-Id": "abc-def" }, args: ["--api-key", "zzz-yyy", "--port", "3000"] }, apiKeyHelper: "~/bin/key.sh" };
  const masked = maskJson(env) as typeof env;
  const text = JSON.stringify(masked);
  for (const secret of ["plain-secret-value", "abc-def", "zzz-yyy"]) assert.equal(text.includes(secret), false, secret);
  assert.equal(masked.env.PORT, "8080");
  assert.equal(masked.env.NAME, "handler");
  assert.equal(masked.apiKeyHelper, "~/bin/key.sh");
  assert.deepEqual(unmaskJson(masked), env);
});

test("secret shaped text is hidden inside a document", () => {
  const key = `sk-${"a1".repeat(16)}`;
  const text = `# 메모\nexport KEY=${key}\npostgres://me:hunter22@db/x\n`;
  const masked = maskText(text);
  assert.equal(masked.includes(key), false);
  assert.equal(masked.includes("hunter22"), false);
  assert.equal(unmaskText(masked), text);
  assert.throws(() => unmaskText("‹숨김 000000000000›"), /원래 값을 찾지 못했습니다/);
});

test("config text edits keep comments and other sections", () => {
  const text = '# 내 설정\n[ui]\nfont_size = 14 # 크게\naccent = "blue"\n\n[keys]\nprefix = "ctrl+b"\n';
  assert.equal(setConfigText(text, "ui", "font_size", 16), text.replace("font_size = 14", "font_size = 16"));
  assert.equal(setConfigText(text, "ui", "accent", null), text.replace('accent = "blue"\n', ""));
  assert.equal(setConfigText(text, "ui", "pane_gaps", true), text.replace('accent = "blue"\n', 'accent = "blue"\npane_gaps = true\n'));
  assert.equal(setConfigText(text, "session", "keep_agents_alive", true), `${text}\n[session]\nkeep_agents_alive = true\n`);
  assert.equal(setConfigText(text, "session", "keep_agents_alive", null), text);
});

test("config text edits replace a value written over several lines", () => {
  const text = '[keys]\nnew_tab = [\n  "cmd+t",\n  "prefix+c",\n]\nzoom = "prefix+z"\n';
  assert.equal(setConfigText(text, "keys", "new_tab", "cmd+t"), '[keys]\nnew_tab = "cmd+t"\nzoom = "prefix+z"\n');
});
