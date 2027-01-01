import { tr } from "@handler/shared/i18n";
import { shell } from "electron";
import { configDir, homePath, loadConfig, sessionDataDir } from "@handler/shared";
import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

const DAY_MS = 86_400_000;
const MIN_DAYS = 7;

export interface StorageFolder {
  id: string;
  path: string;
  bytes: number;
  count: number;
  old_bytes: number;
  old_count: number;
  cleanable: boolean;
}

interface Item {
  path: string;
  bytes: number;
  at: number;
}

function folders(): { id: string; path: string; cleanable: boolean }[] {
  const { screenshots } = loadConfig().config.folders;
  return [
    { id: "attachments", path: join(sessionDataDir(), "agent-attachments", "files"), cleanable: true },
    { id: "pastes", path: join(configDir(), "agent-pastes"), cleanable: true },
    ...(screenshots ? [{ id: "screenshots", path: homePath(screenshots), cleanable: true }] : []),
    { id: "snapshots", path: join(sessionDataDir(), "session-snapshots"), cleanable: false },
  ];
}

async function filesIn(dir: string): Promise<Item[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((): Dirent[] => []);
  const found = await Promise.all(
    entries.map(async (entry): Promise<Item[]> => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return filesIn(path);
      if (!entry.isFile()) return [];
      const info = await stat(path).catch(() => null);
      return info ? [{ path, bytes: info.size, at: info.mtimeMs }] : [];
    }),
  );
  return found.flat();
}

function sum(items: Item[]): number {
  return items.reduce((total, item) => total + item.bytes, 0);
}

function olderThan(items: Item[], days: number): Item[] {
  if (!Number.isFinite(days) || days < MIN_DAYS) throw new Error(tr("app.choose_days_or_more", { days: MIN_DAYS }));
  const limit = Date.now() - days * DAY_MS;
  return items.filter((item) => item.at < limit);
}

export async function storageFolders(days: number): Promise<StorageFolder[]> {
  return Promise.all(
    folders().map(async ({ id, path, cleanable }) => {
      const items = await filesIn(path);
      const old = cleanable ? olderThan(items, days) : [];
      return { id, path, bytes: sum(items), count: items.length, old_bytes: sum(old), old_count: old.length, cleanable };
    }),
  );
}

export async function trashOldFiles(id: string, days: number): Promise<{ count: number; bytes: number; failed: number }> {
  const folder = folders().find((item) => item.id === id && item.cleanable);
  if (!folder) throw new Error(tr("app.this_folder_cant_be_cleaned_up"));
  const done = { count: 0, bytes: 0, failed: 0 };
  for (const item of olderThan(await filesIn(folder.path), days)) {
    try {
      await shell.trashItem(item.path);
      done.count += 1;
      done.bytes += item.bytes;
    } catch {
      done.failed += 1;
    }
  }
  return done;
}
