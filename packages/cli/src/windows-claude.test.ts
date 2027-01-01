import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { withoutOwnClaude } from "./windows-claude.js";

test("the claude that Handler puts in front is never found as the real one, wherever its folder is", () => {
  const base = mkdtempSync(join(tmpdir(), "handler-claude-"));
  try {
    const [installed, unpacked, npm, empty] = ["current", "unpacked", "npm", "empty"].map((name) => join(base, name)) as [string, string, string, string];
    for (const dir of [installed, unpacked, npm, empty]) mkdirSync(dir);
    const own = fileURLToPath(new URL("../../daemon/shell/bin/claude.cmd", import.meta.url));
    for (const dir of [installed, unpacked]) cpSync(own, join(dir, "claude.cmd"));
    writeFileSync(join(npm, "claude.cmd"), '@node "%~dp0node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
    assert.equal(withoutOwnClaude([installed, "", empty, npm, unpacked].join(delimiter)), [empty, npm].join(delimiter));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
