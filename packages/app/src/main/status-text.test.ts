import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { os } from "@handler/shared";
import { lastLine, runClaudeCommand } from "./host.js";

test("a long path a status command prints is not cut", () => {
  const path = `/${"folder/".repeat(40)}handler-abcdefgh/statusline.txt`;
  assert.equal(lastLine(`Welcome\n${path}\n`), path);
});

test("a shell script from Claude's settings runs on Windows with its input and folder", { skip: os.name === "windows" ? false : "runs Git Bash on Windows" }, async () => {
  const home = mkdtempSync(join(tmpdir(), "handler-line-"));
  const cwd = join(home, "한글 폴더");
  mkdirSync(join(home, ".claude"));
  mkdirSync(cwd);
  writeFileSync(join(home, ".claude", "statusline.sh"), '#!/bin/bash\nprintf "%s\\n" "$(cat)"\nprintf "%s\\n" "${PWD##*/}"\n');
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  const active = { workspace_id: null, tab_id: null, pane_id: "w1:p1", pane_cwd: cwd };
  assert.equal(await runClaudeCommand("~/.claude/statusline.sh | cat", 20, active, '{"model":"한글모델"}'), '{"model":"한글모델"}\n한글 폴더\n');
  rmSync(home, { recursive: true, force: true });
});
