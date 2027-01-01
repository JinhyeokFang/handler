import { tr } from "@handler/shared/i18n";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { os } from "@handler/shared";
import { moveToTrash } from "../linux/trash.js";
import { moveToRecycleBin } from "../windows/trash.js";
import { ApiFailure } from "../state.js";
import { optNum, optStr, run, str, type Params } from "./host.js";
import { saveOver } from "./save.js";

const WALK_LIMIT = 50000;
const WALK_AT_ONCE = 64;
const LISTINGS = 60_000;
const SETTLED_NS = 2_000_000_000n;
const READ_LIMIT = 2 * 1024 * 1024;
const SEARCH_LIMIT = 2000;
const SEARCH_AT_ONCE = 32;
const PLAIN_NAMES = ["-c", "core.quotepath=off"];

export type GitBase = "head" | "merge-base";

export interface GitFileStatus {
  path: string;
  status: "M" | "A" | "D" | "?";
}

async function gitRoot(dir: string): Promise<string | null> {
  const result = await run("git", ["-C", dir, "rev-parse", "--show-toplevel"]);
  return result.code === 0 ? result.stdout.trim() : null;
}

interface Listing {
  ino: bigint;
  mtime: bigint;
  ctime: bigint;
  entries: { name: string; dir: boolean }[];
}

interface Walked {
  files: string[];
  dirs: string[];
  unread: string[];
}

const listings = new Map<string, Listing>();

async function listDir(dir: string): Promise<Listing["entries"]> {
  const info = await stat(dir, { bigint: true }).catch(() => null);
  const known = listings.get(dir);
  if (info && known?.ino === info.ino && known.mtime === info.mtimeNs && known.ctime === info.ctimeNs) return known.entries;
  listings.delete(dir);
  if (!info) return [];
  const read = await readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!read) return [];
  const entries = read.filter((entry) => entry.name !== ".git").map((entry) => ({ name: entry.name, dir: entry.isDirectory() }));
  if (BigInt(Date.now()) * 1_000_000n - info.ctimeNs > SETTLED_NS) listings.set(dir, { ino: info.ino, mtime: info.mtimeNs, ctime: info.ctimeNs, entries });
  return entries;
}

async function walk(root: string, includeIgnored: boolean): Promise<Walked> {
  if (listings.size > LISTINGS) listings.clear();
  const files: string[] = [];
  const dirs: string[] = [];
  let level = [""];
  while (level.length > 0) {
    const next: string[] = [];
    for (let at = 0; at < level.length; at += WALK_AT_ONCE) {
      if (files.length + dirs.length >= WALK_LIMIT) return { files, dirs, unread: [...level.slice(at), ...next] };
      const part = level.slice(at, at + WALK_AT_ONCE);
      const lists = await Promise.all(part.map((dir) => listDir(join(root, dir))));
      part.forEach((dir, index) => {
        for (const entry of lists[index]!) {
          if (!includeIgnored && entry.name === "node_modules") continue;
          const path = dir ? `${dir}/${entry.name}` : entry.name;
          (entry.dir ? dirs : files).push(path);
          if (entry.dir) next.push(path);
        }
      });
    }
    level = next;
  }
  return { files, dirs, unread: [] };
}

function splitZ(text: string): string[] {
  return text.split("\0").filter((part) => part.length > 0);
}

async function readTree(dir: string, includeIgnored: boolean, plain: boolean): Promise<Walked & { repo_root: string | null; ignored: string[] }> {
  const repo = plain ? null : await gitRoot(dir);
  if (!repo) return { repo_root: null, ...(await walk(dir, includeIgnored)), ignored: [] };
  const list = async (flags: string[]) => splitZ((await run("git", ["-C", dir, "ls-files", ...flags, "--exclude-standard", "-z", "--", "."])).stdout);
  const [files, ignored] = await Promise.all([list(["-co"]), includeIgnored ? list(["-o", "-i"]) : []]);
  return { repo_root: repo, files, dirs: [], unread: [], ignored: ignored.slice(0, WALK_LIMIT) };
}

