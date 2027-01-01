import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hitSnippet, matchPattern, searchableWord, type ConversationHit } from "./conversation-text.js";
import type { ChatAnswer, ChatFound, ChatQuery } from "./searcher.js";

const BUSY_MS = 2000;
const KEPT = 2;
const MOST_READ = 20_000;

type Json = Record<string, any>;
type Row = { session: string; at: number; who: string | null; data: string };

interface Shape {
  found: string;
  spoken: string;
  session: string;
  hit(row: Row): ConversationHit | null;
}

export interface TalkStore {
  agent: string;
  readOnly?: true;
  file(): string;
  shape(tables: Set<string>): Shape;
}

const dataHome = () => process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");

function said(row: Row, who: ConversationHit["who"], text: unknown): ConversationHit | null {
  return typeof text === "string" && text.trim() ? { at: new Date(row.at).toISOString(), who, text } : null;
}

const speaker = (role: string | null) => (role === "user" ? "user" : "claude");

const inList = (column: string, list: string) => `exists (select 1 from json_each(${column}, '${list}') each where each.type = 'object' and json_extract(each.value, '$.text') like ?1 escape '\\')`;
const inText = (column: string, ...paths: string[]) => paths.map((path) => `json_extract(${column}, '${path}') like ?1 escape '\\'`).join(" or ");
const holding = (column: string, test: string) => `${column} like ?1 escape '\\' and case when json_valid(${column}) then ${test} else 0 end`;

const PARTS: Shape = {
  found: `select p.session_id session, p.time_created at, json_extract(m.data, '$.role') who, p.data data from part p join message m on m.id = p.message_id where ${holding("p.data", inText("p.data", "$.text", "$.state.output", "$.state.error"))}`,
  spoken: "select p.session_id session, p.time_created at, json_extract(m.data, '$.role') who, p.data data from part p join message m on m.id = p.message_id where p.session_id = ? order by m.time_created desc, p.id desc limit ?",
  session: "select title, directory cwd, parent_id parent from session where id = ?",
  hit(row) {
    const part = JSON.parse(row.data) as Json;
    if (part.type === "text") return said(row, row.who === "user" && part.synthetic ? "notice" : speaker(row.who), part.text);
    return part.type === "tool" ? said(row, "tool", part.state?.output ?? part.state?.error) : null;
  },
};

const MESSAGE_ROWS = "select session_id session, time_created at, type who, data, seq place, -1 part from session_message";
const PART_ROWS = "select p.session_id session, p.time_created at, 'part' who, p.data data, m.seq place, p.ordinal part from session_part p join session_message m on m.id = p.message_id";

function contentText(content: unknown): string {
  return (Array.isArray(content) ? (content as Json[]) : []).map((part) => (part.type === "text" ? part.text : "")).filter(Boolean).join("\n");
}

const MESSAGES: Shape = {
  found: `${MESSAGE_ROWS} where ${holding("data", `${inText("data", "$.text")} or ${inList("data", "$.content")}`)} union all ${PART_ROWS} where ${holding("p.data", `${inText("p.data", "$.text")} or ${inList("p.data", "$.state.content")}`)}`,
  spoken: `select * from (${MESSAGE_ROWS} where session_id = ?1 union all ${PART_ROWS} where p.session_id = ?1) order by place desc, part desc limit ?2`,
  session: "select title, directory cwd, parent_id parent from session_v2 where id = ?",
  hit(row) {
    const data = JSON.parse(row.data) as Json;
    if (row.who === "part") {
      if (data.type === "text") return said(row, "claude", data.text);
      return data.type === "tool" ? said(row, "tool", contentText(data.state?.content)) : null;
    }
    if (row.who === "assistant") return said(row, "claude", contentText(data.content));
    return row.who === "user" || row.who === "synthetic" ? said(row, row.who === "user" ? "user" : "notice", data.text) : null;
  },
};

const HERMES_WHO: Record<string, ConversationHit["who"]> = { user: "user", assistant: "claude", tool: "tool" };
const HERMES: Shape = {
  found: "select distinct session_id session, timestamp * 1000 at, role who, content data from messages where content like ?1 escape '\\'",
  spoken: "select session_id session, timestamp * 1000 at, role who, content data from messages where session_id = ? and content is not null and (active = 1 or compacted = 1) order by id desc limit ?",
  session: "select title, cwd, null parent from sessions where id = ?",
  hit: (row) => (HERMES_WHO[row.who ?? ""] ? said(row, HERMES_WHO[row.who!]!, row.data) : null),
};

