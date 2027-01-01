import { open, type FileHandle } from "node:fs/promises";

export interface TalkLine {
  start: number;
  end: number;
  bytes: Buffer;
}

interface Stretch {
  start: number;
  bytes: Buffer;
}

const READ_BACK = 8 * 1024 * 1024;
const NEWLINE = 10;
const PARENT = /^\{"parentUuid":"([^"]+)"/;
const SIDECHAIN = /"isSidechain":(true|false)/;
const OPENING = 1024;

export function entryIn(line: TalkLine): Record<string, any> | null {
  try {
    const entry = JSON.parse(line.bytes.toString("utf8")) as Record<string, any>;
    return typeof entry.uuid === "string" && !entry.isSidechain ? entry : null;
  } catch {
    return null;
  }
}

export function opening(line: TalkLine): string {
  return line.bytes.toString("latin1", 0, OPENING);
}

function isSidechain(line: TalkLine): boolean {
  return (SIDECHAIN.exec(opening(line))?.[1] ?? String(line.bytes.includes('"isSidechain":true'))) === "true";
}

export class TalkFile {
  private held: Stretch | null = null;

  private constructor(
    private readonly file: FileHandle,
    readonly size: number,
  ) {}

  static async read<T>(path: string, use: (talk: TalkFile) => Promise<T>): Promise<T> {
    const file = await open(path);
    try {
      return await use(new TalkFile(file, (await file.stat()).size));
    } finally {
      await file.close();
    }
  }

  async between(start: number, end: number): Promise<Buffer> {
    const bytes = Buffer.allocUnsafe(end - start);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await this.file.read(bytes, length, bytes.length - length, start + length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return bytes.subarray(0, length);
  }

  private async before(end: number): Promise<Stretch> {
    const { held } = this;
    if (held && held.start < end && end <= held.start + held.bytes.length) return { start: held.start, bytes: held.bytes.subarray(0, end - held.start) };
    for (let length = READ_BACK; ; length *= 2) {
      const from = Math.max(0, end - length);
      const bytes = await this.between(from, end);
      const cut = from === 0 ? 0 : bytes.indexOf(NEWLINE) + 1;
      if (from > 0 && (cut === 0 || cut === bytes.length)) continue;
      this.held = { start: from + cut, bytes: bytes.subarray(cut) };
      return this.held;
    }
  }

  async lineAt(start: number): Promise<TalkLine | null> {
    if (start < 0 || start >= this.size) return null;
    for (let length = READ_BACK / 8; ; length *= 2) {
      const bytes = await this.between(start, Math.min(this.size, start + length));
      const newline = bytes.indexOf(NEWLINE);
      if (newline < 0 && start + bytes.length < this.size) continue;
      const end = newline < 0 ? bytes.length : newline;
      return { start, end: start + end, bytes: bytes.subarray(0, end) };
    }
  }

  async lastWith(text: string, end: number, wanted: (line: TalkLine) => boolean = () => true, floor = 0): Promise<TalkLine | null> {
    for (let upto = end; upto > floor; ) {
      const { start, bytes } = await this.before(upto);
      for (let at = bytes.lastIndexOf(text); at >= 0; ) {
        const from = at === 0 ? 0 : bytes.lastIndexOf(NEWLINE, at) + 1;
        const newline = bytes.indexOf(NEWLINE, at);
        const to = newline < 0 ? bytes.length : newline;
        const line = { start: start + from, end: start + to, bytes: bytes.subarray(from, to) };
        if (!isSidechain(line) && wanted(line)) return line;
        at = from === 0 ? -1 : bytes.lastIndexOf(text, from - 1);
      }
      upto = start;
    }
    return null;
  }

  private async parentOf(line: TalkLine): Promise<TalkLine | null> {
    const direct = PARENT.exec(line.bytes.toString("latin1", 0, 120))?.[1];
    if (direct) return await this.lastWith(`"uuid":"${direct}"`, line.start);
    const entry = entryIn(line);
    const parent = entry?.parentUuid ?? entry?.logicalParentUuid;
    if (entry?.subtype !== "compact_boundary") return parent ? await this.lastWith(`"uuid":"${parent}"`, line.start) : null;
    const near = parent ? await this.lastWith(`"uuid":"${parent}"`, line.start, undefined, Math.max(0, line.start - READ_BACK)) : null;
    return near ?? (await this.lastWith('"uuid":"', line.start));
  }

  async *upFrom(line: TalkLine | null): AsyncGenerator<TalkLine> {
    for (let at = line; at; at = await this.parentOf(at)) yield at;
  }
}
