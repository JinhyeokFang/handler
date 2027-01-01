import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addProvider, listProviders, providerOf } from "../agent/providers/catalog.js";
import { folderStamp } from "./app-files.js";
import { pathToFileURL } from "node:url";
import { placeIn } from "./place.js";
import { nextAt, schedule } from "./schedule.js";
import { syntaxPlace } from "./syntax.js";
import { storageIn } from "./storage.js";

const folder = () => mkdtempSync(join(tmpdir(), "plugin-open-"));

test("stored values come back after the plugin starts again", () => {
  const place = folder();
  const first = storageIn(place);
  first.set("world", { blocks: [1, 2] });
  first.set("gone", 1);
  first.delete("gone");
  const again = storageIn(place);
  assert.deepEqual(again.get("world"), { blocks: [1, 2] });
  assert.equal(again.get("gone"), null);
  assert.deepEqual(again.keys(), ["world"]);
  assert.throws(() => again.set("bad", undefined), /JSON/);
});

test("a schedule runs every so often or at a time of day", () => {
  const noon = new Date(2027, 0, 1, 12, 0).getTime();
  assert.equal(nextAt({ every: 5_000 }, noon), noon + 5_000);
  assert.equal(nextAt({ at: "12:30" }, noon), noon + 30 * 60_000);
  assert.equal(new Date(nextAt({ at: "9:00" }, noon)).getDate(), 2);
  assert.throws(() => nextAt({ every: 10 }, noon), /at least/);
  assert.throws(() => nextAt({ at: "25:00" }, noon), /look like/);
});

test("a schedule stopped from inside its own run does not run again", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let runs = 0;
  const stop = schedule({ every: 1_000 }, () => {
    runs += 1;
    if (runs === 2) stop();
  });
  for (let second = 0; second < 6; second += 1) context.mock.timers.tick(1_000);
  assert.equal(runs, 2);
});

test("an agent from a plugin is listed while the plugin is on", () => {
  const off = addProvider({ agent: "sample-agent", name: "Sample", link: "acp", command: process.execPath, args: [], login: null, install: "" });
  assert.equal(providerOf("sample-agent")?.name, "Sample");
  assert.equal(listProviders(() => "x").at(-1)?.agent, "sample-agent");
  assert.throws(() => addProvider({ agent: "claude", name: "x", link: "acp", command: "x", args: [], login: null, install: "" }), /already known/);
  off();
  assert.equal(providerOf("sample-agent"), null);
});

test("any file the app can load changes the stamp, and other files and node_modules do not", () => {
  const root = folder();
  mkdirSync(join(root, "lib"));
  mkdirSync(join(root, "node_modules"));
  writeFileSync(join(root, "app.js"), "1");
  const before = folderStamp(root);
  writeFileSync(join(root, "lib", "state.db"), "{}");
  writeFileSync(join(root, "node_modules", "x.js"), "1");
  assert.equal(folderStamp(root), before);
  writeFileSync(join(root, "lib", "view.js"), "1");
  assert.notEqual(folderStamp(root), before);
  for (const name of ["map.json", "words.txt", "song.m4a", "intro.mp4", "loop.webm", "shape.glb", "sky.glsl"]) {
    const old = folderStamp(root);
    writeFileSync(join(root, "lib", name), "1");
    assert.notEqual(folderStamp(root), old, name);
  }
});

test("an error in daemon code is told with its file and line", async () => {
  const root = folder();
  mkdirSync(join(root, "lib"));
  writeFileSync(join(root, "daemon.mjs"), 'import "./lib/bad.mjs";\nexport function activate() {\n  null.boom();\n}\n');
  writeFileSync(join(root, "lib", "bad.mjs"), "export const a = 1;\nexport const = 2;\n");
  const url = `${pathToFileURL(root).href}/`;
  const error = Object.assign(new Error("x"), { stack: `Error: x\n    at activate (${url}daemon.mjs?v=1-2:3:8)` });
  assert.match(placeIn(url, error) ?? "", /daemon\.mjs.*3/);
  assert.equal(placeIn(url, new Error("elsewhere")), null);
  assert.match((await syntaxPlace(root, [join(root, "daemon.mjs"), join(root, "lib", "bad.mjs")])) ?? "", /lib\/bad\.mjs.*2/);
});

test("pictures and sounds beside the script change its stamp", () => {
  const root = folder();
  writeFileSync(join(root, "app.js"), "1");
  const before = folderStamp(root);
  writeFileSync(join(root, "stone.png"), "1");
  assert.notEqual(folderStamp(root), before);
});