export async function fsTree(params: Params) {
  const dir = resolve(str(params, "root"));
  const info = await stat(dir).catch(() => null);
  if (!info?.isDirectory()) throw new ApiFailure("not_found", `${dir} is not a directory`);
  const tree = await readTree(dir, params.ignored === true, params.plain === true);
  const hash = createHash("sha1");
  for (const paths of [tree.files, tree.dirs, tree.unread, tree.ignored]) hash.update(`${paths.length}\0${paths.join("\0")}\0`);
  const digest = hash.digest("hex");
  const same = digest === optStr(params, "known");
  return { type: "ext_fs_tree", root: dir, digest, same, ...tree, ...(same ? { files: [], dirs: [], unread: [], ignored: [] } : {}) };
}

export async function fsRead(params: Params) {
  const path = resolve(str(params, "path"));
  const limit = optNum(params, "max_bytes") ?? READ_LIMIT;
  const handle = await open(path, "r").catch(() => {
    throw new ApiFailure("not_found", `${path} not found`);
  });
  try {
    const info = await handle.stat();
    if (info.isDirectory()) throw new ApiFailure("invalid_params", `${path} is a directory`);
    const size = Math.min(info.size, limit);
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, 0);
    const binary = buffer.subarray(0, 8000).includes(0);
    return { type: "ext_fs_file", path, size: info.size, truncated: info.size > limit, binary, text: binary ? "" : buffer.toString("utf8"), mtime_ms: info.mtimeMs };
  } finally {
    await handle.close();
  }
}

export async function fsWrite(params: Params) {
  if (typeof params.base !== "string" || typeof params.text !== "string") throw new ApiFailure("invalid_params", "missing base or text");
  const path = await realpath(resolve(str(params, "path"))).catch(() => {
    throw new ApiFailure("not_found", tr("side.the_file_no_longer_exists"));
  });
  return { type: "ext_fs_written", path, ...(await saveOver(path, params.base, params.text)) };
}

function within(params: Params, key: string): string {
  const root = resolve(str(params, "root"));
  const path = resolve(root, str(params, key));
  if (!path.startsWith(root === sep ? sep : root + sep) || path === root) throw new ApiFailure("invalid_params", tr("side.this_path_is_outside_the_folder"));
  return path;
}

const exists = (path: string) => lstat(path).then(() => true, () => false);

async function isOther(from: string, to: string): Promise<boolean> {
  const [one, other] = await Promise.all([from, to].map((path) => lstat(path).catch(() => null)));
  return other != null && (one?.ino !== other.ino || one.dev !== other.dev);
}

export async function fsCreate(params: Params) {
  const path = within(params, "path");
  if (await exists(path)) throw new ApiFailure("invalid_params", tr("side.that_name_is_already_used"));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "", { flag: "wx" });
  return { type: "ext_fs_created", path };
}

export async function fsRename(params: Params) {
  const from = within(params, "from");
  const to = within(params, "to");
  if (await isOther(from, to)) throw new ApiFailure("invalid_params", tr("side.that_name_is_already_used"));
  if (to.startsWith(from + sep)) throw new ApiFailure("invalid_params", tr("side.a_folder_cant_be_moved_into"));
  await mkdir(dirname(to), { recursive: true });
  await rename(from, to);
  return { type: "ext_fs_renamed", from, to };
}

export async function fsTrash(params: Params) {
  const path = within(params, "path");
  const moved = os.name === "linux" ? moveToTrash(path) : os.name === "windows" ? moveToRecycleBin(path) : null;
  if (moved) {
    await moved.catch((error: Error) => {
      throw new ApiFailure("trash_failed", error.message);
    });
    return { type: "ext_fs_trashed", path };
  }
  const result = await run("/usr/bin/trash", [path]);
  if (result.code !== 0) throw new ApiFailure("trash_failed", result.stderr.trim() || tr("side.couldnt_move_it_to_the_trash"));
  return { type: "ext_fs_trashed", path };
}

function smartcase(query: string): boolean {
  return query !== query.toLowerCase();
}

async function scanFile(root: string, file: string, needle: string, caseSensitive: boolean): Promise<{ path: string; line: number; text: string }[]> {
  const out: { path: string; line: number; text: string }[] = [];
  const data = await fsRead({ path: join(root, file), max_bytes: READ_LIMIT }).catch(() => null);
  if (!data || data.binary || !(caseSensitive ? data.text : data.text.toLowerCase()).includes(needle)) return out;
  const lines = data.text.split("\n");
  for (let index = 0; index < lines.length && out.length < SEARCH_LIMIT; index += 1) {
    const line = lines[index]!;
    const haystack = caseSensitive ? line : line.toLowerCase();
    if (haystack.includes(needle)) out.push({ path: file, line: index + 1, text: clip(line, haystack.indexOf(needle)) });
  }
  return out;
}

