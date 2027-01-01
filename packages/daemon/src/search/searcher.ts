import { closeSync, openSync, readSync, statSync } from "node:fs";
import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { hitSnippet, matchPattern, type ConversationHit } from "./conversation-text.js";
import { expression, inodeOf, openToRead } from "./index-file.js";
import { CHAT, MESSAGES_PER_FILE } from "./store.js";
import { formatOf, type TalkAbout, type TalkFormat } from "./talk-formats.js";

const SPARE_HITS = 5;
const SPOKEN_WITHIN = 200;
const HEAD_BYTES = 1024;
const TOOL_ANSWER = /"tool_use_id"|_call_output"|"toolResult"|"tool_result"|"tool\.result"|"role":"tool"/;

export interface ChatQuery {
  query: string;
  limit: number;
  perSession: number;
  path: string | null;
}

export interface ChatFound {
  agent: string;
  id: string;
  path: string;
  title: string;
  cwd: string | null;
  last_at: string;
  count: number;
  hits: ConversationHit[];
}

interface Place {
  at: string;
  start: number;
  length: number;
}

export interface ChatAnswer {
  total: number;
  sessions: ChatFound[];
}

export class Searcher {
  private db: DatabaseSync | null = null;
  private inode: number | null = null;
  private readonly talkIds = new Map<string, string>();

  constructor(private readonly path: string) {}

  private index(): DatabaseSync | null {
    const inode = inodeOf(this.path);
    if (this.db && inode === this.inode) return this.db;
    this.close();
    if (inode === null) return null;
    this.db = openToRead(this.path);
    this.inode = inode;
    return this.db;
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }

  private talkId(path: string, format: TalkFormat): string {
    const known = format.agent === "claude" ? basename(path, ".jsonl") : this.talkIds.get(path);
    if (known) return known;
    try {
      const { id } = format.about(path) as TalkAbout;
      this.talkIds.set(path, id);
      return id;
    } catch {
      return basename(path);
    }
  }

  private ids(db: DatabaseSync, query: string, from = 0, to = Number.MAX_SAFE_INTEGER): number[] {
    const part = expression(db, "chat", query);
    if (part === null) return [];
    const statement = db.prepare("select rowid from chat where chat match ? and rowid >= ? and rowid < ? order by rowid");
    statement.setReturnArrays(true);
    return (statement.all(part, from, to) as unknown as [number][]).map(([id]) => id);
  }

  chats({ query, limit, perSession, path }: ChatQuery): ChatAnswer | null {
    const db = this.index();
    if (!db) return null;
    let range: [number, number] | [] = [];
    if (path !== null) {
      const file = db.prepare("select id, size, mtime from file where path = ? and kind = ?").get(path, CHAT) as { id: number; size: number; mtime: number } | undefined;
      const now = statSync(path, { throwIfNoEntry: false });
      if (!file || !now || file.size !== now.size || file.mtime !== now.mtimeMs) return null;
      range = [file.id * MESSAGES_PER_FILE, (file.id + 1) * MESSAGES_PER_FILE];
    }
    const files = new Map<number, number[]>();
    for (const id of this.ids(db, query, ...range)) {
      const file = Math.floor(id / MESSAGES_PER_FILE);
      const ids = files.get(file);
      if (ids) ids.push(id);
      else files.set(file, [id]);
    }
    const message = db.prepare("select at, start, length from message where id = ?");
    const place = (id: number) => message.get(id) as unknown as Place | undefined;
    const about = db.prepare("select path, title, cwd from file where id = ?");
    const pattern = matchPattern(query);
    const sessions = [...files]
      .map(([file, ids]) => ({ file, ids, last_at: place(ids.at(-1)!)?.at ?? "" }))
      .sort((a, b) => b.last_at.localeCompare(a.last_at))
      .slice(0, limit)
      .flatMap(({ file, ids, last_at }) => {
        const known = about.get(file) as { path: string; title: string; cwd: string | null } | undefined;
        if (!known) return [];
        const places = ids.slice(-SPOKEN_WITHIN).reverse().flatMap((id) => place(id) ?? []);
        const format = formatOf(known.path);
        if (!format) return [];
        return [{ ...known, agent: format.agent, id: this.talkId(known.path, format), last_at, count: ids.length, hits: hitsIn(known.path, places, pattern, perSession, path === null) }];
      });
    return { total: files.size, sessions };
  }
}

function spokenFirst(handle: number, places: Place[], count: number): Place[] {
  const spoken: Place[] = [];
  const tools: Place[] = [];
  const head = Buffer.alloc(HEAD_BYTES);
  for (const place of places) {
    if (spoken.length >= count) break;
    const read = readSync(handle, head, 0, Math.min(HEAD_BYTES, place.length), place.start);
    (TOOL_ANSWER.test(head.toString("utf8", 0, read)) ? tools : spoken).push(place);
  }
  return [...spoken, ...tools.slice(0, count)];
}

function wholeHits(read: () => ConversationHit[] | null, places: Place[]): ConversationHit[] | null {
  try {
    const messages = read();
    return messages && places.flatMap(({ at, start }) => (messages[start] ? [{ ...messages[start], at }] : []));
  } catch {
    return [];
  }
}

function hitsIn(path: string, places: Place[], pattern: RegExp, count: number, spoken: boolean): ConversationHit[] {
  const format = formatOf(path);
  const hits: ConversationHit[] = [];
  const add = (entry: ConversationHit | null) => {
    const text = entry && hitSnippet(entry.text, pattern);
    if (entry && text && !hits.some((hit) => hit.at === entry.at && hit.text === text)) hits.push({ ...entry, text });
  };
  const whole = format?.whole ? wholeHits(() => format.whole!(path), places) : null;
  if (whole) {
    whole.forEach(add);
    return sorted(hits, spoken).slice(0, count);
  }
  let handle: number;
  try {
    handle = openSync(path, "r");
  } catch {
    return hits;
  }
  try {
    for (const { at, start, length } of spoken ? spokenFirst(handle, places, count + SPARE_HITS) : places.slice(0, count + SPARE_HITS)) {
      if (hits.length >= count) break;
      const bytes = Buffer.alloc(length);
      const entry = format?.line(bytes.toString("utf8", 0, readSync(handle, bytes, 0, length, start)));
      if (entry) add({ ...entry, at });
    }
  } finally {
    closeSync(handle);
  }
  return sorted(hits, spoken);
}

function sorted(hits: ConversationHit[], spoken: boolean): ConversationHit[] {
  return hits.sort((a, b) => (spoken ? Number(a.who === "tool") - Number(b.who === "tool") : 0) || b.at.localeCompare(a.at));
}
