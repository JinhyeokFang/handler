import { tr } from "@handler/shared/i18n";
import { plainPrompt, speakerOf } from "@handler/shared";
import type { SessionExtra } from "./attachments.js";
import { eachEntry, errorFields, transcriptChain, type TranscriptEntry } from "./fork.js";
import type { CountedHead, HeadMemory } from "./head-memory.js";
import { laterParts, pictureOf, type PictureAsk } from "./later-pictures.js";
import { entryIn, opening, TalkFile, type TalkLine } from "./talk-file.js";

type Json = Record<string, any>;

export interface EarlierEntry extends TranscriptEntry {
  shown: Json | null;
}

export interface EarlierAsk {
  head: boolean;
  count: number | null;
  before: number | null;
  pictures: boolean;
}

export interface EarlierPage {
  messages: Json[];
  before: number | null;
}

export interface EarlierHead {
  messages: Json[];
  sent: number;
  said: string[];
}

const LONGEST_TEXT = 4000;
const SAID_CHARS = 200_000;
const LONGEST_PAGE = 3;
const PAGE_BYTES = 32 * 1024 * 1024;
const NOT_SENT = /<(bash-input|bash-stdout|bash-stderr|local-command-stdout|local-command-stderr)>/;

function shorten(text: string): string {
  return text.length > LONGEST_TEXT ? tr("agent.more_character_omitted", { text: text.slice(0, LONGEST_TEXT), count: text.length - LONGEST_TEXT }) : text;
}

function shortResult(content: unknown): unknown {
  if (typeof content === "string") return shorten(content);
  if (!Array.isArray(content)) return content;
  return content.map((part: Json) => (part?.type === "image" ? { type: "image", ...(part.source?.type === "later" ? { source: part.source } : {}) } : part?.type === "text" ? { ...part, text: shorten(String(part.text ?? "")) } : part));
}

function shortBlock(block: Json, later?: { message: string; at: number }): Json {
  if (block?.type === "tool_result") return { ...block, content: shortResult(later && Array.isArray(block.content) ? laterParts(block.content, later.message, later.at) : block.content) };
  if (block?.type === "thinking") return { type: "thinking", thinking: shorten(String(block.thinking ?? "")) };
  return block;
}

function shownMessage(raw: Json, at?: number): Json | null {
  const base = { type: raw.type, uuid: raw.uuid, parent_tool_use_id: null, timestamp: raw.timestamp };
  if (raw.type === "assistant") {
    const { id, model, content } = raw.message ?? {};
    return { ...base, ...(raw.isApiErrorMessage ? errorFields(raw) : {}), message: { id, model, content: Array.isArray(content) ? content.map((block) => shortBlock(block)) : content } };
  }
  if (raw.type === "user") {
    if (raw.isMeta || raw.isCompactSummary) return null;
    const content = raw.message?.content;
    const timestamp = typeof raw.sentAtMs === "number" ? new Date(raw.sentAtMs).toISOString() : raw.timestamp;
    return { ...base, timestamp, origin: raw.origin, message: { role: "user", content: Array.isArray(content) ? content.map((block) => shortBlock(block, at === undefined ? undefined : { message: raw.uuid, at })) : content } };
  }
  if (raw.type === "attachment" && raw.attachment?.type === "queued_command") {
    const { source_uuid: uuid, prompt, origin, timestamp } = raw.attachment;
    return { ...base, type: "user", uuid: uuid ?? raw.uuid, timestamp: timestamp ?? raw.timestamp, origin, message: { role: "user", content: prompt } };
  }
  if (raw.type === "system" && raw.subtype === "compact_boundary") return { ...base, subtype: raw.subtype, compact_metadata: { trigger: raw.compactMetadata?.trigger } };
  return null;
}

export function earlierEntry(raw: Json): EarlierEntry | null {
  if (typeof raw.uuid !== "string" || raw.isSidechain) return null;
  const { uuid, parentUuid, logicalParentUuid, type, subtype } = raw;
  const shown = shownMessage(raw);
  return { uuid, parentUuid, logicalParentUuid, type, subtype, message: shown?.type === type ? shown?.message : undefined, shown };
}

