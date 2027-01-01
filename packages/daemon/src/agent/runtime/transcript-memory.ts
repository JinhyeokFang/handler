import { open, type FileHandle } from "node:fs/promises";
import { eachEntry, lightEntry, type TranscriptEntry } from "./fork.js";

const KEEP_MS = 60_000;
const SEAL_BYTES = 256;

interface Read {
  inode: number;
  end: number;
  seal: Buffer;
  entries: TranscriptEntry[];
  planCalls: Set<string>;
}

async function sealAt(file: FileHandle, end: number): Promise<Buffer> {
  const seal = Buffer.alloc(Math.min(end, SEAL_BYTES));
  const { bytesRead } = await file.read(seal, 0, seal.length, end - seal.length);
  return seal.subarray(0, bytesRead);
}

export class TranscriptMemory {
  private path: string | null = null;
  private read: Promise<Read> | null = null;
  private timer: NodeJS.Timeout | null = null;

  async entries(path: string): Promise<TranscriptEntry[]> {
    const before = this.path === path ? this.read : null;
    const reading = this.readOn(path, before);
    this.path = path;
    this.read = reading;
    this.forgetLater();
    try {
      return [...(await reading).entries];
    } catch {
      if (this.read === reading) this.forget();
      return [];
    }
  }

  private async readOn(path: string, before: Promise<Read> | null): Promise<Read> {
    const known = await before?.catch(() => null);
    const file = await open(path);
    try {
      const { ino, size } = await file.stat();
      const same = known && known.inode === ino && known.end <= size && (await sealAt(file, known.end)).equals(known.seal);
      const entries = same ? [...known.entries] : [];
      const planCalls = same ? new Set(known.planCalls) : new Set<string>();
      const end = await eachEntry(path, (entry) => entries.push(lightEntry(entry as TranscriptEntry, planCalls)), { start: same ? known.end : 0, whole: true });
      return { inode: ino, end, seal: await sealAt(file, end), entries, planCalls };
    } finally {
      await file.close();
    }
  }

  private forget(): void {
    this.path = null;
    this.read = null;
  }

  private forgetLater(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.forget(), KEEP_MS).unref();
  }
}