function clip(line: string, at: number): string {
  return at > 300 ? `…${line.slice(at - 100, at + 300)}` : line.slice(0, 400);
}

async function grepRepo(root: string, query: string, caseSensitive: boolean, limit: number): Promise<{ path: string; line: number; text: string }[]> {
  const found = await run("git", ["-C", root, "grep", "-n", "-I", "-z", "-F", ...(caseSensitive ? [] : ["-i"]), "-m", String(Math.min(limit, 200)), "--untracked", "--no-color", "-e", query, "--", "."]);
  const needle = caseSensitive ? query : query.toLowerCase();
  const out: { path: string; line: number; text: string }[] = [];
  for (const row of found.stdout.split("\n")) {
    if (out.length >= limit) break;
    const [path, line, text] = row.split("\0");
    if (path && line && text !== undefined) out.push({ path, line: Number(line), text: clip(text, (caseSensitive ? text : text.toLowerCase()).indexOf(needle)) });
  }
  return out;
}

export async function fsSearch(params: Params) {
  const root = resolve(str(params, "root"));
  const query = str(params, "query");
  const includeIgnored = params.ignored === true;
  const caseSensitive = smartcase(query);
  const needle = caseSensitive ? query : query.toLowerCase();
  const limit = Math.min(optNum(params, "limit") ?? SEARCH_LIMIT, SEARCH_LIMIT);
  if (!includeIgnored && !query.includes("\n") && (await gitRoot(root))) {
    const matches = await grepRepo(root, query, caseSensitive, limit);
    return { type: "ext_fs_search", root, query, matches, truncated: matches.length >= limit };
  }
  const out: { path: string; line: number; text: string }[] = [];
  const tree = await fsTree({ root, ignored: includeIgnored });
  const files = [...tree.files, ...tree.ignored];
  for (let at = 0; at < files.length && out.length < limit; at += SEARCH_AT_ONCE) {
    const found = await Promise.all(files.slice(at, at + SEARCH_AT_ONCE).map((file) => scanFile(root, file, needle, caseSensitive)));
    out.push(...found.flat().slice(0, limit - out.length));
  }
  return { type: "ext_fs_search", root, query, matches: out, truncated: out.length >= limit };
}

async function baseRef(repo: string): Promise<{ ref: string; label: string } | null> {
  for (const candidate of ["main", "master", "origin/main", "origin/master"]) {
    const exists = await run("git", ["-C", repo, "rev-parse", "--verify", "--quiet", candidate]);
    if (exists.code !== 0) continue;
    const mb = await run("git", ["-C", repo, "merge-base", candidate, "HEAD"]);
    if (mb.code === 0) return { ref: mb.stdout.trim(), label: candidate };
  }
  return null;
}

function statusLetter(code: string): GitFileStatus["status"] {
  if (code.includes("?")) return "?";
  if (code.includes("D")) return "D";
  if (code.includes("A")) return "A";
  return "M";
}

export async function gitStatus(params: Params) {
  const dir = resolve(str(params, "root"));
  const want = (optStr(params, "base") ?? "head") as GitBase;
  const repo = await gitRoot(dir);
  if (!repo) return { type: "ext_git_status", repo_root: null, branch: null, base: "head", base_label: null, base_ref: null, files: [] };
  const [branchResult, status] = await Promise.all([
    run("git", ["-C", repo, "rev-parse", "--abbrev-ref", "HEAD"]),
    run("git", ["-C", repo, "status", "--porcelain=v1", "-z", "-uall", "--no-renames"]),
  ]);
  const branch = branchResult.code === 0 ? branchResult.stdout.trim() : null;
  const files = new Map<string, GitFileStatus["status"]>();
  let base: GitBase = "head";
  let baseLabel: string | null = "HEAD";
  let ref: string | null = "HEAD";
  if (want === "merge-base") {
    const found = await baseRef(repo);
    if (found) {
      base = "merge-base";
      baseLabel = found.label;
      ref = found.ref;
      const diff = await run("git", ["-C", repo, "diff", "--name-status", "-z", "--no-renames", found.ref]);
      const parts = splitZ(diff.stdout);
      for (let index = 0; index + 1 < parts.length; index += 2) files.set(parts[index + 1]!, statusLetter(parts[index]!));
    }
  }
  for (const entry of splitZ(status.stdout)) {
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    if (base === "merge-base" && code !== "??") continue;
    files.set(path, statusLetter(code));
  }
  const prefix = relative(repo, dir).replaceAll(sep, "/");
  const list: GitFileStatus[] = [];
  for (const [path, letter] of files) {
    if (prefix && !path.startsWith(`${prefix}/`)) continue;
    list.push({ path: prefix ? path.slice(prefix.length + 1) : path, status: letter });
  }
  list.sort((a, b) => a.path.localeCompare(b.path));
  return { type: "ext_git_status", repo_root: repo, branch, base, base_label: baseLabel, base_ref: ref, files: list };
}

