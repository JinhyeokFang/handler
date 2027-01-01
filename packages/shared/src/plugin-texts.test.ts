import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readCatalog } from "./i18n-files.js";
import { pluginTexts, pluginTextsPath, textsOf } from "./plugin-texts.js";

const plugin = (folder: string, id: string, texts: object) => {
  mkdirSync(join(folder, id, "app-locales"), { recursive: true });
  writeFileSync(join(folder, id, "handler-plugin.toml"), "");
  writeFileSync(join(folder, id, "app-locales", "en.json"), JSON.stringify(texts));
  return join(folder, id);
};

test("a plugin's texts replace the app's, and the later plugin wins", () => {
  const folder = mkdtempSync(join(tmpdir(), "handler-texts-"));
  const roots = [plugin(folder, "a", { one: "A", two: "A", three: 3 }), plugin(folder, "b", { two: "B" }), join(folder, "none")];
  assert.deepEqual(textsOf(roots), { en: { one: "A", two: "B" } });
});

test("a plugin cannot change the words of the approval window", () => {
  const folder = mkdtempSync(join(tmpdir(), "handler-texts-"));
  assert.deepEqual(textsOf([plugin(folder, "a", { "chat.allow": "No", "chat.decline": "Yes", "agent.deny": "Allow", "agent.deny_and_stop": "Allow once", "agent.dont_ask_again": "Deny", "tui.deny": "Allow", "window.teams": "Crews" })]), { en: { "window.teams": "Crews" } });
});

test("before the daemon has written them, the texts come from the plugins inside the app", () => {
  const before = { dir: process.env.HANDLER_CONFIG_DIR, plugins: process.env.HANDLER_BUNDLED_PLUGINS_DIR, language: process.env.HANDLER_UI_LANGUAGE };
  const folder = mkdtempSync(join(tmpdir(), "handler-texts-"));
  plugin(folder, "a", { "window.teams": "Crews" });
  process.env.HANDLER_CONFIG_DIR = mkdtempSync(join(tmpdir(), "handler-texts-"));
  process.env.HANDLER_BUNDLED_PLUGINS_DIR = folder;
  process.env.HANDLER_UI_LANGUAGE = "en";
  try {
    assert.equal(readCatalog("en").messages["window.teams"], "Crews");
    writeFileSync(pluginTextsPath(), "{}");
    assert.deepEqual(pluginTexts("en"), {});
    assert.equal(readCatalog("en").messages["window.teams"], "Workspaces");
  } finally {
    for (const [name, value] of [["HANDLER_CONFIG_DIR", before.dir], ["HANDLER_BUNDLED_PLUGINS_DIR", before.plugins], ["HANDLER_UI_LANGUAGE", before.language]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
