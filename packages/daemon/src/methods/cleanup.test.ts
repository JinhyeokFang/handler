import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupWorktree, closeBlocker } from "./cleanup.js";

test("the plan counts changed files and commits no remote has", async (t) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "handler-cleanup-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = join(root, "main");
  const checkout = join(root, "feature");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" });
  execFileSync("git", ["init", "-q", "--bare", join(root, "remote.git")]);
  execFileSync("git", ["init", "-q", main]);
  git(main, "commit", "-q", "--allow-empty", "-m", "first");
  git(main, "remote", "add", "origin", join(root, "remote.git"));
  git(main, "push", "-q", "origin", "HEAD:refs/heads/main");
  git(main, "worktree", "add", "-q", "-b", "feature", checkout);
  assert.equal(await cleanupWorktree(main), null);
  assert.equal(await cleanupWorktree(root), null);
  const clean = await cleanupWorktree(checkout);
  assert.deepEqual([clean!.path, clean!.branch, clean!.dirty, clean!.unpushed], [checkout, "feature", 0, 0]);
  git(checkout, "commit", "-q", "--allow-empty", "-m", "second");
  writeFileSync(join(checkout, "new.txt"), "x");
  const changed = await cleanupWorktree(checkout);
  assert.deepEqual([changed!.dirty, changed!.unpushed], [1, 1]);
});

test("a working agent or a running program keeps its pane open", () => {
  assert.equal(closeBlocker({ agent: "claude", agent_status: "working" }), "작업 중입니다");
  assert.equal(closeBlocker({ agent: "claude", agent_status: "idle", foreground_program: "claude" }), null);
  assert.equal(closeBlocker({ agent_status: "unknown", foreground_program: "node" }), "실행 중인 프로그램이 있습니다: node");
  assert.equal(closeBlocker({ agent_status: "unknown" }), null);
});