export async function gitDiff(params: Params) {
  const dir = resolve(str(params, "root"));
  const path = str(params, "path");
  const ref = optStr(params, "ref") ?? "HEAD";
  const untracked = params.untracked === true;
  const full = join(dir, path);
  if (untracked) {
    const result = await run("git", [...PLAIN_NAMES, "-C", dir, "diff", "--no-color", "--no-index", "--", "/dev/null", full]);
    return { type: "ext_git_diff", path, diff: result.stdout };
  }
  const result = await run("git", [...PLAIN_NAMES, "-C", dir, "diff", "--no-color", ref, "--", full]);
  if (result.code !== 0) throw new ApiFailure("git_failed", result.stderr.trim() || "git diff failed");
  return { type: "ext_git_diff", path, diff: result.stdout };
}

export async function gitWorkdiff(params: Params) {
  const dir = resolve(str(params, "root"));
  const repo = await gitRoot(dir);
  if (!repo) throw new ApiFailure("not_a_repo", `${dir} is not a git repository`);
  const tracked = await run("git", [...PLAIN_NAMES, "-C", repo, "diff", "--no-color", "HEAD"]);
  const untracked = await run("git", ["-C", repo, "ls-files", "-o", "--exclude-standard", "-z"]);
  let diff = tracked.stdout;
  for (const file of splitZ(untracked.stdout)) {
    const extra = await run("git", [...PLAIN_NAMES, "-C", repo, "diff", "--no-color", "--no-index", "--", "/dev/null", file]);
    diff += extra.stdout;
  }
  if (diff.trim().length === 0) throw new ApiFailure("no_changes", "no uncommitted changes");
  return { type: "ext_git_workdiff", repo_root: repo, diff };
}

export async function gitWorktrees(params: Params) {
  const dir = resolve(str(params, "root"));
  const result = await run("git", ["-C", dir, "worktree", "list", "--porcelain"]);
  if (result.code !== 0) return { type: "ext_git_worktrees", worktrees: [] };
  const worktrees: { path: string; branch: string | null; head: string | null }[] = [];
  let current: { path: string; branch: string | null; head: string | null } | null = null;
  for (const line of result.stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      current = { path: line.slice(9), branch: null, head: null };
      worktrees.push(current);
    } else if (current && line.startsWith("branch ")) current.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (current && line.startsWith("HEAD ")) current.head = line.slice(5);
  }
  return { type: "ext_git_worktrees", worktrees };
}

export async function fsComplete(params: Params) {
  const raw = typeof params.prefix === "string" ? params.prefix : "";
  const base = optStr(params, "cwd") ?? homedir();
  const expanded = raw.startsWith("~") ? homedir() + raw.slice(1) : raw;
  const absolute = isAbsolute(expanded) ? expanded : join(base, expanded);
  const endsWithSlash = expanded.endsWith("/") || expanded === "";
  const dir = endsWithSlash ? absolute : dirname(absolute);
  const stem = endsWithSlash ? "" : absolute.slice(dir.length).replace(/^\//, "");
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const matches = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(stem) && (stem.startsWith(".") || !entry.name.startsWith(".")))
    .map((entry) => join(dir, entry.name))
    .sort((a, b) => a.localeCompare(b));
  const exists = await stat(absolute).then((info) => info.isDirectory(), () => false);
  return { type: "ext_fs_complete", path: absolute, exists, matches };
}

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const PATCH_LIMIT = 8 * 1024 * 1024;
const FILE_LIMIT = 5 * 1024 * 1024;
const COMMIT_PAGE = 20;

