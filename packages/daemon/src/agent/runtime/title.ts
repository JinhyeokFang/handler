import { open, stat, type FileHandle } from "node:fs/promises";

export const DEFAULT_TITLE = "Claude Code";
const READ_CHUNK = 1 << 20;
const MAX_TITLE_CHARS = 256;
const TITLE_MARKERS = ['"type":"custom-title"', '"type":"ai-title"'].map((marker) => Buffer.from(marker));

export interface TranscriptTitles {
  custom: string | null;
  ai: string | null;
}

export class TranscriptTitleReader {
  private path: string | null = null;
  private inode = 0;
  private offset = 0;
  private size = 0;
  private titles: TranscriptTitles = { custom: null, ai: null };

  async read(path: string): Promise<TranscriptTitles | null> {
    let file: FileHandle;
    try {
      const now = await stat(path);
      if (path === this.path && now.ino === this.inode && now.size === this.size) return { ...this.titles };
      file = await open(path, "r");
    } catch {
      return null;
    }
    try {
      const { size, ino } = await file.stat();
      if (path !== this.path || ino !== this.inode || size < this.offset) {
        this.path = path;
        this.inode = ino;
        this.offset = 0;
        this.titles = { custom: null, ai: null };
      }
      let rest: Buffer = Buffer.alloc(0);
      let position = this.offset;
      while (position < size) {
        const chunk = Buffer.alloc(Math.min(READ_CHUNK, size - position));
        const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
        if (bytesRead === 0) break;
        position += bytesRead;
        const buffer: Buffer = rest.length > 0 ? Buffer.concat([rest, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
        const end = buffer.lastIndexOf(10) + 1;
        this.scan(buffer.subarray(0, end));
        rest = buffer.subarray(end);
      }
      this.offset = position - rest.length;
      this.size = position;
      return { ...this.titles };
    } finally {
      await file.close();
    }
  }

  private scan(lines: Buffer): void {
    for (const marker of TITLE_MARKERS) {
      for (let at = lines.indexOf(marker); at >= 0; at = lines.indexOf(marker, at + marker.length)) {
        const start = at === 0 ? 0 : lines.lastIndexOf(10, at) + 1;
        this.apply(lines.subarray(start, lines.indexOf(10, at)).toString("utf8"));
      }
    }
  }

  private apply(line: string): void {
    let entry: { type?: unknown; customTitle?: unknown; aiTitle?: unknown };
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (entry.type === "custom-title" && typeof entry.customTitle === "string") this.titles.custom = entry.customTitle;
    else if (entry.type === "ai-title" && typeof entry.aiTitle === "string") this.titles.ai = entry.aiTitle;
  }
}

export function chooseTitle(titles: TranscriptTitles | null, titleFromRename: boolean): string {
  const title = (titleFromRename ? titles?.custom : null) || titles?.ai || DEFAULT_TITLE;
  return [...title.replace(/\p{Cc}/gu, "")].slice(0, MAX_TITLE_CHARS).join("");
}
