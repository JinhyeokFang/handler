import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "handler-attachments-"));
process.env.HANDLER_CONFIG_DIR = dir;
const { sessionDataDir } = await import("@handler/shared");
const { saveInterruption } = await import("./attachments.js");

test("only the owner can read attached pictures and interruption records", async () => {
  const folder = join(sessionDataDir(), "agent-attachments");
  mkdirSync(folder, { recursive: true, mode: 0o755 });
  await saveInterruption("s1", "끊겼습니다", null);
  assert.equal(statSync(folder).mode & 0o777, 0o700);
  assert.equal(statSync(join(folder, "s1.jsonl")).mode & 0o777, 0o600);
});
