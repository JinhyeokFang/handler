import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { defaultConfig } from "@handler/shared";

const NOT_LISTED = new Set(["ui.agent_helpers", "experimental.kitty_graphics", "plugins"]);
const text = readFileSync(new URL("../assets/default-config.toml", import.meta.url), "utf8");

function listed(): Set<string> {
  const names = new Set<string>();
  let section = "";
  for (const line of text.split("\n")) {
    const header = /^(?:# )?\[+([\w.]+)\]+$/.exec(line.trim());
    if (header) {
      section = header[1]!;
      names.add(section);
    }
    const key = /^(?:# )?([a-z_]+) = /.exec(line);
    if (key) names.add(section ? `${section}.${key[1]}` : key[1]!);
  }
  return names;
}

test("the default settings file lists every setting", () => {
  const names = listed();
  const missing: string[] = [];
  const visit = (value: object, path: string) => {
    for (const [key, each] of Object.entries(value)) {
      const name = path ? `${path}.${key}` : key;
      if (NOT_LISTED.has(name) || name.startsWith("ui.sound.agents.")) continue;
      if (each && typeof each === "object" && !Array.isArray(each) && Object.keys(each).length > 0) visit(each, name);
      else if (!names.has(name)) missing.push(name);
    }
  };
  visit(defaultConfig(), "");
  assert.deepEqual(missing, []);
});