const MASTRA_ROWS = "select thread_id session, cast(round((julianday(createdAt) - 2440587.5) * 86400000) as integer) at, role who, content data from mastra_messages";
const MASTRA: Shape = {
  found: `${MASTRA_ROWS} where ${holding("content", `${inText("content", "$.content")} or ${inList("content", "$.parts")}`)}`,
  spoken: `${MASTRA_ROWS} where thread_id = ? order by createdAt desc limit ?`,
  session: "select title, null cwd, null parent from mastra_threads where id = ?",
  hit(row) {
    if (row.who !== "user" && row.who !== "assistant") return null;
    const content = JSON.parse(row.data) as Json;
    return said(row, speaker(row.who), contentText(content.parts) || content.content);
  },
};

function mastraFile(): string {
  const folder = { darwin: join(homedir(), "Library", "Application Support"), win32: process.env.APPDATA || join(homedir(), "AppData", "Roaming") }[process.platform as string] ?? dataHome();
  return process.env.MASTRA_DB_PATH || join(process.env.MASTRA_APP_DATA_DIR || join(folder, "mastracode"), "mastra.db");
}

const byTables = (tables: Set<string>) => (tables.has("session_v2") ? MESSAGES : PARTS);

export const TALK_STORES: TalkStore[] = [
  { agent: "opencode", file: () => resolve(dataHome(), "opencode", process.env.OPENCODE_DB || "opencode.db"), shape: byTables },
  { agent: "kilo", file: () => resolve(dataHome(), "kilo", process.env.KILO_DB || "kilo.db"), shape: byTables },
  { agent: "hermes", file: () => join(process.env.HERMES_HOME || join(homedir(), ".hermes"), "state.db"), shape: () => HERMES },
  { agent: "mastracode", readOnly: true, file: mastraFile, shape: () => MASTRA },
];

function hitOf(shape: Shape, row: unknown): ConversationHit | null {
  try {
    return shape.hit(row as Row);
  } catch {
    return null;
  }
}

function best(hits: ConversationHit[], count: number): ConversationHit[] {
  return [...hits].sort((a, b) => Number(a.who === "tool") - Number(b.who === "tool") || b.at.localeCompare(a.at)).slice(0, count);
}

export function keptStores(): TalkStore[] {
  return TALK_STORES.filter((store) => existsSync(store.file()));
}

function withStore<T>(store: TalkStore, work: (db: DatabaseSync, shape: Shape) => T): T {
  const db = new DatabaseSync(store.file(), { readOnly: true, timeout: BUSY_MS });
  try {
    const tables = (db.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map(({ name }) => name);
    return work(db, store.shape(new Set(tables)));
  } finally {
    db.close();
  }
}

export function searchStore(store: TalkStore, { query, limit, perSession }: ChatQuery): ChatAnswer {
  const word = searchableWord(query);
  const pattern = matchPattern(query);
  return withStore(store, (db, shape) => {
    const found = new Map<string, { count: number; last: string; hits: ConversationHit[] }>();
    for (const row of db.prepare(shape.found).iterate(`%${word.replace(/[\\%_]/g, "\\$&")}%`) as Iterable<unknown>) {
      const entry = hitOf(shape, row);
      const text = entry && hitSnippet(entry.text, pattern);
      if (!entry || !text) continue;
      const { session } = row as Row;
      const talk = found.get(session) ?? { count: 0, last: "", hits: [] };
      found.set(session, talk);
      if (talk.hits.some((hit) => hit.at === entry.at && hit.text === text)) continue;
      talk.count += 1;
      if (entry.at > talk.last) talk.last = entry.at;
      talk.hits.push({ ...entry, text });
      if (talk.hits.length > perSession * KEPT) talk.hits = best(talk.hits, perSession);
    }
    const about = db.prepare(shape.session);
    const sessions = [...found].flatMap(([id, { count, last, hits }]): ChatFound[] => {
      const known = about.get(id) as { title: string | null; cwd: string | null; parent: string | null } | undefined;
      if (!known || known.parent !== null) return [];
      return [{ agent: store.agent, id, path: store.file(), title: known.title ?? "", cwd: known.cwd || null, last_at: last, count, hits: best(hits, perSession) }];
    });
    sessions.sort((a, b) => b.last_at.localeCompare(a.last_at));
    return { total: sessions.length, sessions: sessions.slice(0, limit) };
  });
}

export function spokenInStore(store: TalkStore, id: string): ConversationHit[] {
  return withStore(store, (db, shape) => (db.prepare(shape.spoken).all(id, MOST_READ) as unknown as Row[]).reverse().flatMap((row) => hitOf(shape, row) ?? []));
}
