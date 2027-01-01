import { homedir } from "node:os";
import { resolve } from "node:path";

export interface PullHead {
  repo: string;
  branch: string;
}

export interface PullCommand {
  urls: string[];
  heads: PullHead[];
  dir: string | null;
}

const CREATES = /\bgh\s+pr\s+create\b/;
const PUSHES = /\bgit\b[^\n;|&]*\bpush\b/;
const PULL_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
const PUSHED_REF = /^\s*[+*]?\s*(?:\[([^\]]+)\]|[0-9a-f]+\.{2,3}[0-9a-f]+)\s+\S+\s+->\s+(\S+)/;
const FOLDER = /(?:^|[\s;&|(])(?:cd|git\s+-C)\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g;

export function touchesPull(command: string): boolean {
  return CREATES.test(command) || PUSHES.test(command);
}

export function githubRepo(remote: string): string | null {
  return /github[\w.-]*(?::\d+)?[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim())?.[1] ?? null;
}

function pushedHeads(output: string): PullHead[] {
  const heads: PullHead[] = [];
  let repo: string | null = null;
  for (const line of output.split("\n")) {
    const remote = /^\s*To (\S+)\s*$/.exec(line);
    if (remote) {
      repo = githubRepo(remote[1]!);
      continue;
    }
    const ref = PUSHED_REF.exec(line);
    if (repo && ref && (ref[1] === undefined || ref[1] === "new branch")) heads.push({ repo, branch: ref[2]! });
  }
  return heads;
}

function folderOf(command: string, cwd: string): string {
  const before = command.slice(0, command.search(PUSHES) + (PUSHES.exec(command)?.[0].length ?? 0));
  let dir = cwd;
  for (const [, given] of before.matchAll(FOLDER)) dir = resolve(dir, given!.replace(/^(["'])(.*)\1$/, "$2").replace(/^~(?=\/|$)/, homedir()));
  return dir;
}

export function readPullCommand(command: string, output: string, cwd: string): PullCommand {
  const heads = PUSHES.test(command) ? pushedHeads(output) : [];
  return {
    urls: CREATES.test(command) ? [...new Set(output.match(PULL_URL) ?? [])] : [],
    heads,
    dir: PUSHES.test(command) && heads.length === 0 && !/\[(?:remote )?rejected\]|^(?:error|fatal):/m.test(output) ? folderOf(command, cwd) : null,
  };
}