async function readEarlier(path: string): Promise<EarlierEntry[]> {
  const entries: EarlierEntry[] = [];
  await eachEntry(path, (raw) => {
    const entry = earlierEntry(raw);
    if (entry) entries.push(entry);
  });
  return entries;
}

export function earlierMessages(entries: EarlierEntry[], loaded: string[], extras: SessionExtra[]): Json[] {
  const leaf = loaded.at(-1);
  if (!leaf) return [];
  const known = new Set(loaded);
  const start = entries.findLastIndex((entry) => entry.subtype === "compact_boundary" && known.has(entry.uuid));
  if (start < 0) return [];
  const kept = new Set(transcriptChain(entries, leaf).map((entry) => entry.uuid));
  const waiting = new Map<string, SessionExtra[]>();
  for (const extra of extras) if (extra.after_uuid) waiting.set(extra.after_uuid, [...(waiting.get(extra.after_uuid) ?? []), extra]);
  const out: Json[] = [];
  for (const entry of entries.slice(0, start + 1)) {
    const { shown, uuid } = entry;
    if (shown && kept.has(uuid) && (entry.subtype === "compact_boundary" || !known.has(shown.uuid as string))) out.push(shown);
    if (out.length > 0) out.push(...(waiting.get(uuid) ?? []));
  }
  return out;
}

export async function loadEarlier(path: string, loaded: string[], extras: SessionExtra[]): Promise<Json[]> {
  return earlierMessages(await readEarlier(path), loaded, extras);
}

function isResult(message: Json): boolean {
  const content = message.message?.content;
  return Array.isArray(content) && content.some((block: Json) => block?.type === "tool_result");
}

export function sentByUser(message: Json): boolean {
  if (message.type !== "user" || isResult(message)) return false;
  const content = message.message?.content;
  const blocks: Json[] = Array.isArray(content) ? content : [{ type: "text", text: content }];
  const text = blocks.flatMap((block) => (block?.type === "text" ? [String(block.text ?? "")] : [])).join("\n");
  if (!text && !blocks.some((block) => block?.type === "image")) return false;
  if (NOT_SENT.test(text)) return false;
  if (/<command-name>[\s\S]*?<\/command-name>/.test(text)) return true;
  return speakerOf({ text, origin: message.origin }) === "user" && !plainPrompt(text).startsWith("[Request interrupted by user");
}

function mayShow(line: TalkLine): boolean {
  return line.bytes.includes('"type":"user"') || line.bytes.includes('"type":"assistant"') || line.bytes.includes('"queued_command"') || line.bytes.includes('"compact_boundary"');
}

function boundaryOf(talk: TalkFile, known: Set<string>): Promise<TalkLine | null> {
  return talk.lastWith('"compact_boundary"', talk.size, (line) => {
    const entry = entryIn(line);
    return entry?.subtype === "compact_boundary" && known.has(entry.uuid as string);
  });
}

function shownIn(line: TalkLine, known: Set<string>, pictures = false): Json | null {
  const entry = mayShow(line) ? entryIn(line) : null;
  const shown = entry && shownMessage(entry, pictures ? line.start : undefined);
  return shown && (shown.type === "system" || !known.has(shown.uuid as string)) ? shown : null;
}

function startsTurn(line: TalkLine, known: Set<string>): boolean {
  if (line.bytes.includes('"type":"tool_result"') || line.bytes.includes('"type":"assistant"')) return false;
  const shown = shownIn(line, known);
  return !!shown && (shown.type === "system" || sentByUser(shown));
}

