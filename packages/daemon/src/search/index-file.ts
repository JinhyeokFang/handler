import { chmodSync, closeSync, mkdirSync, openSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const BUSY_MS = 10_000;
const DAMAGED = new Set([11, 26]);
const FULL = 13;
const FILE_TABLE = `
create table if not exists file(id integer primary key autoincrement, kind integer not null, path text not null unique, ino integer not null, size integer not null, mtime real not null, read integer not null, tail text not null, messages integer not null, title text not null, cwd text);
create table if not exists state(name text primary key, value integer not null) without rowid;
`;

function sqliteCode(error: unknown): number | null {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === "number" ? code & 0xff : null;
}

export function isDamaged(error: unknown): boolean {
  return DAMAGED.has(sqliteCode(error) ?? 0);
}

export function isDiskFull(error: unknown): boolean {
  return sqliteCode(error) === FULL || (error as NodeJS.ErrnoException | null)?.code === "ENOSPC";
}

export function removeIndex(path: string): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
}

export function removeOldIndexes(path: string): void {
  const kept = basename(path);
  const series = kept.replace(/\d+\.db$/, "");
  for (const name of readdirSync(dirname(path))) {
    if (name.startsWith(series) && /^\d+\.db/.test(name.slice(series.length)) && !name.startsWith(kept)) rmSync(join(dirname(path), name), { force: true });
  }
}

export function setState(db: DatabaseSync, name: string, value: number): void {
  db.prepare("insert into state(name, value) values(?, ?) on conflict(name) do update set value = excluded.value").run(name, value);
}

export function stateOf(db: DatabaseSync, name: string): number {
  return (db.prepare("select value from state where name = ?").get(name) as { value: number } | undefined)?.value ?? 0;
}

export function openToWrite(path: string, shape: (db: DatabaseSync) => void): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, "a", 0o600));
  chmodSync(path, 0o600);
  const db = new DatabaseSync(path, { timeout: BUSY_MS });
  try {
    db.exec("pragma journal_mode=wal; pragma synchronous=normal; pragma cache_size=-32768; pragma journal_size_limit=67108864;");
    db.exec(FILE_TABLE);
    shape(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openToRead(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { timeout: BUSY_MS });
  db.exec("pragma query_only=1; pragma cache_size=-16384;");
  return db;
}

export function inodeOf(path: string): number | null {
  return statSync(path, { throwIfNoEntry: false })?.ino ?? null;
}

export function quoted(text: string): string {
  return `"${text.replaceAll('"', '""')}"`;
}

export function expression(db: DatabaseSync, table: string, word: string): string | null {
  if ([...word].length >= 3) return quoted(word);
  const low = word.toLowerCase();
  const terms = db.prepare(`select term from ${table}_terms where term >= ? and term < ?`).all(low, `${low}\u{10FFFF}`) as { term: string }[];
  return terms.length > 0 ? `(${terms.map(({ term }) => quoted(term)).join(" OR ")})` : null;
}
