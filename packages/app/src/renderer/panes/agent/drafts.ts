import { tr } from "@handler/shared/i18n";
import type { AgentUiImage } from "@handler/shared";
import { prefs } from "../../prefs.js";
import { isOpenSeat, seatKey, seatOfKey } from "../../windows.js";
import type { ComposerDraft, KeptImage } from "./composer.js";

const BASE = "handler.agentDrafts";
const KEY = seatKey(BASE);
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

interface SavedPicture {
  file: string;
  name: string;
}

export interface SavedDraft {
  at: number;
  text: string;
  files: string[];
  reply: string | null;
  stash: string | null;
  pictures?: SavedPicture[];
  unsent?: { text: string; images: number; pictures?: string[] }[];
}

const written = new Set<string>();
let swept = false;

function savedDrafts(key = KEY): Record<string, SavedDraft> {
  try {
    return JSON.parse(prefs.getItem(key) ?? "{}") as Record<string, SavedDraft>;
  } catch {
    return {};
  }
}

const otherKeys = () => [BASE, ...prefs.keys(`${BASE}@`)].filter((key) => key !== KEY);

function takeLeftDraft(sessionId: string): SavedDraft | null {
  let newest: SavedDraft | null = null;
  for (const key of otherKeys()) {
    if (isOpenSeat(seatOfKey(key))) continue;
    const { [sessionId]: left, ...others } = savedDrafts(key);
    if (!left) continue;
    prefs.setItem(key, JSON.stringify(others));
    if (!newest || left.at > newest.at) newest = left;
  }
  if (newest) prefs.setItem(KEY, JSON.stringify({ ...savedDrafts(), [sessionId]: newest }));
  return newest;
}

export function pictureFiles(saved: SavedDraft): string[] {
  return [...(saved.pictures ?? []).map(({ file }) => file), ...(saved.unsent ?? []).flatMap(({ pictures }) => pictures ?? [])];
}

function fileOf(image: KeptImage): string[] {
  const extension = EXTENSIONS[image.media_type];
  if (!extension) return [];
  image.file ??= `${crypto.randomUUID()}.${extension}`;
  return [image.file];
}

function writePictures(images: KeptImage[]): void {
  for (const { file, data } of images) {
    if (!file || written.has(file)) continue;
    written.add(file);
    void window.handler.keepPicture(file, data).catch(() => written.delete(file));
  }
}

export function keepDraft(sessionId: string, draft: ComposerDraft | null): void {
  const { [sessionId]: before, ...others } = savedDrafts();
  const { text = "", files = [], reply = null, stash = null, attachments = [] } = draft ?? {};
  const pictures = attachments.flatMap((each) => fileOf(each).map((file) => ({ file, name: each.name })));
  const left = (draft?.unsent ?? []).filter((each) => each.text.trim() || each.images.length);
  const unsent = left.map((each) => ({ text: each.text, images: each.images.length + (each.lost ?? 0), pictures: each.images.flatMap(fileOf) }));
  const empty = !text.trim() && !files.length && !pictures.length && stash === null && !unsent.length;
  if (empty && !before) return;
  const at = Date.now();
  const kept = Object.fromEntries(Object.entries(others).filter(([, saved]) => at - saved.at < KEEP_MS));
  if (!empty) kept[sessionId] = { at, text, files, reply, stash, pictures, unsent };
  prefs.setItem(KEY, JSON.stringify(kept));
  writePictures([...attachments, ...left.flatMap(({ images }) => images)]);
  const used = new Set(Object.values(kept).flatMap(pictureFiles));
  const dropped = [...(before ? [before] : []), ...Object.values(others)].flatMap(pictureFiles).filter((file) => !used.has(file));
  if (!dropped.length) return;
  for (const file of dropped) written.delete(file);
  void window.handler.dropPictures(dropped).catch(() => undefined);
}

export function savedDraft(sessionId: string): SavedDraft | null {
  const draft = savedDrafts()[sessionId] ?? takeLeftDraft(sessionId);
  if (!swept) {
    swept = true;
    const alive = [KEY, ...otherKeys()].flatMap((key) => Object.values(savedDrafts(key))).filter(({ at }) => Date.now() - at < KEEP_MS);
    void window.handler.sweepPictures([...alive, ...(draft ? [draft] : [])].flatMap(pictureFiles)).catch(() => undefined);
  }
  return draft;
}

export async function readPictures(saved: SavedDraft): Promise<Map<string, KeptImage>> {
  const found = await Promise.all(
    pictureFiles(saved).map(async (file): Promise<[string, KeptImage][]> => {
      const data = await window.handler.readPicture(file).catch(() => null);
      if (!data) return [];
      written.add(file);
      return [[file, { media_type: mediaType(file), data, file }]];
    }),
  );
  return new Map(found.flat());
}

function mediaType(file: string): AgentUiImage["media_type"] {
  return Object.keys(EXTENSIONS).find((type) => file.endsWith(`.${EXTENSIONS[type]}`)) ?? "image/png";
}

export function draftOf(saved: SavedDraft, pictures: Map<string, KeptImage>): { draft: ComposerDraft; lost: number } {
  const attachments = (saved.pictures ?? []).flatMap(({ file, name }) => {
    const image = pictures.get(file);
    return image ? [{ ...image, name, url: `data:${image.media_type};base64,${image.data}` }] : [];
  });
  const unsent = (saved.unsent ?? []).map((each) => {
    const images = (each.pictures ?? []).flatMap((file) => pictures.get(file) ?? []);
    const lost = each.images - images.length;
    return { id: crypto.randomUUID(), text: each.text, images, ...(lost > 0 ? { lost, reason: tr("chat.attached_image_wasnt_kept", { lost }) } : {}) };
  });
  return {
    draft: { text: saved.text, start: saved.text.length, end: saved.text.length, attachments, files: saved.files, stash: saved.stash, reply: saved.reply, unsent },
    lost: (saved.pictures ?? []).length - attachments.length,
  };
}