export function earlierPage(path: string, loaded: string[], extras: SessionExtra[], count: number, before: number | null, pictures = false): Promise<EarlierPage> {
  return TalkFile.read(path, async (talk) => {
    const known = new Set(loaded);
    const from = before === null ? await boundaryOf(talk, known) : await talk.lineAt(before);
    if (!from) return { messages: [], before: null };
    const end = before ?? from.end;
    const kept = new Set<number>();
    let start = end;
    let shown = 0;
    let whole = true;
    for await (const line of talk.upFrom(from)) {
      if (line.start === before) continue;
      kept.add(line.start);
      start = line.start;
      if (mayShow(line)) shown += 1;
      whole = !(shown >= count && (shown >= count * LONGEST_PAGE || startsTurn(line, known))) && end - start < PAGE_BYTES;
      if (!whole) break;
    }
    const bytes = await talk.between(start, end);
    const waiting = new Map<number, SessionExtra[]>();
    const lineStart = (at: number) => (at === 0 ? 0 : bytes.lastIndexOf(10, at) + 1);
    for (const extra of extras) {
      const at = extra.after_uuid ? bytes.lastIndexOf(`"uuid":"${extra.after_uuid}"`) : -1;
      if (at >= 0) waiting.set(lineStart(at), [...(waiting.get(lineStart(at)) ?? []), extra]);
    }
    const messages: Json[] = [];
    for (let at = 0; at < bytes.length; ) {
      const newline = bytes.indexOf(10, at);
      const stop = newline < 0 ? bytes.length : newline;
      const line = { start: start + at, end: start + stop, bytes: bytes.subarray(at, stop) };
      const message = kept.has(line.start) || line.bytes.includes('"type":"tool_result"') ? shownIn(line, known, pictures) : null;
      if (message && (kept.has(line.start) || isResult(message))) messages.push(message);
      if (messages.length > 0 || !whole) messages.push(...(waiting.get(at) ?? []));
      at = stop + 1;
    }
    return { messages, before: whole ? null : start };
  });
}

function saidIn(shown: Json): string[] {
  if (shown.type !== "assistant" || shown.message.model === "<synthetic>" || !Array.isArray(shown.message.content)) return [];
  return shown.message.content.flatMap((block: Json) => (block?.type === "text" ? [String(block.text ?? "")] : []));
}

async function countHead(talk: TalkFile, boundary: TalkLine, known: Set<string>): Promise<CountedHead> {
  const said: CountedHead["said"] = [];
  let sent = 0;
  let left = SAID_CHARS;
  for await (const line of talk.upFrom(boundary)) {
    if (opening(line).includes('"type":"tool_result"')) continue;
    const answer = line.bytes.includes('"type":"assistant"');
    const shown = !answer || (left > 0 && line.bytes.includes('"type":"text"')) ? shownIn(line, known) : null;
    if (!shown) continue;
    if (sentByUser(shown)) sent += 1;
    const texts = saidIn(shown);
    if (texts.length === 0) continue;
    said.unshift([line.start, line.end]);
    for (const text of texts) left -= text.length;
  }
  return { sent, said };
}

export function earlierHead(path: string, loaded: string[], memory: HeadMemory | null = null): Promise<EarlierHead> {
  return TalkFile.read(path, async (talk) => {
    const known = new Set(loaded);
    const boundary = await boundaryOf(talk, known);
    if (!boundary) return { messages: [], sent: 0, said: [] };
    const uuid = entryIn(boundary)!.uuid as string;
    const kept = await memory?.recall(path, uuid, boundary.start, loaded);
    const { sent, said } = kept ?? (await countHead(talk, boundary, known));
    if (!kept) void memory?.keep(path, uuid, boundary.start, loaded, { sent, said });
    const texts: string[] = [];
    for (const [start, end] of said) {
      const shown = shownIn({ start, end, bytes: await talk.between(start, end) }, known);
      if (shown) texts.push(...saidIn(shown));
    }
    return { messages: [], sent, said: texts };
  });
}

export function earlierPicture(path: string, ask: PictureAsk): Promise<{ media_type: string; data: string } | null> {
  return TalkFile.read(path, async (talk) => {
    const isAsked = (line: TalkLine) => entryIn(line)?.uuid === ask.message;
    const near = ask.at === null ? null : await talk.lineAt(ask.at);
    const line = near && isAsked(near) ? near : await talk.lastWith(`"uuid":"${ask.message}"`, talk.size, isAsked);
    return line ? pictureOf(entryIn(line)!, ask) : null;
  });
}