export type ChangeKind = "uncommitted" | "unstaged" | "staged" | "branch" | "commit" | "range" | "pr";

interface ChangeStat {
  added: number;
  removed: number;
  files: number;
}

async function requireRepo(params: Params): Promise<string> {
  const dir = resolve(str(params, "root"));
  const repo = await gitRoot(dir);
  if (!repo) throw new ApiFailure("not_a_repo", `${dir} is not a git repository`);
  return repo;
}

async function hasHead(repo: string): Promise<boolean> {
  return (await run("git", ["-C", repo, "rev-parse", "--verify", "--quiet", "HEAD"])).code === 0;
}

async function parentOf(repo: string, sha: string): Promise<string> {
  const parent = await run("git", ["-C", repo, "rev-parse", "--verify", "--quiet", `${sha}^1`]);
  return parent.code === 0 ? parent.stdout.trim() : EMPTY_TREE;
}

async function untracked(repo: string): Promise<string[]> {
  return splitZ((await run("git", ["-C", repo, "ls-files", "-o", "--exclude-standard", "-z"])).stdout);
}

async function numstat(repo: string, args: string[]): Promise<ChangeStat> {
  const result = await run("git", ["-C", repo, "diff", "--numstat", "-z", ...args]);
  const stat: ChangeStat = { added: 0, removed: 0, files: 0 };
  for (const entry of splitZ(result.stdout)) {
    const match = /^(\d+|-)\t(\d+|-)\t/.exec(entry);
    if (!match) continue;
    stat.files += 1;
    stat.added += match[1] === "-" ? 0 : Number(match[1]);
    stat.removed += match[2] === "-" ? 0 : Number(match[2]);
  }
  return stat;
}

async function untrackedStat(repo: string, files: string[]): Promise<ChangeStat> {
  const stat: ChangeStat = { added: 0, removed: 0, files: files.length };
  for (const file of files) {
    const info = await stat_(join(repo, file));
    if (!info || info.size > FILE_LIMIT) continue;
    const text = await readText(join(repo, file));
    if (text !== null) stat.added += text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  }
  return stat;
}

async function stat_(path: string) {
  return stat(path).catch(() => null);
}

async function readText(path: string): Promise<string | null> {
  const handle = await open(path, "r").catch(() => null);
  if (!handle) return null;
  try {
    const buffer = await handle.readFile();
    if (buffer.subarray(0, 8000).includes(0)) return null;
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

function plus(a: ChangeStat, b: ChangeStat): ChangeStat {
  return { added: a.added + b.added, removed: a.removed + b.removed, files: a.files + b.files };
}

const GIT_AT_ONCE = 8;

async function eachOf<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await work(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(GIT_AT_ONCE, items.length) }, worker));
  return out;
}

async function untrackedDiff(repo: string, files: string[]): Promise<string> {
  const diffs = await eachOf(files, async (file) => (await run("git", [...PLAIN_NAMES, "-C", repo, "diff", "--no-color", "--no-index", "--", "/dev/null", file])).stdout);
  return diffs.join("");
}

async function originHead(repo: string): Promise<string | null> {
  const result = await run("git", ["-C", repo, "rev-parse", "--abbrev-ref", "--verify", "--quiet", "origin/HEAD"]);
  return result.code === 0 && result.stdout.trim() !== "origin/HEAD" ? result.stdout.trim() : null;
}

