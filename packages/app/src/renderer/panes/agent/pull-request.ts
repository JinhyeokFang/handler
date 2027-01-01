import { onWindows } from "./own-temp.js";
import type { HandlerBridge } from "../../bridge.js";
import { PerBridge } from "../../per-bridge.js";

export interface PullRequest {
  number: string;
  state: string;
  url: string;
}

const REUSE_MS = 2 * 60_000;
const CHANGES_PULL = /\bgh\s+(?:pr|api)\b|\bgit\b[^\n;|&]*\bpush\b/;
const pulls = new PerBridge(() => new Map<string, { at: number; found: Promise<PullRequest | null> }>());

export function changesPull(command: unknown): boolean {
  return typeof command === "string" && CHANGES_PULL.test(command);
}

export function readPull(line: string | null): PullRequest | null {
  const match = /^(\d+) (\w+) (https?:\/\/\S+)$/.exec((line ?? "").trim());
  return match ? { number: match[1]!, state: match[2]!, url: match[3]! } : null;
}

export async function pullRequestOf(bridge: HandlerBridge, paneId: string, cwd: string, changed: boolean): Promise<PullRequest | null> {
  const branch = (await bridge.gitInfo(cwd).catch(() => null))?.branch;
  if (!branch) return null;
  const known = pulls.of(bridge);
  const now = Date.now();
  for (const [key, { at }] of known) if (now - at > REUSE_MS) known.delete(key);
  const key = `${cwd}\n${branch}`;
  const last = known.get(key);
  if (last && !changed) return last.found;
  const found = bridge
    .runStatus(onWindows(bridge) ? 'gh pr view --json number,state,url --template "{{.number}} {{.state}} {{.url}}" 2>nul' : `gh pr view --json number,state,url -q '"\\(.number) \\(.state) \\(.url)"' 2>/dev/null`, 15, { workspace_id: null, tab_id: null, pane_id: paneId, pane_cwd: cwd })
    .then(readPull, () => null);
  known.set(key, { at: now, found });
  return found;
}
