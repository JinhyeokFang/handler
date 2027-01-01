export type PullState = "open" | "merged" | "closed";
export type PullCheckState = "none" | "running" | "passed" | "failed";
export type PullReview = "approved" | "changes" | "waiting" | "none";
export type PullDeployState = "running" | "passed" | "failed" | "cancelled";

export interface PullChecks {
  state: PullCheckState;
  failed: string[];
}

export interface PullDeploy {
  name: string;
  state: PullDeployState;
  url: string;
  started_at: string;
  ended_at: string | null;
}

export interface Pull {
  url: string;
  repo: string;
  number: number;
  title: string;
  branch: string;
  base: string;
  head_sha: string;
  draft: boolean;
  state: PullState;
  checks: PullChecks;
  conflict: boolean;
  review: PullReview;
  unresolved: number;
  ready: boolean;
  merged_at: string | null;
  deploys: PullDeploy[];
  pane_id: string | null;
  workspace_id: string | null;
  updated_at: string;
}

export interface PullList {
  type: "pull_list";
  pulls: Pull[];
}