export async function gitChanges(params: Params) {
  const repo = await requireRepo(params);
  const skip = optNum(params, "skip") ?? 0;
  const head = await hasHead(repo);
  const items: { id: ChangeKind; label: string; from: string | null; to: string | null; added: number; removed: number; files: number; time: number | null }[] = [];
  if (skip === 0) {
    const others = await untracked(repo);
    const fresh = await untrackedStat(repo, others);
    const unstaged = plus(await numstat(repo, []), fresh);
    const staged = await numstat(repo, head ? ["--cached"] : ["--cached", EMPTY_TREE]);
    const uncommitted = head ? plus(await numstat(repo, ["HEAD"]), fresh) : plus(staged, unstaged);
    items.push({ id: "uncommitted", label: tr("side.uncommitted_changes"), from: null, to: null, ...uncommitted, time: null });
    items.push({ id: "unstaged", label: tr("side.unstaged_changes"), from: null, to: null, ...unstaged, time: null });
    items.push({ id: "staged", label: tr("side.staged_changes"), from: null, to: null, ...staged, time: null });
    const origin = head ? await originHead(repo) : null;
    if (origin) {
      const mb = await run("git", ["-C", repo, "merge-base", origin, "HEAD"]);
      const base = mb.stdout.trim();
      const ahead = mb.code === 0 ? Number((await run("git", ["-C", repo, "rev-list", "--count", `${base}..HEAD`])).stdout.trim()) : 0;
      if (ahead > 0) {
        const when = Number((await run("git", ["-C", repo, "log", "-1", "--format=%ct", "HEAD"])).stdout.trim());
        items.push({ id: "branch", label: tr("side.this_branch_compared_with", { origin }), from: base, to: "HEAD", ...(await numstat(repo, [base, "HEAD"])), time: when || null });
      }
    }
  }
  const commits: { sha: string; short: string; subject: string; author: string; time: number; added: number; removed: number; files: number }[] = [];
  let more = false;
  if (head) {
    const log = await run("git", ["-C", repo, "log", `-n${COMMIT_PAGE + 1}`, `--skip=${skip}`, "--first-parent", "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ct"]);
    const lines = log.stdout.split("\n").filter(Boolean);
    more = lines.length > COMMIT_PAGE;
    commits.push(
      ...(await eachOf(lines.slice(0, COMMIT_PAGE), async (line) => {
        const [sha, short, subject, author, time] = line.split("\x1f");
        const stat = await numstat(repo, [await parentOf(repo, sha!), sha!]);
        return { sha: sha!, short: short!, subject: subject!, author: author!, time: Number(time), ...stat };
      })),
    );
  }
  return { type: "ext_git_changes", repo_root: repo, items, commits, more };
}

export async function gitChangeset(params: Params) {
  const repo = await requireRepo(params);
  const kind = str(params, "kind") as ChangeKind;
  const space = params.ignore_whitespace === true ? ["-w"] : [];
  let diff = "";
  let title = "";
  let baseRev: string | null = null;
  let headRev: string | null = null;
  if (kind === "uncommitted" || kind === "unstaged" || kind === "staged") {
    const head = await hasHead(repo);
    if (!head && kind === "uncommitted") throw new ApiFailure("no_changes", tr("side.no_uncommitted_changes"));
    if (kind === "uncommitted") diff = (await run("git", [...PLAIN_NAMES, "-C", repo, "diff", "--no-color", ...space, "HEAD"])).stdout + (await untrackedDiff(repo, await untracked(repo)));
    if (kind === "unstaged") diff = (await run("git", [...PLAIN_NAMES, "-C", repo, "diff", "--no-color", ...space])).stdout + (await untrackedDiff(repo, await untracked(repo)));
    if (kind === "staged") diff = (await run("git", [...PLAIN_NAMES, "-C", repo, "diff", "--no-color", ...space, "--cached", ...(head ? [] : [EMPTY_TREE])])).stdout;
    title = `${kind} changes`;
    baseRev = kind === "unstaged" ? ":" : "HEAD";
    headRev = kind === "staged" ? ":" : null;
  } else if (kind === "branch" || kind === "commit" || kind === "range") {
    const to = str(params, "to");
    const from = kind === "commit" ? await parentOf(repo, to) : kind === "range" ? await parentOf(repo, str(params, "from")) : str(params, "from");
    const result = await run("git", [...PLAIN_NAMES, "-C", repo, "diff", "--no-color", ...space, from, to]);
    if (result.code !== 0) throw new ApiFailure("git_failed", result.stderr.trim() || "git diff failed");
    diff = result.stdout;
    title = optStr(params, "title") ?? `${from.slice(0, 7)}..${to.slice(0, 7)}`;
    baseRev = from === EMPTY_TREE ? null : from;
    headRev = to;
  } else if (kind === "pr") {
    const pr = str(params, "pr");
    const result = await run("gh", ["pr", "diff", pr, "--color", "never"], { cwd: repo, timeoutMs: 60000 });
    if (result.code !== 0) throw new ApiFailure("gh_failed", result.stderr.trim() || "gh pr diff failed");
    diff = result.stdout;
    title = `pull request ${pr}`;
  } else throw new ApiFailure("invalid_params", `unknown kind ${kind}`);
  if (Buffer.byteLength(diff) > PATCH_LIMIT) throw new ApiFailure("too_large", tr("side.the_changes_are_larger_than_8"));
  if (diff.trim().length === 0) throw new ApiFailure("no_changes", tr("side.no_changes_2"));
  return { type: "ext_git_changeset", repo_root: repo, kind, title, diff, base_rev: baseRev, head_rev: headRev };
}

