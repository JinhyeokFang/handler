import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ConversationHit } from "./conversation-text.js";
import { FileIndexer, indexable, type FileRow, type Found, type IndexerMessage } from "./file-indexer.js";
import { CHAT, CHATS_READY, MESSAGES_PER_FILE, shapeChats } from "./store.js";
import { formatAt, formatOf, talkRoots } from "./talk-formats.js";

const CHUNK_BYTES = 4 * 1024 * 1024;
const TAIL_BYTES = 512;
const COMMIT_LETTERS = 8_000_000;
const GATHER_MS = 1000;
const HURRY_GATHER_MS = 20;

function digest(bytes: Buffer): string {
  return createHash("sha1").update(bytes).digest("hex");
}

function readAt(handle: number, start: number, length: number): Buffer {
  const bytes = Buffer.alloc(length);
  return bytes.subarray(0, readSync(handle, bytes, 0, length, start));
}

function tailOf(handle: number, end: number): string {
  const length = Math.min(end, TAIL_BYTES);
  return digest(readAt(handle, end - length, length));
}

function* linesOf(handle: number, from: number, to: number): Generator<{ start: number; bytes: Buffer; ended: boolean }> {
  let at = from;
  let rest: Buffer[] = [];
  let start = from;
  while (at < to) {
    const chunk = readAt(handle, at, Math.min(CHUNK_BYTES, to - at));
    if (chunk.length === 0) break;
    let cut = 0;
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, cut)) {
      const piece = chunk.subarray(cut, end);
      yield { start, bytes: rest.length > 0 ? Buffer.concat([...rest, piece]) : piece, ended: true };
      rest = [];
      cut = end + 1;
      start = at + cut;
    }
    if (cut < chunk.length) rest.push(chunk.subarray(cut));
    at += chunk.length;
  }
  if (rest.length > 0) yield { start, bytes: Buffer.concat(rest), ended: false };
}

export class Indexer extends FileIndexer {
  private hurryUntil = 0;

  constructor(path: string, report: (message: IndexerMessage) => void, built?: () => void) {
    super(path, shapeChats, CHATS_READY, report, built);
  }

  protected roots(): string[] {
    return talkRoots();
  }

  protected enters(path: string): boolean {
    return formatAt(path)?.enters?.(path) !== false;
  }

  protected find(path: string): Found | null {
    const info = formatOf(path) ? statSync(path, { throwIfNoEntry: false }) : undefined;
    return info?.isFile() ? { kind: CHAT, path, size: info.size, mtime: info.mtimeMs, ino: info.ino } : null;
  }

  protected changed(root: string, name: string): { path: string; wait: number } | null {
    const path = join(root, name);
    return formatOf(path) ? { path, wait: Date.now() < this.hurryUntil ? HURRY_GATHER_MS : GATHER_MS } : null;
  }

  protected dropRows(row: FileRow): void {
    const range = [row.id * MESSAGES_PER_FILE, (row.id + 1) * MESSAGES_PER_FILE] as const;
    this.sql("delete from chat where rowid >= ? and rowid < ?").run(...range);
    this.sql("delete from message where id >= ? and id < ?").run(...range);
  }

  hurry(ms: number): void {
    this.hurryUntil = Math.max(this.hurryUntil, Date.now() + ms);
    this.gather();
  }

  protected async read(found: Found): Promise<void> {
    const format = formatOf(found.path)!;
    const about = await format.about(found.path);
    const whole = about.hidden ? [] : (format.whole?.(found.path) ?? null);
    const handle = openSync(found.path, "r");
    try {
      const { size, mtimeMs, ino } = fstatSync(handle);
      this.begin();
      let row = this.row(found.path);
      if (row && row.ino === ino && row.size === size && row.mtime === mtimeMs) return;
      const grown = !whole && row && row.ino === ino && size >= row.read && (size > row.size || row.mtime === 0) && row.tail === tailOf(handle, row.read);
      if (row && !grown) {
        this.forget(row);
        row = null;
      }
      row ??= this.create({ ...found, ino });
      const last = new Date(mtimeMs).toISOString();
      const add = (entry: ConversationHit, start: number, length: number) => {
        const id = row!.id * MESSAGES_PER_FILE + row!.messages++;
        this.sql("insert into message(id, at, start, length) values(?, ?, ?, ?)").run(id, entry.at || last, start, length);
        this.sql("insert into chat(rowid, text) values(?, ?)").run(id, indexable(entry.text));
        this.letters += entry.text.length;
      };
      const save = (read: number, done: boolean) => {
        row!.read = read;
        row!.tail = tailOf(handle, read);
        this.sql("update file set size = ?, mtime = ?, read = ?, tail = ?, messages = ?, title = ?, cwd = ? where id = ?").run(done ? size : read, done ? mtimeMs : 0, read, row!.tail, row!.messages, about.title, about.cwd, row!.id);
      };
      if (whole) {
        whole.forEach((entry, at) => add(entry, at, 0));
        return save(size, true);
      }
      let read = row.read;
      for (const { start, bytes, ended } of linesOf(handle, row.read, size)) {
        const line = bytes.toString("utf8");
        const entry = format.line(line);
        if (!ended && !entry) break;
        if (entry) add(entry, start, bytes.length);
        read = start + bytes.length + (ended ? 1 : 0);
        if (this.letters < COMMIT_LETTERS) continue;
        save(read, false);
        this.commit();
        this.begin();
        const now = this.row(found.path);
        if (now?.id !== row.id || now.read !== read) return;
      }
      save(read, true);
    } finally {
      closeSync(handle);
    }
  }
}
