import { open, readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, sep } from "node:path";
import { homePath, sessionDataDir, ticketNamed } from "@handler/shared";
import { options } from "../options.js";
import type { ExtHost } from "./host.js";
import { transcriptPaths } from "./transcripts.js";

const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const VIDEO = new Set([".mp4", ".mov", ".webm"]);
const MAX_DEPTH = 4;
const TAIL_BYTES = 256 * 1024;

export interface MediaItem {
  path: string;
  name: string;
  kind: "image" | "video";
  size: number;
  at: number;
  folder: string;
  session_id: string | null;
  session: string | null;
  pane_id: string | null;
  tab_id: string | null;
  branch: string | null;
  ticket: string | null;
  caption: string | null;
}

interface Source {
  sessionId: string | null;
  tabId: string | null;
  caption: string | null;
}

interface SessionMeta {
  mtime: number;
  title: string | null;
  branch: string | null;
}

const metas = new Map<string, SessionMeta>();

export function mediaKind(path: string): MediaItem["kind"] | null {
  const ext = extname(path).toLowerCase();
  return IMAGE.has(ext) ? "image" : VIDEO.has(ext) ? "video" : null;
}

async function jsonLines(path: string): Promise<Record<string, unknown>[]> {
  const raw = await readFile(path, "utf8").catch(() => "");
  return raw.split("\n").flatMap((line) => {
    try {
      return line ? [JSON.parse(line) as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}

async function walk(dir: string, skip: string, depth: number, found: string[]): Promise<void> {
  if (dir === skip || depth > MAX_DEPTH) return;
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walk(path, skip, depth + 1, found);
    else if (entry.isFile() && mediaKind(path)) found.push(path);
  }
}

async function attachments(sources: Map<string, Source>, files: Map<string, string>): Promise<void> {
  const dir = join(sessionDataDir(), "agent-attachments");
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!name.endsWith(".jsonl")) continue;
    const sessionId = name.slice(0, -".jsonl".length);
    for (const entry of await jsonLines(join(dir, name))) {
      if (typeof entry.path !== "string" || typeof entry.source_path !== "string") continue;
      const source = { sessionId, tabId: null, caption: typeof entry.caption === "string" ? entry.caption : null };
      sources.set(entry.source_path, source);
      if (!(await stat(entry.source_path).catch(() => null))) {
        files.set(entry.path, basename(entry.source_path));
        sources.set(entry.path, source);
      }
    }
  }
}

async function sideHistory(root: string, sources: Map<string, Source>, files: Map<string, string>): Promise<void> {
  for (const kind of ["history", "history-handler"]) {
    for (const tab of await readdir(join(root, kind)).catch(() => [] as string[])) {
      for (const entry of await jsonLines(join(root, kind, tab, "index.jsonl"))) {
        if (entry.kind !== "image" || typeof entry.src !== "string" || typeof entry.png !== "string") continue;
        const source = sources.get(entry.src) ?? { sessionId: null, tabId: kind === "history" ? null : tab.replace("-", ":"), caption: null };
        sources.set(entry.src, source);
        if (!(await stat(entry.src).catch(() => null))) {
          files.set(entry.png, basename(entry.src));
          sources.set(entry.png, source);
        }
      }
    }
  }
}

async function sessionMeta(path: string): Promise<SessionMeta> {
  const info = await stat(path);
  const known = metas.get(path);
  if (known && known.mtime === info.mtimeMs) return known;
  const file = await open(path, "r");
  const meta: SessionMeta = { mtime: info.mtimeMs, title: known?.title ?? null, branch: known?.branch ?? null };
  try {
    const length = Math.min(info.size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, info.size - length);
    const last = (pattern: RegExp) => {
      const value = [...buffer.toString("utf8").matchAll(pattern)].at(-1)?.[1];
      return value ? (JSON.parse(`"${value}"`) as string) : null;
    };
    meta.title = last(/"customTitle":"((?:[^"\\]|\\.)*)"/g) ?? last(/"aiTitle":"((?:[^"\\]|\\.)*)"/g) ?? meta.title;
    meta.branch = last(/"gitBranch":"((?:[^"\\]|\\.)*)"/g) ?? meta.branch;
  } finally {
    await file.close();
  }
  metas.set(path, meta);
  return meta;
}

async function collect(host: ExtHost) {
  const { folders, links } = options();
  const root = folders.screenshots.trim() ? homePath(folders.screenshots) : null;
  const sources = new Map<string, Source>();
  const files = new Map<string, string>();
  await attachments(sources, files);
  const side = root && join(root, "side");
  const found: string[] = [];
  if (root && side) {
    await sideHistory(side, sources, files);
    await walk(root, side, 0, found);
  }
  for (const path of found) files.set(path, basename(path));
  const ids = new Set([...sources.values()].flatMap((source) => (source.sessionId ? [source.sessionId] : [])));
  const sessions = new Map<string, SessionMeta>();
  for (const [id, path] of await transcriptPaths(ids)) {
    const meta = await sessionMeta(path).catch(() => null);
    if (meta) sessions.set(id, meta);
  }
  const panes = host.sessionPanes();
  const items: MediaItem[] = [];
  for (const [path, name] of files) {
    const kind = mediaKind(path);
    const info = await stat(path).catch(() => null);
    if (!kind || !info) continue;
    const source = sources.get(path);
    const meta = source?.sessionId ? sessions.get(source.sessionId) : undefined;
    const folder = root && path.startsWith(root + sep) && !path.startsWith(side + sep) ? path.slice(root.length + 1, -basename(path).length).replace(/[\\/]$/, "") : "";
    items.push({
      path,
      name,
      kind,
      size: info.size,
      at: info.mtimeMs,
      folder,
      session_id: source?.sessionId ?? null,
      session: meta?.title ?? null,
      pane_id: source?.sessionId ? (panes.get(source.sessionId) ?? null) : null,
      tab_id: source?.tabId ?? null,
      branch: meta?.branch ?? null,
      ticket: ticketNamed(links, name, folder, source?.caption ?? null, meta?.branch ?? null, meta?.title ?? null),
      caption: source?.caption ?? null,
    });
  }
  items.sort((a, b) => b.at - a.at);
  return { type: "ext_media", root, items, total_bytes: items.reduce((sum, item) => sum + item.size, 0) };
}

let running: ReturnType<typeof collect> | null = null;

export async function mediaList(host: ExtHost) {
  running ??= collect(host).finally(() => {
    running = null;
  });
  return await running;
}
