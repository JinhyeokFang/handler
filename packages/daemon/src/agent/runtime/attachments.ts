import { randomUUID } from "node:crypto";
import { appendFile, chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { sessionDataDir } from "@handler/shared";

export const IMAGE_MESSAGE_TYPE = "handler_image";
export const INTERRUPTION_TAG = "handler_interrupted";
export const FORK_TAG = "handler_forked";
export const PROFILE_TAG = "handler_account";
const RESTARTED = /^Handler 데몬이 다시 시작되어/;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export interface ImageAttachment {
  type: typeof IMAGE_MESSAGE_TYPE;
  uuid: string;
  timestamp: string;
  source_path: string;
  path: string;
  name: string;
  media_type: string;
  caption: string | null;
  after_uuid: string | null;
}

export interface InterruptionMark {
  type: "system";
  subtype: "informational";
  level: "warning" | "info";
  tag: typeof INTERRUPTION_TAG | typeof FORK_TAG | typeof PROFILE_TAG;
  uuid: string;
  session_id: string;
  timestamp: string;
  content: string;
  after_uuid: string | null;
}

export type SessionExtra = ImageAttachment | InterruptionMark;

function attachmentDir(): string {
  return join(sessionDataDir(), "agent-attachments");
}

async function openAttachmentDir(): Promise<void> {
  await mkdir(join(attachmentDir(), "files"), { recursive: true, mode: 0o700 });
  await chmod(attachmentDir(), 0o700);
}

export function mediaTypeOf(path: string): string | null {
  return MEDIA_TYPES[extname(path).toLowerCase()] ?? null;
}

export async function readImage(attachment: ImageAttachment): Promise<string | null> {
  try {
    return (await readFile(attachment.path)).toString("base64");
  } catch {
    return null;
  }
}

export async function saveAttachment(sessionId: string | null, path: string, caption: string | null, afterUuid: string | null): Promise<ImageAttachment> {
  const mediaType = mediaTypeOf(path);
  if (!mediaType) throw new Error(`not an image: ${path}`);
  const bytes = await readFile(path);
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`image is larger than ${MAX_IMAGE_BYTES} bytes`);
  const uuid = randomUUID();
  await openAttachmentDir();
  const file = join(attachmentDir(), "files", `${uuid}${extname(path).toLowerCase()}`);
  await copyFile(path, file);
  const attachment: ImageAttachment = {
    type: IMAGE_MESSAGE_TYPE,
    uuid,
    timestamp: new Date().toISOString(),
    source_path: path,
    path: file,
    name: basename(path),
    media_type: mediaType,
    caption,
    after_uuid: afterUuid,
  };
  if (sessionId) await appendExtra(sessionId, attachment);
  return attachment;
}

function newMark(sessionId: string, tag: InterruptionMark["tag"], level: InterruptionMark["level"], content: string, afterUuid: string | null): InterruptionMark {
  return {
    type: "system",
    subtype: "informational",
    level,
    tag,
    uuid: randomUUID(),
    session_id: sessionId,
    timestamp: new Date().toISOString(),
    content,
    after_uuid: afterUuid,
  };
}

async function saveMark(sessionId: string, tag: InterruptionMark["tag"], level: InterruptionMark["level"], content: string, afterUuid: string | null): Promise<InterruptionMark> {
  const mark = newMark(sessionId, tag, level, content, afterUuid);
  await keepMark(mark);
  return mark;
}

export async function keepMark(mark: InterruptionMark): Promise<void> {
  await openAttachmentDir();
  await appendExtra(mark.session_id, mark);
}

export function profileMark(sessionId: string, content: string, afterUuid: string | null): InterruptionMark {
  return newMark(sessionId, PROFILE_TAG, "info", content, afterUuid);
}

export async function saveInterruption(sessionId: string, content: string, afterUuid: string | null): Promise<InterruptionMark> {
  return await saveMark(sessionId, INTERRUPTION_TAG, "warning", content, afterUuid);
}

export function isRestartMark(extra: SessionExtra): boolean {
  return "tag" in extra && extra.tag === INTERRUPTION_TAG && RESTARTED.test(extra.content) && !extra.content.includes("보내지 못한 글: ");
}

export async function saveForkMark(sessionId: string, content: string, afterUuid: string | null): Promise<InterruptionMark> {
  return await saveMark(sessionId, FORK_TAG, "info", content, afterUuid);
}

export async function copyExtras(extras: SessionExtra[], sessionId: string, kept: Set<string>): Promise<void> {
  const lines = extras
    .filter((extra) => extra.after_uuid === null || kept.has(extra.after_uuid))
    .map((extra) => `${JSON.stringify("session_id" in extra ? { ...extra, session_id: sessionId } : extra)}\n`);
  if (lines.length === 0) return;
  await openAttachmentDir();
  await writeFile(join(attachmentDir(), `${sessionId}.jsonl`), lines.join(""), { mode: 0o600 });
}

async function appendExtra(sessionId: string, extra: SessionExtra): Promise<void> {
  await appendFile(join(attachmentDir(), `${sessionId}.jsonl`), `${JSON.stringify(extra)}\n`, { mode: 0o600 });
}

export async function loadAttachments(sessionId: string): Promise<SessionExtra[]> {
  let raw: string;
  try {
    raw = await readFile(join(attachmentDir(), `${sessionId}.jsonl`), "utf8");
  } catch {
    return [];
  }
  const out: SessionExtra[] = [];
  for (const line of raw.split("\n")) {
    if (line.length === 0) continue;
    try {
      out.push(JSON.parse(line) as SessionExtra);
    } catch {
      continue;
    }
  }
  return out;
}
