import { readFileSync, renameSync, writeFileSync } from "node:fs";

const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const WRITE_MS = 300;

type Saved = Record<string, { at: number; text: string }>;

export class Drafts {
  private readonly changed = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly path: string) {}

  private read(): Saved {
    try {
      return JSON.parse(readFileSync(this.path, "utf8")) as Saved;
    } catch {
      return {};
    }
  }

  get(key: string): string | null {
    return this.changed.get(key) ?? this.read()[key]?.text ?? null;
  }

  set(key: string, text: string): void {
    this.changed.set(key, text);
    this.timer ??= setTimeout(() => this.write(), WRITE_MS);
  }

  write(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.changed.size === 0) return;
    const now = Date.now();
    const saved = Object.fromEntries(Object.entries(this.read()).filter(([, { at }]) => now - at < KEEP_MS));
    for (const [key, text] of this.changed) {
      if (text.trim()) saved[key] = { at: now, text };
      else delete saved[key];
    }
    this.changed.clear();
    const fresh = `${this.path}.${process.pid}`;
    writeFileSync(fresh, JSON.stringify(saved), { mode: 0o600 });
    renameSync(fresh, this.path);
  }
}
