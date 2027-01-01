import { tr } from "@handler/shared/i18n";
import { spawn } from "node:child_process";
import { createReadStream, existsSync, realpathSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import { os } from "@handler/shared";
import { findClaudeExecutable } from "../agent/runtime/executable.js";
import { conversationText, hitSnippet, matchPattern, type ConversationHit } from "../search/conversation-text.js";
import type { ChatFound } from "../search/searcher.js";
import { searchIndex } from "../search/service.js";
import { ApiFailure } from "../state.js";
import { describeSession, projectsRoots } from "./agent.js";
import { optNum, optStr, str, type ExtHost, type Params } from "./host.js";
import { transcriptPaths } from "./transcripts.js";

const MIN_QUERY = 2;
const DEFAULT_SESSIONS = 40;
const MAX_SESSIONS = 200;
const HITS_PER_SESSION = 3;
const HITS_IN_SESSION = 100;
const LINES_PER_FILE = 200;
const LINES_IN_SESSION = 2000;

export interface ConversationResult {
  session_id: string;
  path: string;
  project: string;
  cwd: string | null;
  title: string;
  pane_id: string | null;
  last_at: string;
  count: number;
  hits: ConversationHit[];
}

let current: AbortController | null = null;

export function searchableWord(query: string): string {
  return query.split(/["\\\p{Cc}]+/u).reduce((longest, part) => (part.length > longest.length ? part : longest), "");
}

function finders(word: string, paths: string[], perFile: number): { file: string; args: string[]; argv0?: string }[] {
  const claude = findClaudeExecutable();
  if (os.name === "windows" && !claude) return [];
  const grep = { file: "/usr/bin/grep", args: ["-r", "-H", "-i", "-F", "-m", String(perFile), "--include=*.jsonl", "-e", word, "--", ...paths] };
  if (!claude) return [grep];
  const args = ["--no-config", "--no-ignore", "--no-messages", "-i", "-F", "-N", "--no-heading", "--with-filename", "-m", String(perFile), "-g", "*.jsonl", "-g", "!**/subagents/**", "-e", word, "--", ...paths];
  return [{ file: realpathSync(claude), args, argv0: "rg" }, ...(os.name === "windows" ? [] : [grep])];
}

async function readEachMatch(word: string, paths: string[], perFile: number, signal: AbortSignal, onLine: (path: string, line: string) => void): Promise<void> {
  const needle = word.toLowerCase();
  for (const root of paths) {
    const names = (await stat(root)).isDirectory() ? await readdir(root, { recursive: true }) : [""];
    for (const name of names) {
      const path = join(root, name);
      if (signal.aborted) return;
      if (!path.endsWith(".jsonl") || name.split(sep).includes("subagents")) continue;
      let left = perFile;
      for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
        if (!line.toLowerCase().includes(needle)) continue;
        onLine(path, line);
        if ((left -= 1) === 0) break;
      }
    }
  }
}

async function eachMatch(word: string, paths: string[], perFile: number, signal: AbortSignal, onLine: (path: string, line: string) => void): Promise<void> {
  for (const { file, args, argv0 } of finders(word, paths, perFile)) {
    const child = spawn(file, args, { stdio: ["ignore", "pipe", "ignore"], signal, ...(argv0 ? { argv0 } : {}) });
    const ended = new Promise<number | null>((resolve) => {
      child.once("error", () => resolve(null));
      child.once("close", (code) => resolve(code));
    });
    let matched = false;
    for await (const row of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      const cut = row.indexOf(".jsonl:");
      if (cut < 0) continue;
      matched = true;
      onLine(row.slice(0, cut + 6), row.slice(cut + 7));
    }
    const code = await ended;
    if (signal.aborted || matched || code === 0 || code === 1 || code === 2) return;
  }
  if (os.name === "windows") return readEachMatch(word, paths, perFile, signal, onLine);
  throw new ApiFailure("conversation_search_failed", tr("conversations.couldnt_run_the_conversation_search_program"));
}

export async function conversationSearch(host: ExtHost, params: Params) {
  const query = str(params, "query").normalize("NFC").trim();
  if (query.length < MIN_QUERY) throw new ApiFailure("invalid_params", tr("conversations.enter_at_least_two_characters"));
  const sessionId = optStr(params, "session_id");
  const limit = Math.min(MAX_SESSIONS, Math.max(1, optNum(params, "limit") ?? DEFAULT_SESSIONS));
  const roots = projectsRoots().filter((root) => existsSync(root));
  let path: string | null = null;
  if (sessionId !== null) {
    path = (await transcriptPaths([sessionId])).get(sessionId) ?? null;
    if (path === null) throw new ApiFailure("session_not_found", tr("conversations.couldnt_find_this_sessions_conversation"));
  }
  const perSession = Math.min(HITS_IN_SESSION, Math.max(1, optNum(params, "hits") ?? (path === null ? HITS_PER_SESSION : HITS_IN_SESSION)));
  const panes = host.sessionPanes();
  const result = (session: ChatFound): ConversationResult => {
    const id = basename(session.path, ".jsonl");
    const root = roots.find((entry) => session.path.startsWith(entry + sep));
    return {
      ...session,
      session_id: id,
      project: root ? relative(root, dirname(session.path)) : basename(dirname(session.path)),
      title: session.title || id.slice(0, 8),
      pane_id: panes.get(id) ?? null,
    };
  };
  const indexed = await searchIndex.chats({ query, limit, perSession, path });
  if (indexed) return { type: "ext_conversation_search", query, results: indexed.sessions.map(result), total: indexed.total, cancelled: false, indexed: true, indexing: searchIndex.progress() };

  const scanned = { type: "ext_conversation_search", query, results: [] as ConversationResult[], total: 0, cancelled: false, indexed: false, indexing: searchIndex.progress() };
  const word = searchableWord(query);
  const paths = path === null ? roots : [path];
  if (paths.length === 0 || word.length === 0) return scanned;

  current?.abort();
  const controller = new AbortController();
  current = controller;
  const pattern = matchPattern(query);
  const found = new Map<string, { count: number; hits: ConversationHit[] }>();
  await eachMatch(word, paths, path === null ? LINES_PER_FILE : LINES_IN_SESSION, controller.signal, (file, line) => {
    if (file.includes(`${sep}subagents${sep}`)) return;
    const entry = conversationText(line);
    const text = entry && hitSnippet(entry.text, pattern);
    if (!entry || !text) return;
    const session = found.get(file) ?? { count: 0, hits: [] };
    session.count += 1;
    session.hits.push({ ...entry, text });
    if (session.hits.length > perSession * 2) session.hits = newest(session.hits, perSession);
    found.set(file, session);
  });
  const cancelled = controller.signal.aborted;
  if (current === controller) current = null;
  if (cancelled) return { ...scanned, cancelled };

  const sessions = [...found]
    .map(([file, session]) => ({ path: file, count: session.count, hits: newest(session.hits, perSession) }))
    .sort((a, b) => b.hits[0]!.at.localeCompare(a.hits[0]!.at));
  const results = await Promise.all(
    sessions.slice(0, limit).map(async (session) => {
      const about = await describeSession(session.path);
      return result({ ...session, title: about.title || about.firstPrompt, cwd: about.cwd, last_at: session.hits[0]!.at });
    }),
  );
  return { ...scanned, results, total: sessions.length };
}

function newest(hits: ConversationHit[], count: number): ConversationHit[] {
  return [...hits].sort((a, b) => b.at.localeCompare(a.at)).slice(0, count);
}
