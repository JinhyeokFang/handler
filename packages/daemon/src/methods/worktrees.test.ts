import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { branchSlug, worktreeRemovalBlocker } from "./worktrees.js";

test("branches with non-Latin names get their own folder", () => {
  assert.equal(branchSlug("worktree/Brave-River"), "worktree-brave-river");
  assert.equal(branchSlug("로그인"), "로그인");
  assert.notEqual(branchSlug("로그인"), branchSlug("날씨"));
  assert.equal(branchSlug("fix/로그인 화면"), "fix-로그인-화면");
  assert.equal(branchSlug("로그인".normalize("NFD")), "로그인");
  assert.notEqual(branchSlug("🎉"), branchSlug("🔥"));
  assert.notEqual(branchSlug("fix-🎉"), branchSlug("fix-🔥"));
  assert.equal(branchSlug("../.."), "worktree");
});

test("a worktree that cannot be removed is found before its programs stop", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "handler-worktree-")));
  const repo = join(root, "repo");
  const linked = join(root, "linked");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" });
  execFileSync("git", ["init", "-q", repo]);
  git(repo, "commit", "-q", "--no-verify", "--allow-empty", "-m", "init");
  git(repo, "worktree", "add", "-q", "-b", "linked", linked);
  assert.equal(await worktreeRemovalBlocker(repo, linked, false, false), null);
  assert.match((await worktreeRemovalBlocker(repo, repo, true, false)) ?? "", /main working tree/);
  assert.match((await worktreeRemovalBlocker(repo, join(root, "none"), false, false)) ?? "", /not a working tree/);
  writeFileSync(join(linked, "new.txt"), "x");
  assert.match((await worktreeRemovalBlocker(repo, linked, false, false)) ?? "", /modified or untracked/);
  assert.equal(await worktreeRemovalBlocker(repo, linked, true, false), null);
  git(repo, "worktree", "lock", "--reason", "busy", linked);
  assert.match((await worktreeRemovalBlocker(repo, linked, true, false)) ?? "", /locked working tree, lock reason: busy/);
});
