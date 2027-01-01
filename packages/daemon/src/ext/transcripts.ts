import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const RESCAN_MS = 60_000;
const known = new Map<string, string>();
const missedAt = new Map<string, number>();

export async function transcriptPaths(ids: Iterable<string>): Promise<Map<string, string>> {
  const wanted = new Set(ids);
  const now = Date.now();
  const missing = new Set([...wanted].filter((id) => !known.has(id) && now - (missedAt.get(id) ?? 0) >= RESCAN_MS));
  if (missing.size > 0) {
    const root = join(homedir(), ".claude", "projects");
    for (const project of await readdir(root).catch(() => [] as string[])) {
      for (const name of await readdir(join(root, project)).catch(() => [] as string[])) {
        const id = name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : null;
        if (id && missing.has(id)) known.set(id, join(root, project, name));
      }
    }
    for (const id of missing) {
      if (known.has(id)) missedAt.delete(id);
      else missedAt.set(id, now);
    }
  }
  return new Map([...wanted].flatMap((id) => (known.has(id) ? [[id, known.get(id)!] as const] : [])));
}

export async function transcriptTimes(ids: Iterable<string>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  await Promise.all(
    [...(await transcriptPaths(ids))].map(async ([id, path]) => {
      const info = await stat(path).catch(() => null);
      if (info) out.set(id, info.mtimeMs);
      else known.delete(id);
    }),
  );
  return out;
}
