import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { sessionDataDir } from "@handler/shared";

export interface CountedHead {
  sent: number;
  said: [start: number, end: number][];
}

interface KeptHead extends CountedHead {
  boundary: string;
  at: number;
  loaded: number;
  digest: string;
  used: number;
}

const KEPT_TALKS = 200;

function digestOf(loaded: string[]): string {
  return createHash("sha1").update(loaded.join(" ")).digest("base64");
}

export class HeadMemory {
  private heads: Promise<Map<string, KeptHead>> | null = null;
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly file: () => string) {}

  private async read(): Promise<Map<string, KeptHead>> {
    try {
      return new Map(Object.entries(JSON.parse(await readFile(this.file(), "utf8")) as Record<string, KeptHead>));
    } catch {
      return new Map();
    }
  }

  async recall(path: string, boundary: string, at: number, loaded: string[]): Promise<CountedHead | null> {
    const kept = (await (this.heads ??= this.read())).get(path);
    if (!kept || kept.boundary !== boundary || kept.at !== at || kept.loaded > loaded.length || kept.digest !== digestOf(loaded.slice(0, kept.loaded))) return null;
    kept.used = Date.now();
    return kept;
  }

  async keep(path: string, boundary: string, at: number, loaded: string[], { sent, said }: CountedHead): Promise<void> {
    const heads = await (this.heads ??= this.read());
    heads.set(path, { boundary, at, loaded: loaded.length, digest: digestOf(loaded), sent, said, used: Date.now() });
    for (const [old] of [...heads].sort(([, a], [, b]) => b.used - a.used).slice(KEPT_TALKS)) heads.delete(old);
    this.saving = this.saving.then(() => this.save(heads)).catch((error: Error) => console.error(`talk heads: ${error.message}`));
    await this.saving;
  }

  private async save(heads: Map<string, KeptHead>): Promise<void> {
    const file = this.file();
    const temp = `${file}.${process.pid}.tmp`;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(temp, JSON.stringify(Object.fromEntries(heads)), { mode: 0o600 });
    await rename(temp, file);
  }
}

export const headMemory = new HeadMemory(() => join(sessionDataDir(), "talk-heads.json"));
