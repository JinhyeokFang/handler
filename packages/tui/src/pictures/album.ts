import { MAX_SIDE, pngSize } from "@handler/shared/kitty";
import { laterAsk } from "@handler/shared/talk/later";
import { pictureSize } from "@handler/shared/talk/picture-size";
import { toPng } from "./convert.js";
import { Picture, type PicturePlace, type Size } from "./picture.js";
import { smaller } from "./png.js";

const MOST_LOADED = 40;
const SMALL_CHARS = 200 * 1024;
const MOST_COLUMNS = 100;

type Data = { media_type: string; data: string };

interface Entry {
  size: Size | null;
  data: Data | null;
  picture: Picture | null;
  loading: boolean;
  failed: boolean;
  missed: boolean;
}

export interface Look {
  cell: Size;
  light: boolean;
}

export interface Frame {
  url: string;
  columns: number;
  rows: number;
}

export class Album {
  stamp = 0;
  private readonly entries = new Map<string, Entry>();
  private count = 0;

  constructor(
    private readonly look: () => Look | null,
    private readonly ask: (params: Record<string, unknown>) => Promise<Data>,
    private readonly changed: () => void,
  ) {}

  readonly hold = (mediaType: string, data: string): string => {
    const url = `held:${(this.count += 1)}`;
    this.entries.set(url, { size: pictureSize(data), data: { media_type: mediaType, data }, picture: null, loading: false, failed: false, missed: false });
    return url;
  };

  readonly drop = (url: string): void => {
    const entry = this.entries.get(url);
    if (entry?.picture) entry.picture.dead = true;
    this.entries.delete(url);
  };

  get on(): boolean {
    return this.look() !== null;
  }

  frame(url: string, room: { columns: number; rows: number }): Frame | null {
    const look = this.look();
    if (!look) return null;
    const entry = this.entryOf(url);
    if (entry.failed || entry.missed) return null;
    if (!entry.size) {
      void this.load(url, entry, look, room);
      return null;
    }
    const { columns, rows } = this.fit(entry.size, room, look.cell);
    return { url, columns, rows };
  }

  place({ url, columns, rows }: Frame, x: number, y: number): PicturePlace | null {
    const look = this.look();
    const entry = this.entries.get(url);
    if (!look || !entry) return null;
    this.entries.delete(url);
    this.entries.set(url, entry);
    if (!entry.picture) {
      void this.load(url, entry, look, { columns, rows });
      return null;
    }
    const { width, height } = entry.picture;
    const size = entry.size ?? entry.picture;
    const scale = Math.min(1, (columns * look.cell.width) / size.width, (rows * look.cell.height) / size.height);
    return { picture: entry.picture, x, y, columns, rows, shown: { width: size.width * scale, height: size.height * scale }, offset: { x: 0, y: 0 }, source: { x: 0, y: 0, width, height }, z: 0 };
  }

  retry(): void {
    for (const entry of this.entries.values()) {
      if (!entry.missed) continue;
      entry.missed = false;
      this.stamp += 1;
    }
  }

  close(): void {
    for (const url of [...this.entries.keys()]) this.drop(url);
  }

  private entryOf(url: string): Entry {
    let entry = this.entries.get(url);
    if (!entry) {
      const asked = laterAsk(url);
      entry = { size: asked?.width && asked.height ? { width: asked.width, height: asked.height } : null, data: null, picture: null, loading: false, failed: false, missed: false };
      this.entries.set(url, entry);
    }
    return entry;
  }

  private fit({ width, height }: Size, room: { columns: number; rows: number }, cell: Size): { columns: number; rows: number } {
    const scale = Math.min(1, (Math.min(room.columns, MOST_COLUMNS) * cell.width) / width, (room.rows * cell.height) / height);
    return { columns: Math.max(1, Math.ceil((width * scale) / cell.width - 0.01)), rows: Math.max(1, Math.ceil((height * scale) / cell.height - 0.01)) };
  }

  private async load(url: string, entry: Entry, { cell, light }: Look, room: { columns: number; rows: number }): Promise<void> {
    if (entry.loading || entry.failed || entry.missed) return;
    entry.loading = true;
    try {
      const given = entry.data ?? (await this.fetch(url));
      if (!given) {
        entry.missed = true;
        return;
      }
      const png = given.media_type === "image/png" && pngSize(given.data) ? given.data : await toPng(given.data);
      const size = png && pngSize(png);
      if (!png || !size) throw new Error("unreadable picture");
      const { columns, rows } = this.fit(size, room, cell);
      const most = { width: columns * cell.width, height: rows * cell.height };
      const long = Math.max(size.width, size.height) > MAX_SIDE;
      const less = long || (light && png.length > SMALL_CHARS) ? await smaller(png, most) : null;
      if (long && !less) throw new Error("too long a picture");
      if (this.entries.get(url) !== entry) return;
      entry.size = size;
      entry.picture = less ? new Picture(less.width, less.height, { control: { a: "t", f: "32", o: "z", s: String(less.width), v: String(less.height) }, payload: less.data }) : new Picture(size.width, size.height, { control: { a: "t", f: "100" }, payload: png });
      entry.picture.onRefused = () => {
        entry.failed = true;
        this.stamp += 1;
        this.changed();
      };
      this.trim();
    } catch {
      entry.failed = true;
    } finally {
      entry.loading = false;
      this.stamp += 1;
      this.changed();
    }
  }

  private fetch(url: string): Promise<Data | null> {
    const asked = laterAsk(url);
    return this.ask(asked ? { uuid: asked.uuid, tool_use_id: asked.tool_use_id, index: asked.index, ...(asked.at === undefined ? {} : { at: asked.at }) } : { uuid: url.slice(url.indexOf(":") + 1) }).catch(() => null);
  }

  private trim(): void {
    const loaded = [...this.entries.values()].filter(({ picture }) => picture);
    for (const entry of loaded.slice(0, Math.max(0, loaded.length - MOST_LOADED))) {
      entry.picture!.dead = true;
      entry.picture = null;
    }
  }
}
