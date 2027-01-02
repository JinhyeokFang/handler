import { existsSync, statfsSync, watch, type FSWatcher } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { inodeOf, isDamaged, isDiskFull, openToWrite, removeIndex, removeOldIndexes, setState, stateOf } from "./index-file.js";

const COMMIT_LETTERS = 8_000_000;
const COMMIT_MS = 1000;
const QUIET_BYTES = 32 * 1024 * 1024;
const FREE_TO_BUILD = 5 * 1024 ** 3;
const FREE_TO_KEEP = 1024 ** 3;
const RESCAN_MS = 5 * 60_000;
const RESCAN_SOON_MS = 1000;
const RETRY_MS = 2000;
const LONGEST_RETRY = 7;
const REPAIR_LIMIT = 3;
const REPORT_MS = 500;
const SCAN_WAIT_MS = 200;
const PADDING = "\n\n";

export type IndexerMessage = { state: "building"; percent: number } | { state: "ready" } | { state: "off"; reason: string };

export interface Found {
  kind: number;
  path: string;
  size: number;
  mtime: number;
  ino: number;
}

export interface FileRow {
  id: number;
  kind: number;
  path: string;
  ino: number;
  size: number;
  mtime: number;
  read: number;
  tail: string;
  messages: number;
}

class Replaced extends Error {}

class Damaged extends Error {}

export function indexable(text: string): string {
  return text.replaceAll("\0", " ") + PADDING;
}

function firstMissing(path: string): string {
  let next = path;
  while (!existsSync(dirname(next))) next = dirname(next);
  return next;
}

export abstract class FileIndexer {
  private db: DatabaseSync;
  private inode: number | null;
  private readonly statements = new Map<string, StatementSync>();
  private readonly dirty = new Set<string>();
  private readonly watched = new Map<string, FSWatcher>();
  private readonly awaited = new Map<string, string>();
  private readonly parents = new Map<string, { ino: number; watcher: FSWatcher }>();
  private open = false;
  private openedAt = 0;
  protected letters = 0;
  private timer: NodeJS.Timeout | null = null;
  private timerAt = 0;
  private resting = false;
  private rescan: NodeJS.Timeout | null = null;
  private work: Promise<void> = Promise.resolve();
  private wantsScan = false;
  private repairs = 0;
  private failures = 0;
  private stopped = false;

  constructor(
    private readonly path: string,
    private readonly shape: (db: DatabaseSync) => void,
    private readonly ready: string,
    private readonly report: (message: IndexerMessage) => void,
    private readonly built: () => void = () => undefined,
  ) {
    this.db = this.openIndex();
    this.inode = inodeOf(path);
    removeOldIndexes(path);
  }

  private openIndex(): DatabaseSync {
    try {
      return openToWrite(this.path, this.shape);
    } catch (error) {
      if (!isDamaged(error)) throw error;
      console.error(`search index: damaged, building again (${(error as Error).message})`);
      removeIndex(this.path);
      return openToWrite(this.path, this.shape);
    }
  }

  private reopen(remove: boolean): void {
    this.statements.clear();
    this.open = false;
    try {
      this.db.close();
    } catch (error) {
      console.error(`search index: ${(error as Error).message}`);
    }
    if (remove) removeIndex(this.path);
    this.db = this.openIndex();
    this.inode = inodeOf(this.path);
  }

  protected sql(text: string): StatementSync {
    const known = this.statements.get(text);
    if (known) return known;
    const made = this.db.prepare(text);
    this.statements.set(text, made);
    return made;
  }

  protected begin(): void {
    if (this.open) return;
    if (inodeOf(this.path) !== this.inode) throw new Replaced("the index file was replaced");
    this.db.exec("begin immediate");
    this.open = true;
    this.openedAt = Date.now();
    this.letters = 0;
  }

  protected commit(): void {
    if (!this.open) return;
    this.db.exec("commit");
    this.open = false;
  }

  private rollback(): void {
    if (!this.open) return;
    this.open = false;
    try {
      this.db.exec("rollback");
    } catch (error) {
      console.error(`search index: ${(error as Error).message}`);
    }
  }

  protected row(path: string): FileRow | null {
    return (this.sql("select id, kind, path, ino, size, mtime, read, tail, messages from file where path = ?").get(path) as unknown as FileRow | undefined) ?? null;
  }

