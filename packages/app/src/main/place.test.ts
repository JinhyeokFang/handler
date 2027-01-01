import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildName, currentOf, pointTo } from "./place.js";

function installed(...names: string[]): { base: string; folders: string[] } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "handler-place-")));
  const folders = names.map((name) => {
    const folder = join(base, "versions", name);
    const [version, build] = name.split("-");
    mkdirSync(join(folder, "resources", "app"), { recursive: true });
    writeFileSync(join(folder, "resources", "app", "build.json"), JSON.stringify({ version, build }));
    return folder;
  });
  return { base, folders };
}

test("the version in use is found from its folder and from the link to it", () => {
  const { base, folders } = installed("0.1.0-aaa", "0.2.0-bbb");
  const current = join(base, "current");
  assert.equal(currentOf(folders[0]!), null);
  pointTo(current, folders[0]!);
  assert.equal(currentOf(folders[0]!), current);
  assert.equal(currentOf(folders[1]!), current);
  assert.equal(currentOf(current), current);
  assert.equal(buildName(current), "0.1.0-aaa");
});

test("pointing to another version replaces the link and keeps both versions", () => {
  const { base, folders } = installed("0.1.0-aaa", "0.2.0-bbb");
  const current = join(base, "current");
  for (const folder of folders) pointTo(current, folder);
  assert.equal(readlinkSync(current), folders[1]);
  assert.deepEqual(folders.map(buildName), ["0.1.0-aaa", "0.2.0-bbb"]);
});

test("an app that wasn't installed in versions has no current link", () => {
  const base = mkdtempSync(join(tmpdir(), "handler-place-"));
  mkdirSync(join(base, "opt", "Handler"), { recursive: true });
  symlinkSync(base, join(base, "current"));
  assert.equal(currentOf(join(base, "opt", "Handler")), null);
});
