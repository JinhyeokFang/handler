import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { eventsOf, insightsOf, statOf, type UsageEvent } from "./insight-rules.js";

const DAYS = 7;

interface TranscriptFile {
  path: string;
  sessionId: string;
  born: number;
  size: number;
}

interface FileState {
  offset: number;
  seen: Set<string>;
  events: UsageEvent[];
  title: string | null;
  customTitle: string | null;
}

const states = new Map<string, FileState>();

async function transcripts(since: number): Promise<TranscriptFile[]> {
  const root = join(homedir(), ".claude", "projects");
  const out: TranscriptFile[] = [];
  const add = async (path: string, sessionId: string) => {
    const info = await stat(path).catch(() => null);
    if (info && info.mtimeMs >= since) out.push({ path, sessionId, born: info.birthtimeMs, size: info.size });
  };
  for (const project of await readdir(root).catch(() => [] as string[])) {
    for (const name of await readdir(join(root, project)).catch(() => [] as string[])) {
      if (name.endsWith(".jsonl")) {
        await add(join(root, project, name), name.slice(0, -".jsonl".length));
        continue;
      }
      const sub = join(root, project, name, "subagents");
      for (const file of await readdir(sub).catch(() => [] as string[])) if (file.endsWith(".jsonl")) await add(join(sub, file), name);
    }
  }
  return out.sort((a, b) => a.born - b.born);
}

function readTitle(state: FileState, line: string): void {
  if (!line.includes('"type":"ai-title"') && !line.includes('"type":"custom-title"')) return;
  try {
    const entry = JSON.parse(line) as { type?: string; aiTitle?: string; customTitle?: string };
    if (entry.type === "ai-title" && entry.aiTitle) state.title = entry.aiTitle;
    if (entry.type === "custom-title" && entry.customTitle) state.customTitle = entry.customTitle;
  } catch {
    return;
  }
}

async function readFileEvents(file: TranscriptFile, since: number): Promise<FileState> {
  let state = states.get(file.path);
  if (!state || file.size < state.offset) {
    state = { offset: 0, seen: new Set(), events: [], title: null, customTitle: null };
    states.set(file.path, state);
  }
  if (file.size > state.offset) {
    const parts: Buffer[] = [];
    for await (const chunk of createReadStream(file.path, { start: state.offset, end: file.size - 1, highWaterMark: 1 << 18 }) as AsyncIterable<Buffer>) {
      let start = 0;
      for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
        parts.push(chunk.subarray(start, end));
        const line = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
        parts.length = 0;
        start = end + 1;
        state.offset += line.length + 1;
        const text = line.toString("utf8");
        readTitle(state, text);
        for (const event of eventsOf(text, state.seen)) if (event.at >= since) state.events.push(event);
      }
      if (start < chunk.length) parts.push(chunk.subarray(start));
    }
  }
  return state;
}

async function compute() {
  const since = Date.now() - DAYS * 86400_000;
  const files = await transcripts(since);
  const present = new Set(files.map((file) => file.path));
  for (const path of states.keys()) if (!present.has(path)) states.delete(path);
  const sessions = new Map<string, UsageEvent[]>();
  const titles = new Map<string, string>();
  const seen = new Set<string>();
  for (const file of files) {
    const state = await readFileEvents(file, since).catch(() => null);
    if (!state) continue;
    const title = state.customTitle ?? state.title;
    if (title) titles.set(file.sessionId, title);
    const list = sessions.get(file.sessionId) ?? [];
    for (const event of state.events) {
      if (event.at < since) continue;
      const key = event.k === "resp" ? event.key : event.id;
      if (key) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      list.push(event);
    }
    sessions.set(file.sessionId, list);
  }
  const stats = [...sessions].map(([id, events]) => statOf(id, events.sort((a, b) => a.at - b.at)));
  return {
    type: "ext_usage_insights",
    since_ms: since,
    sessions: stats.filter((item) => item.responses > 0).length,
    insights: insightsOf(stats).map((insight) => ({
      ...insight,
      examples: insight.examples.map((example) => ({ ...example, title: titles.get(example.session_id) ?? null })),
    })),
  };
}

let running: ReturnType<typeof compute> | null = null;

export async function usageInsights() {
  running ??= compute().finally(() => {
    running = null;
  });
  return await running;
}
