import { existsSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, matchesGlob, resolve } from "node:path";

const MAX_IMPORT_HOPS = 4;
const SKIPPED_DIRS = new Set(["node_modules", ".git"]);
const SCAN_WIDTH = 64;
const SCAN_LIMIT = 30_000;
const SCAN_KEEP_MS = 60_000;

export interface NestedScan {
  paths: string[];
  partial: boolean;
}

interface Import {
  path: string;
  importer: string;
}

export function foldersAbove(cwd: string): string[] {
  const out: string[] = [];
  for (let dir = dirname(cwd); dir !== dirname(dir); dir = dirname(dir)) out.unshift(dir);
  return out;
}

export async function markdownUnder(dir: string, seen = new Set<string>()): Promise<string[]> {
  const real = await realpath(dir).catch(() => null);
  if (real === null || seen.has(real)) return [];
  seen.add(real);
  const out: string[] = [];
  for (const entry of (await readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(dir, entry.name);
    const info = entry.isSymbolicLink() ? await stat(path).catch(() => null) : entry;
    if (info?.isDirectory()) out.push(...(await markdownUnder(path, seen)));
    else if (info?.isFile() && entry.name.endsWith(".md")) out.push(path);
  }
  return out;
}

function withoutCode(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const mark = /^(?:\s|>|[-*+]\s|\d+[.)]\s)*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence !== null) {
      if (mark && mark[1]![0] === fence[0] && mark[1]!.length >= fence.length && !mark[2]!.trim()) fence = null;
      kept.push("");
    } else if (mark && !(mark[1]![0] === "`" && mark[2]!.includes("`"))) {
      fence = mark[1]!;
      kept.push("");
    } else kept.push(line);
  }
  return kept
    .join("\n")
    .split(/\n[ \t]*\n/)
    .map((block) => block.replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, "`"))
    .join("\n\n")
    .replace(/<!--[\s\S]*?-->/g, "");
}

export function importsIn(text: string, file: string): string[] {
  const out = new Set<string>();
  for (const match of withoutCode(text).matchAll(/(?:^|\s)@((?:[^\s\\]|\\ )+)/g)) {
    const target = match[1]!.replaceAll("\\ ", " ").replace(/#.*$/, "");
    if (!/^(?:~\/|\/|[A-Za-z0-9._-])/.test(target) || /^\/(?:net|Network)\//.test(target)) continue;
    out.add(target.startsWith("~/") ? join(homedir(), target.slice(2)) : resolve(dirname(file), target));
  }
  return [...out];
}

export async function importedFiles(roots: string[]): Promise<Import[]> {
  const found = new Map<string, Import>();
  const known = new Set(roots);
  let level = roots;
  for (let hop = 0; hop < MAX_IMPORT_HOPS && level.length > 0; hop += 1) {
    const next: string[] = [];
    for (const importer of level) {
      const text = await readFile(importer, "utf8").catch(() => "");
      for (const path of importsIn(text, importer)) {
        if (known.has(path) || !(await stat(path).catch(() => null))?.isFile()) continue;
        known.add(path);
        found.set(path, { path, importer });
        next.push(path);
      }
    }
    level = next;
  }
  return [...found.values()];
}

async function scan(cwd: string): Promise<NestedScan> {
  const out: NestedScan = { paths: [], partial: false };
  let queue = [cwd];
  let visited = 0;
  while (queue.length > 0) {
    if (visited >= SCAN_LIMIT) {
      out.partial = true;
      break;
    }
    const batch = queue.slice(0, SCAN_WIDTH);
    queue = queue.slice(SCAN_WIDTH);
    visited += batch.length;
    const listed = await Promise.all(batch.map(async (dir) => ({ dir, entries: await readdir(dir, { withFileTypes: true }).catch(() => []) })));
    for (const { dir, entries } of listed) {
      for (const entry of entries) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          const inClaude = basename(dir) === ".claude";
          if (inClaude && entry.name === "rules") {
            if (dirname(dir) !== cwd) out.paths.push(...(await markdownUnder(path)));
          } else if (!SKIPPED_DIRS.has(entry.name) && !(inClaude && entry.name === "worktrees")) queue.push(path);
        } else if (entry.name === "CLAUDE.md" || entry.name === "CLAUDE.local.md") {
          if (dir !== cwd && path !== join(cwd, ".claude", "CLAUDE.md")) out.paths.push(path);
        }
      }
    }
  }
  out.paths.sort();
  return out;
}

const scans = new Map<string, { at: number; result: Promise<NestedScan> }>();

export function nestedInstructions(cwd: string): Promise<NestedScan> {
  if (cwd === homedir() || cwd === dirname(cwd) || foldersAbove(homedir()).includes(cwd)) return Promise.resolve({ paths: [], partial: false });
  const now = Date.now();
  for (const [key, kept] of scans) if (now - kept.at > SCAN_KEEP_MS) scans.delete(key);
  const known = scans.get(cwd);
  if (known) return known.result;
  const result = scan(cwd);
  scans.set(cwd, { at: now, result });
  return result;
}

export async function repositoryRoot(cwd: string): Promise<string> {
  for (const dir of [cwd, ...foldersAbove(cwd).reverse()]) {
    const git = join(dir, ".git");
    const info = await stat(git).catch(() => null);
    if (info?.isDirectory()) return dir;
    if (!info?.isFile()) continue;
    const pointer = /^gitdir:\s*(.+)$/m.exec(await readFile(git, "utf8").catch(() => ""))?.[1]?.trim();
    if (!pointer) return dir;
    const gitDir = resolve(dir, pointer);
    const common = (await readFile(join(gitDir, "commondir"), "utf8").catch(() => "")).trim();
    const shared = common ? resolve(gitDir, common) : null;
    return shared !== null && basename(shared) === ".git" ? dirname(shared) : dir;
  }
  return cwd;
}

export async function agentsFiles(cwd: string, mode: unknown): Promise<string[]> {
  if (mode === "claude-md" || mode === "managed-only") return [];
  const folders = [...foldersAbove(cwd), cwd];
  const own = join(homedir(), ".claude", "CLAUDE.md");
  const claude = folders.flatMap((dir) => [join(dir, "CLAUDE.md"), join(dir, ".claude", "CLAUDE.md"), join(dir, "CLAUDE.local.md")]).filter((path) => path !== own && existsSync(path));
  if (claude.length > 0 && mode !== "claude-md-and-agents-md") return [];
  const read = new Set(await Promise.all(claude.map((path) => realpath(path).catch(() => path))));
  const out: string[] = [];
  for (const path of folders.flatMap((dir) => [join(dir, "AGENTS.md"), join(dir, ".claude", "AGENTS.md")])) {
    if (existsSync(path) && !read.has(await realpath(path).catch(() => path))) out.push(path);
  }
  return out;
}

export async function isExcluded(path: string, patterns: string[]): Promise<boolean> {
  if (patterns.length === 0) return false;
  const real = await realpath(path).catch(() => path);
  return patterns.some((pattern) => {
    const full = pattern.startsWith("~/") ? join(homedir(), pattern.slice(2)) : pattern;
    return matchesGlob(path, full) || matchesGlob(real, full);
  });
}