export async function gitRevert(params: Params) {
  const repo = await requireRepo(params);
  const patch = str(params, "patch");
  const apply = (where: string[]) => run("git", ["-C", repo, "apply", ...(params.undo === true ? [] : ["-R"]), ...where, "--whitespace=nowarn", "-"], { input: patch });
  const done = await apply([]);
  if (done.code !== 0) throw new ApiFailure("git_failed", /binary patch/i.test(done.stderr) ? tr("side.files_that_arent_text_cant_be") : tr("side.the_file_changed_in_the_meantime"));
  const staged = params.staged === true && (await apply(["--cached"])).code === 0;
  return { type: "ext_git_reverted", staged };
}

export async function gitFile(params: Params) {
  const repo = await requireRepo(params);
  const path = str(params, "path");
  const rev = optStr(params, "rev");
  let buffer: Buffer | null = null;
  if (rev === null) {
    const info = await stat_(join(repo, path));
    if (!info) return { type: "ext_git_file", path, rev, missing: true, binary: false, too_large: false, text: "" };
    if (info.size > FILE_LIMIT) return { type: "ext_git_file", path, rev, missing: false, binary: false, too_large: true, text: "" };
    buffer = await (await open(join(repo, path), "r")).readFile();
  } else {
    const spec = rev === ":" ? `:${path}` : `${rev}:${path}`;
    const result = await new Promise<{ code: number; out: Buffer }>((done) => {
      execFile("git", ["-C", repo, "show", spec], { encoding: "buffer", maxBuffer: FILE_LIMIT + 1024 }, (error, stdout) => done({ code: error ? 1 : 0, out: stdout as Buffer }));
    });
    if (result.code !== 0) return { type: "ext_git_file", path, rev, missing: true, binary: false, too_large: false, text: "" };
    buffer = result.out;
  }
  if (buffer.length > FILE_LIMIT) return { type: "ext_git_file", path, rev, missing: false, binary: false, too_large: true, text: "" };
  const binary = buffer.subarray(0, 8000).includes(0);
  return { type: "ext_git_file", path, rev, missing: false, binary, too_large: false, text: binary ? "" : buffer.toString("utf8") };
}

export async function gitDefinition(params: Params) {
  const repo = await requireRepo(params);
  const word = str(params, "word");
  if (!/^[A-Za-z_$][\w$]*$/.test(word)) throw new ApiFailure("invalid_params", `not an identifier: ${word}`);
  const name = word.replaceAll("$", "\\$");
  const pattern = `(^|[^A-Za-z0-9_$])((export|pub|async|static|public|private|protected|default|abstract)[[:space:]]+)*(function\\*?|class|def|interface|type|enum|struct|trait|fn|func|const|let|var|module|namespace|impl|object|record)[[:space:]]+${name}([^A-Za-z0-9_$]|$)|(^|[^A-Za-z0-9_$.])${name}[[:space:]]*(=|:)[[:space:]]*(async[[:space:]]*)?(function|\\(|[A-Za-z_$][A-Za-z0-9_$]*[[:space:]]*=>)`;
  const result = await run("git", ["-C", repo, "grep", "-n", "-I", "-E", "--no-color", "-e", pattern]);
  const matches: { path: string; line: number; text: string }[] = [];
  for (const line of result.stdout.split("\n")) {
    const match = /^(.*?):(\d+):(.*)$/.exec(line);
    if (match) matches.push({ path: match[1]!, line: Number(match[2]), text: match[3]!.trim().slice(0, 200) });
    if (matches.length >= 50) break;
  }
  return { type: "ext_git_definition", word, matches };
}
