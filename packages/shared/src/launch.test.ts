import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { throughCurrent } from "./launch.js";

test("a command in one version is reached through the version in use", () => {
  const base = mkdtempSync(join(tmpdir(), "handler-launch-"));
  const folder = join(base, "versions", "0.1.0-abc");
  const command = join(folder, "resources", "bin", "handler");
  mkdirSync(join(folder, "resources", "bin"), { recursive: true });
  writeFileSync(command, "");
  assert.equal(throughCurrent(command), command);
  symlinkSync(folder, join(base, "current"));
  assert.equal(throughCurrent(command), join(base, "current", "resources", "bin", "handler"));
  assert.equal(throughCurrent("/opt/Handler/resources/bin/handler"), "/opt/Handler/resources/bin/handler");
});
