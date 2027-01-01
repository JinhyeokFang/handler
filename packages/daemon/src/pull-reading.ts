import type { Pull, PullCheckState, PullDeploy, PullReview } from "@handler/shared";
import type { PullHead } from "./pull-commands.js";

export type PullRecord = Omit<Pull, "pane_id" | "workspace_id">;

interface CheckNode {
  name?: string;
  status?: string;
  conclusion?: string | null;
  startedAt?: string | null;
  checkSuite?: { workflowRun: { event: string; runNumber: number; workflow: { name: string } } | null } | null;
  context?: string;
  state?: string;
  createdAt?: string;
}

interface SuiteNode {
  status: string;
  conclusion: string | null;
  updatedAt: string;
  workflowRun: { url: string; event: string; createdAt: string; workflow: { name: string } } | null;
}

export interface PullNode {
  url: string;
  number: number;
  title: string;
  isDraft: boolean;
  state: "OPEN" | "MERGED" | "CLOSED";
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeStateStatus: string;
  reviewDecision: string | null;
  updatedAt: string;
  mergedAt: string | null;
  repository: { nameWithOwner: string };
  latestOpinionatedReviews: { nodes: { state: string }[] } | null;
  reviewThreads: { nodes: { isResolved: boolean }[] };
  commits: { nodes: { commit: { statusCheckRollup: { contexts: { nodes: CheckNode[] } } | null } }[] };
  mergeCommit: { checkSuites: { nodes: SuiteNode[] } | null } | null;
}

const FIELDS = `fragment P on PullRequest {
  url number title isDraft state headRefName headRefOid baseRefName mergeable mergeStateStatus reviewDecision updatedAt mergedAt
  repository { nameWithOwner }
  latestOpinionatedReviews(first: 20) { nodes { state } }
  reviewThreads(first: 100) { nodes { isResolved } }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
    ... on CheckRun { name status conclusion startedAt checkSuite { workflowRun { event runNumber workflow { name } } } }
    ... on StatusContext { context state createdAt }
  } } } } } }
  mergeCommit { checkSuites(first: 50) { nodes { status conclusion updatedAt workflowRun { url event createdAt workflow { name } } } } }
}`;

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const MERGEABLE = new Set(["CLEAN", "HAS_HOOKS", "UNSTABLE"]);

export function pullsQuery(urls: string[], heads: PullHead[], openSince: string | null): string {
  const asked = [
    ...urls.map((url, index) => `u${index}: resource(url: ${JSON.stringify(url)}) { ...P }`),
    ...heads.map(({ repo, branch }, index) => {
      const [owner, name] = repo.split("/");
      return `h${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequests(headRefName: ${JSON.stringify(branch)}, first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...P } } }`;
    }),
  ];
  const open = openSince === null ? "" : `open: search(query: "is:pr is:open author:@me archived:false updated:>=${openSince}", type: ISSUE, first: 100) { nodes { ... on PullRequest { url } } }`;
  return `query { ${open} ${asked.join("\n")} }${asked.length > 0 ? `\n${FIELDS}` : ""}`;
}

export interface PullAnswer {
  nodes: PullNode[];
  open: string[];
}

export function readAnswer(data: Record<string, any>): PullAnswer {
  const nodes: PullNode[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (key === "open" || !value) continue;
    const node = key.startsWith("h") ? value.pullRequests.nodes[0] : value;
    if (node?.url) nodes.push(node as PullNode);
  }
  return { nodes, open: (data.open?.nodes ?? []).flatMap((node: { url?: string }) => (node.url ? [node.url] : [])) };
}

function checksOf(nodes: CheckNode[]): Pull["checks"] {
  const newestRun = new Map<string, number>();
  for (const { checkSuite } of nodes) {
    const run = checkSuite?.workflowRun;
    if (run) newestRun.set(run.workflow.name, Math.max(run.runNumber, newestRun.get(run.workflow.name) ?? 0));
  }
  const latest = new Map<string, { name: string; at: string; state: PullCheckState }>();
  for (const node of nodes) {
    const name = node.name ?? node.context;
    if (!name) continue;
    const run = node.checkSuite?.workflowRun;
    if (node.conclusion === "CANCELLED" && run && run.runNumber < newestRun.get(run.workflow.name)!) continue;
    const key = `${run?.workflow.name ?? ""}\n${run?.event ?? ""}\n${name}`;
    const at = node.startedAt ?? node.createdAt ?? "";
    const result = node.context === undefined ? (node.status === "COMPLETED" ? (node.conclusion ?? "") : null) : node.state === "PENDING" || node.state === "EXPECTED" ? null : (node.state ?? "");
    const known = latest.get(key);
    if (known && known.at > at) continue;
    latest.set(key, { name, at, state: result === null ? "running" : PASSED.has(result) ? "passed" : "failed" });
  }
  const checks = [...latest.values()];
  const failed = [...new Set(checks.filter((check) => check.state === "failed").map((check) => check.name))];
  const running = checks.some((check) => check.state === "running");
  return { state: checks.length === 0 ? "none" : failed.length > 0 ? "failed" : running ? "running" : "passed", failed };
}

function reviewOf(node: PullNode): PullReview {
  if (node.reviewDecision === "APPROVED") return "approved";
  if (node.reviewDecision === "CHANGES_REQUESTED") return "changes";
  if (node.reviewDecision === "REVIEW_REQUIRED") return "waiting";
  const states = (node.latestOpinionatedReviews?.nodes ?? []).map((review) => review.state);
  return states.includes("CHANGES_REQUESTED") ? "changes" : states.includes("APPROVED") ? "approved" : "none";
}

function deploysOf(suites: SuiteNode[]): PullDeploy[] {
  return suites
    .flatMap(({ status, conclusion, updatedAt, workflowRun }): PullDeploy[] => {
      if (workflowRun?.event !== "push" || conclusion === "SKIPPED") return [];
      const ended = status === "COMPLETED";
      const state = !ended ? "running" : conclusion === "CANCELLED" ? "cancelled" : PASSED.has(conclusion ?? "") ? "passed" : "failed";
      return [{ name: workflowRun.workflow.name, state, url: workflowRun.url, started_at: workflowRun.createdAt, ended_at: ended ? updatedAt : null }];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function recordOf(node: PullNode, before: PullRecord | undefined): PullRecord {
  const state = node.state === "MERGED" ? "merged" : node.state === "CLOSED" ? "closed" : "open";
  const checks = checksOf(node.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? []);
  const conflict = state === "open" && (node.mergeable === "UNKNOWN" ? (before?.conflict ?? false) : node.mergeable === "CONFLICTING");
  const review = reviewOf(node);
  return {
    url: node.url,
    repo: node.repository.nameWithOwner,
    number: node.number,
    title: node.title,
    branch: node.headRefName,
    base: node.baseRefName,
    head_sha: node.headRefOid,
    draft: node.isDraft,
    state,
    checks,
    conflict,
    review,
    unresolved: node.reviewThreads.nodes.filter((thread) => !thread.isResolved).length,
    ready: state === "open" && !node.isDraft && !conflict && review !== "changes" && (checks.state === "passed" || checks.state === "none") && MERGEABLE.has(node.mergeStateStatus),
    merged_at: node.mergedAt,
    deploys: deploysOf(node.mergeCommit?.checkSuites?.nodes ?? []),
    updated_at: node.updatedAt,
  };
}