  protected abstract find(path: string): Found | null;
  protected abstract roots(): Promise<string[]> | string[];
  protected abstract enters(path: string): boolean;
  protected abstract changed(root: string, name: string): { path: string; wait: number } | null;
  protected abstract read(found: Found): Promise<void> | void;
  protected abstract dropRows(row: FileRow): void;

  protected gone(_path: string): boolean {
    return false;
  }

  protected forget(row: FileRow): void {
    this.dropRows(row);
    this.sql("delete from file where id = ?").run(row.id);
  }

  private markReady(): void {
    if (stateOf(this.db, this.ready) === 1) return;
    this.begin();
    setState(this.db, this.ready, 1);
    this.commit();
  }

  protected create(found: Found): FileRow {
    const { lastInsertRowid } = this.sql("insert into file(kind, path, ino, size, mtime, read, tail, messages, title, cwd) values(?, ?, ?, 0, 0, 0, '', 0, '', null)").run(found.kind, found.path, found.ino);
    return { ...found, id: Number(lastInsertRowid), size: 0, mtime: 0, read: 0, tail: "", messages: 0 };
  }

  private async list(): Promise<Found[]> {
    const roots = await this.roots();
    for (const [root, watcher] of [...this.watched]) {
      if (roots.includes(root)) continue;
      watcher.close();
      this.watched.delete(root);
    }
    for (const root of [...this.awaited.keys()]) if (!roots.includes(root)) this.awaited.delete(root);
    const found = new Map<string, Found>();
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (this.enters(path)) await walk(path);
        } else if (entry.isFile() && !found.has(path)) {
          const file = this.find(path);
          if (file) found.set(path, file);
        }
      }
    };
    for (const root of roots) {
      this.watch(root);
      await walk(root);
    }
    this.dropParents();
    return [...found.values()];
  }

  private watch(root: string): void {
    if (!existsSync(root)) {
      this.watched.get(root)?.close();
      this.watched.delete(root);
      return this.waitFor(root);
    }
    if (this.watched.has(root)) return;
    const watcher = watch(root, { recursive: true }, (_event, name) => {
      const change = name === null ? null : this.changed(root, name);
      if (name === null) this.wantsScan = true;
      else if (change) this.dirty.add(change.path);
      else return;
      this.schedule(change?.wait ?? SCAN_WAIT_MS);
    });
    watcher.on("error", (error) => {
      console.error(`search index: ${error.message}`);
      watcher.close();
      this.watched.delete(root);
    });
    this.watched.set(root, watcher);
  }

  private waitFor(root: string): void {
    this.awaited.delete(root);
    if (this.stopped) return;
    if (existsSync(root)) return this.scanSoon();
    const next = firstMissing(root);
    const parent = dirname(next);
    this.awaited.set(root, parent);
    this.watchParent(parent);
    if (existsSync(next)) this.waitFor(root);
  }

  private watchParent(parent: string): void {
    const ino = inodeOf(parent);
    const known = this.parents.get(parent);
    if (ino === null || known?.ino === ino) return;
    known?.watcher.close();
    const watcher = watch(parent, () => {
      for (const [root, waited] of [...this.awaited]) if (waited === parent && (existsSync(root) || dirname(firstMissing(root)) !== parent)) this.waitFor(root);
    });
    watcher.on("error", (error) => {
      console.error(`search index: ${error.message}`);
      watcher.close();
      if (this.parents.get(parent)?.watcher === watcher) this.parents.delete(parent);
    });
    this.parents.set(parent, { ino, watcher });
  }

  private dropParents(): void {
    const used = new Set(this.awaited.values());
    for (const [parent, { watcher }] of [...this.parents]) {
      if (used.has(parent)) continue;
      watcher.close();
      this.parents.delete(parent);
    }
  }

  private schedule(delay: number, rest = false): void {
    const at = Date.now() + delay;
    if (this.timer && (this.resting || this.timerAt <= at)) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerAt = at;
    this.resting = rest;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.work = this.work.then(() => this.pass());
    }, delay);
  }

  protected gather(): void {
    if (!this.stopped && this.dirty.size > 0) this.schedule(0);
  }

  protected scanSoon(): void {
    this.wantsScan = true;
    this.schedule(0);
  }

  private async add(found: Found): Promise<void> {
    try {
      await this.read(found);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT") this.dirty.add(found.path);
      else if (code !== "EACCES" && code !== "EPERM") throw error;
    }
    if (this.letters >= COMMIT_LETTERS || Date.now() - this.openedAt > COMMIT_MS) this.commit();
    await new Promise((resolve) => setImmediate(resolve));
  }

  private async drain(): Promise<void> {
    const paths = [...this.dirty];
    this.dirty.clear();
    for (const path of paths) {
      const found = this.find(path);
      if (found) {
        await this.add(found);
        continue;
      }
      const row = this.row(path);
      if (row) {
        this.begin();
        this.forget(row);
      } else if (this.gone(path)) this.wantsScan = true;
    }
    this.commit();
  }

  private async scan(): Promise<void> {
    const files = await this.list();
    const rows = new Map((this.sql("select id, kind, path, ino, size, mtime, read, tail, messages from file").all() as unknown as FileRow[]).map((row) => [row.path, row]));
    const here = new Set(files.map((file) => file.path));
    for (const row of rows.values()) {
      if (here.has(row.path)) continue;
      this.begin();
      this.forget(row);
    }
    this.commit();
    const todo = files
      .flatMap((file) => {
        const row = rows.get(file.path);
        if (row && row.ino === file.ino && row.size === file.size && row.mtime === file.mtime) return [];
        return [{ file, bytes: Math.max(0, file.size - (row?.read ?? 0)) }];
      })
      .sort((a, b) => b.file.kind - a.file.kind || b.file.mtime - a.file.mtime);
    const total = todo.reduce((sum, { bytes }) => sum + bytes, 0);
    let done = 0;
    let reported = 0;
    for (const { file, bytes } of todo) {
      if (total > QUIET_BYTES && Date.now() - reported > REPORT_MS) {
        reported = Date.now();
        this.report({ state: "building", percent: Math.min(99, Math.floor((done / total) * 100)) });
      }
      await this.add(file);
      done += bytes;
      if (this.dirty.size > 0) await this.drain();
    }
    this.commit();
    this.markReady();
    this.report({ state: "ready" });
    if (total > QUIET_BYTES) this.built();
  }

  private async pass(): Promise<void> {
    if (this.stopped) return;
    try {
      if (this.wantsScan) {
        this.wantsScan = false;
        await this.scan();
      }
      await this.drain();
      this.failures = 0;
      if (this.wantsScan) this.schedule(RESCAN_SOON_MS);
    } catch (error) {
      if (!this.stopped) this.recover(error as Error);
    }
  }

  private recover(error: Error): void {
    console.error(`search index: ${error.message}`);
    if (isDiskFull(error)) return this.stop("disk full", true);
    this.rollback();
    this.wantsScan = true;
    try {
      const damaged = isDamaged(error) || error instanceof Damaged;
      if (damaged || error instanceof Replaced) {
        this.repairs += 1;
        if (this.repairs > REPAIR_LIMIT) return this.stop("damaged again and again", true);
        this.reopen(damaged);
      }
    } catch (again) {
      return this.stop((again as Error).message, false);
    }
    this.schedule(RETRY_MS * 2 ** Math.min(this.failures++, LONGEST_RETRY), true);
  }

  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.rescan) clearInterval(this.rescan);
    for (const watcher of [...this.watched.values(), ...[...this.parents.values()].map((each) => each.watcher)]) watcher.close();
    this.rollback();
    this.db.close();
  }

  private stop(reason: string, remove: boolean): void {
    this.close();
    if (remove) removeIndex(this.path);
    this.report({ state: "off", reason });
  }

  rebuild(): void {
    this.work = this.work.then(() => {
      if (this.stopped) return;
      this.recover(new Damaged("the search found damage"));
    });
  }

  start(): void {
    this.wantsScan = true;
    this.schedule(0);
    this.rescan = setInterval(() => {
      this.wantsScan = true;
      this.schedule(0);
    }, RESCAN_MS);
  }
}

export function hasRoom(path: string): boolean {
  const disk = statfsSync(dirname(path));
  return disk.bavail * disk.bsize > (existsSync(path) ? FREE_TO_KEEP : FREE_TO_BUILD);
}
