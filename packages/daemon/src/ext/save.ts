import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { run } from "./host.js";

const DIFF_LIMIT = 1024 * 1024;

const TURNS = Symbol.for("handler.turns");
const turns = globalThis as { [TURNS]?: Promise<unknown> };

export function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = (turns[TURNS] ?? Promise.resolve()).then(work, work);
  turns[TURNS] = next.catch(() => undefined);
  return next;
}

export async function replaceFile(abs: string, text: string): Promise<void> {
  const mode = await stat(abs).then((info) => info.mode & 0o777, () => 0o644);
  const temporary = join(dirname(abs), `.${basename(abs)}.${process.pid}.tmp`);
  try {
    await writeFile(temporary, text, { mode });
    await rename(temporary, abs);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function compared<T>(texts: Record<string, string>, work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "handler-save-"));
  try {
    for (const [name, text] of Object.entries(texts)) await writeFile(join(dir, name), text);
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function diffTexts(before: string, after: string): Promise<string> {
  return compared({ before, after }, async (dir) => (await run("git", ["diff", "--no-index", "--no-color", "--", "before", "after"], { cwd: dir })).stdout.slice(0, DIFF_LIMIT));
}

export interface SavedText {
  saved: boolean;
  disk: string;
  diff: string;
  merged: string | null;
}

export function saveOver(abs: string, base: string, text: string, gone = false): Promise<SavedText> {
  return inTurn(async () => {
    const disk = await readFile(abs, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" || !gone) throw error;
      return null;
    });
    if (disk === null) {
      await replaceFile(abs, text);
      return { saved: true, disk: text, diff: "", merged: null };
    }
    if (disk !== base && disk !== text) {
      const merged = await compared({ mine: text, base, disk }, (dir) => run("git", ["merge-file", "-p", "mine", "base", "disk"], { cwd: dir }));
      return { saved: false, disk, diff: await diffTexts(base, disk), merged: merged.code === 0 ? merged.stdout : null };
    }
    if (disk !== text) await replaceFile(abs, text);
    return { saved: true, disk: text, diff: "", merged: null };
  });
}
