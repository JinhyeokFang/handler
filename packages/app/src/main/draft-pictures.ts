import { sessionDataDir } from "@handler/shared";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const LIMIT_BYTES = 200 * 1024 * 1024;
const NEW_MS = 60 * 60 * 1000;
const NAME = /^[\w-]+\.(?:png|jpg|gif|webp)$/;

let work: Promise<unknown> = Promise.resolve();

function queue<T>(run: () => Promise<T>): Promise<T> {
  const next = work.then(run);
  work = next.catch(() => undefined);
  return next;
}

function folder(): string {
  return join(sessionDataDir(), "agent-drafts");
}

async function pictures(): Promise<{ name: string; bytes: number; at: number }[]> {
  const names = await readdir(folder()).catch((): string[] => []);
  const found = await Promise.all(
    names.map(async (name) => {
      const info = await stat(join(folder(), name)).catch(() => null);
      return info?.isFile() ? [{ name, bytes: info.size, at: info.mtimeMs }] : [];
    }),
  );
  return found.flat().sort((a, b) => b.at - a.at);
}

async function trim(): Promise<void> {
  let total = 0;
  for (const { name, bytes } of await pictures()) {
    total += bytes;
    if (total > LIMIT_BYTES) await rm(join(folder(), name), { force: true });
  }
}

export function keepPicture(name: string, data: string): Promise<void> {
  return queue(async () => {
    if (!NAME.test(name)) return;
    await mkdir(folder(), { recursive: true, mode: 0o700 });
    const path = join(folder(), name);
    await writeFile(`${path}.tmp`, Buffer.from(data, "base64"), { mode: 0o600 });
    await rename(`${path}.tmp`, path);
    await trim();
  });
}

export function readPicture(name: string): Promise<string | null> {
  return queue(async () => (NAME.test(name) ? await readFile(join(folder(), name), "base64").catch(() => null) : null));
}

export function dropPictures(names: string[]): Promise<void> {
  return queue(async () => {
    for (const name of names) if (NAME.test(name)) await rm(join(folder(), name), { force: true });
  });
}

export function sweepPictures(used: string[]): Promise<void> {
  return queue(async () => {
    const wanted = new Set(used);
    for (const { name, at } of await pictures()) if (!wanted.has(name) && Date.now() - at > NEW_MS) await rm(join(folder(), name), { force: true });
  });
}
