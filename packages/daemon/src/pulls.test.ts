import assert from "node:assert/strict";
import { test } from "node:test";
import { githubRepo, readPullCommand } from "./pull-commands.js";
import { recordOf, type PullNode } from "./pull-reading.js";

function node(changes: Partial<PullNode>): PullNode {
  return {
    url: "https://github.com/o/r/pull/1", number: 1, title: "t", isDraft: false, state: "OPEN", headRefName: "a", headRefOid: "1", baseRefName: "main",
    mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, updatedAt: "2026-01-02T00:00:00Z", mergedAt: null, repository: { nameWithOwner: "o/r" },
    latestOpinionatedReviews: { nodes: [] }, reviewThreads: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: null } }] }, mergeCommit: null,
    ...changes,
  };
}

function withChecks(...nodes: object[]): Partial<PullNode> {
  return { commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes } } } }] } } as Partial<PullNode>;
}

test("the repository is read from a remote address", () => {
  for (const remote of ["git@github.com:o/r.git", "https://github.com/o/r", "ssh://git@github.com:22/o/r.git", "git@github-second:o/r.git"]) assert.equal(githubRepo(remote), "o/r");
  assert.equal(githubRepo("git@gitlab.com:o/r.git"), null);
});

test("the address from the command that made a pull request and the pushed branch are read", () => {
  assert.deepEqual(readPullCommand("gh pr create --draft", "Creating draft\nhttps://github.com/o/r/pull/7\n", "/w"), { urls: ["https://github.com/o/r/pull/7"], heads: [], dir: null });
  const output = "To github.com:o/r.git\n   1a2b3c4..5d6e7f8  a -> a\n * [new branch]      HEAD -> b/c\n * [new tag]         v1 -> v1\n";
  assert.deepEqual(readPullCommand("git push origin a", output, "/w").heads, [{ repo: "o/r", branch: "a" }, { repo: "o/r", branch: "b/c" }]);
});

test("without an address in the push result, the command's folder is used", () => {
  assert.equal(readPullCommand("cd /x/y && git push -q", "", "/w").dir, "/x/y");
  assert.equal(readPullCommand("git -C sub push -q", "", "/w").dir, "/w/sub");
  assert.equal(readPullCommand("git push -q && cd /other", "", "/w").dir, "/w");
  assert.equal(readPullCommand("git push", "error: failed to push some refs", "/w").dir, null);
});

test("only the last of repeated checks counts", () => {
  const run = (conclusion: string | null, startedAt: string) => ({ name: "test", status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, startedAt, checkSuite: null });
  assert.deepEqual(recordOf(node(withChecks(run("SUCCESS", "2026-01-02"), run("FAILURE", "2026-01-01"))), undefined).checks, { state: "passed", failed: [] });
  assert.equal(recordOf(node(withChecks(run("SUCCESS", "2026-01-01"), run(null, "2026-01-02"))), undefined).checks.state, "running");
  const failed = recordOf(node(withChecks(run("FAILURE", "2026-01-02"))), undefined);
  assert.deepEqual([failed.checks, failed.ready], [{ state: "failed", failed: ["test"] }, false]);
});

test("a run canceled by a newer one doesn't count as failed", () => {
  const run = (name: string, conclusion: string, runNumber: number) => ({ name, status: "COMPLETED", conclusion, startedAt: "2026-01-01", checkSuite: { workflowRun: { event: "pull_request", runNumber, workflow: { name: "ci" } } } });
  assert.equal(recordOf(node(withChecks(run("wait", "CANCELLED", 1), run("test", "SUCCESS", 2))), undefined).checks.state, "passed");
  assert.deepEqual(recordOf(node(withChecks(run("test", "CANCELLED", 2), run("lint", "SUCCESS", 1))), undefined).checks.failed, ["test"]);
});

test("while conflicts aren't known yet, the earlier value stays", () => {
  const before = recordOf(node({ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }), undefined);
  assert.equal(before.conflict, true);
  assert.equal(recordOf(node({ mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" }), before).conflict, true);
  assert.equal(recordOf(node({}), before).ready, true);
});

test("only push runs of the merge commit count as deployments", () => {
  const suite = (event: string, status: string, conclusion: string | null) => ({ status, conclusion, updatedAt: "2026-01-03", workflowRun: { url: event + status, event, createdAt: "2026-01-02", workflow: { name: event } } });
  const suites = [suite("push", "IN_PROGRESS", null), suite("push", "COMPLETED", "CANCELLED"), suite("pull_request", "COMPLETED", "SUCCESS"), { status: "QUEUED", conclusion: null, updatedAt: "", workflowRun: null }];
  assert.deepEqual(recordOf(node({ state: "MERGED", mergeCommit: { checkSuites: { nodes: suites } } }), undefined).deploys.map(({ state, ended_at }) => [state, ended_at]), [["running", null], ["cancelled", "2026-01-03"]]);
});
