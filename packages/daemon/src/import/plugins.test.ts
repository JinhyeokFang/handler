import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addMissing } from "./plugins.js";

test("new folders and files keep their original permissions, and existing folders stay as they are", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "herdr-import-"));
  t.after(() => rmSync(home, { recursive: true }));
  const [from, to] = [join(home, "from"), join(home, "to")];
  mkdirSync(join(from, "keys", "own"), { recursive: true });
  mkdirSync(join(from, "open"));
  writeFileSync(join(from, "keys", "own", "token"), "x", { mode: 0o600 });
  mkdirSync(join(to, "open"), { recursive: true });
  chmodSync(join(from, "keys"), 0o700);
  chmodSync(join(from, "keys", "own"), 0o700);
  chmodSync(join(from, "open"), 0o700);
  chmodSync(join(to, "open"), 0o755);
  await addMissing(from, to, []);
  const mode = (...path: string[]) => statSync(join(to, ...path)).mode & 0o777;
  assert.deepEqual([mode("keys"), mode("keys", "own"), mode("keys", "own", "token"), mode("open")], [0o700, 0o700, 0o600, 0o755]);
});
