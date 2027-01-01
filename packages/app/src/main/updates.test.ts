import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { followVersions, lookForVersion, type Updates } from "./updates.js";

const DAYS = ["01", "02", "03", "04", "05"];
const later = sleep;

test("the app that started puts away old versions a minute later, and keeps the last three", { skip: process.platform !== "darwin" }, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "handler-old-"));
  const bundle = join(folder, "Handler.app");
  const old = DAYS.map((day) => `Handler.app.prev-202701${day}-000000`);
  for (const name of ["Handler.app", "Handler.app.prev-mine", ...old]) mkdirSync(join(folder, name));
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const updates = { packaged: true, bundle, config: () => ({ version_check: false }), tell: () => undefined, share: () => undefined, hand: async () => undefined } as unknown as Updates;
  try {
    followVersions({ ...updates, packaged: false });
    t.mock.timers.tick(60_000);
    followVersions(updates);
    t.mock.timers.tick(59_000);
    assert.equal(readdirSync(folder).length, 7);
    t.mock.timers.tick(1_000);
    t.mock.timers.reset();
    for (let turn = 0; turn < 50 && readdirSync(folder).length > 5; turn += 1) await later(100);
    assert.deepEqual(readdirSync(folder).sort(), ["Handler.app", ...old.slice(2), "Handler.app.prev-mine"].sort());
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("an address that is missing or leads nowhere is not told as having the latest version", async (t) => {
  const told: string[] = [];
  const updates = (releases: string) => ({ packaged: true, bundle: null, config: () => ({ releases, channel: "stable", version_check: true }), tell: ({ version }: { version: string }) => void told.push(version), share: () => undefined, hand: async () => undefined }) as unknown as Updates;
  let answer = new Response("{}", { status: 404 });
  t.mock.method(globalThis, "fetch", async () => answer);
  assert.equal(await lookForVersion(updates(""), true), "nowhere");
  assert.equal(await lookForVersion(updates("https://example.com/releases"), true), "nowhere");
  answer = Response.json([]);
  assert.equal(await lookForVersion(updates("https://example.com/releases"), true), "latest");
  answer = Response.json([{ tag_name: "v999.0.0", draft: false, prerelease: false, body: "", html_url: "https://example.com", assets: [] }]);
  assert.equal(await lookForVersion(updates("https://example.com/releases"), true), "newer");
  assert.deepEqual(told, ["999.0.0"]);
});
