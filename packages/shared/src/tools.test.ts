import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hasTool, missingTool } from "./tools.js";

function folderWith(...names: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "handler 도구-"));
  for (const name of names) {
    writeFileSync(join(dir, name), "#!/bin/sh\n");
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}

test("only executable files on PATH count as present", () => {
  const dir = folderWith("mine");
  writeFileSync(join(dir, "note"), "글");
  assert.equal(hasTool("mine", { PATH: dir }), true);
  assert.equal(hasTool("note", { PATH: dir }), false);
  assert.equal(hasTool("other", { PATH: dir }), false);
  assert.equal(hasTool("./run.sh", { PATH: dir }), true);
});

test("without the developer tools, git and python3 in /usr/bin count as missing", () => {
  const empty = folderWith();
  const tools = folderWith();
  mkdirSync(join(tools, "usr", "bin"), { recursive: true });
  writeFileSync(join(tools, "usr", "bin", "git"), "");
  assert.equal(hasTool("git", { PATH: "/usr/bin:/bin", DEVELOPER_DIR: empty }, "darwin"), false);
  assert.equal(hasTool("git", { PATH: "/usr/bin:/bin", DEVELOPER_DIR: tools }, "darwin"), true);
  assert.equal(hasTool("python3", { PATH: "/usr/bin:/bin", DEVELOPER_DIR: tools }, "darwin"), false);
  assert.equal(hasTool("sh", { PATH: "/usr/bin:/bin", DEVELOPER_DIR: empty }, "darwin"), true);
  assert.equal(hasTool("git", { PATH: `${folderWith("git")}:/usr/bin`, DEVELOPER_DIR: empty }, "darwin"), true);
});

test("the message about a missing command says how to install it", () => {
  assert.match(missingTool("git", "darwin"), /xcode-select --install/);
  assert.equal(missingTool("git", "linux"), "git 명령이 없습니다.");
  assert.equal(missingTool("ripgrep"), "ripgrep 명령이 없습니다.");
});

test("on Linux, git and python3 in /usr/bin are used as they are", () => {
  for (const name of ["git", "python3"]) assert.equal(hasTool(name, { PATH: "/usr/bin:/bin", DEVELOPER_DIR: folderWith() }, "linux"), true);
  assert.equal(hasTool("git", { PATH: folderWith() }, "linux"), false);
});
