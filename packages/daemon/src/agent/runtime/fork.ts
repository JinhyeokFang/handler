import { tr } from "@handler/shared/i18n";
import { speakerOf } from "@handler/shared";
import { createReadStream } from "node:fs";
import type { AgentUiForkInfo } from "@handler/shared";
import { PLAN_CALL, PLAN_TOOLS } from "./plan.js";

interface Block {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}

export interface TranscriptEntry {
  uuid: string;
  parentUuid: string | null;
  logicalParentUuid?: string | null;
  type: string;
  subtype?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string };
  timestamp?: string;
  message?: { id?: string; content?: string | Block[] };
  toolUseResult?: unknown;
}

export interface ForkSource {
  sessionId: string | null;
  path: string | null;
  limit: string | null;
  running: boolean;
  approvals: string[];
  queued: number;
  tasks: string[];
}

export interface ForkPoint {
  at: string | null;
  compacted: boolean;
  draft: string | null;
  kept: Set<string>;
  coverage: Pick<AgentUiForkInfo, "busy" | "prompts" | "last" | "left">;
}

export class ForkPointError extends Error {}

const PREVIEW_CHARS = 160;
const NOT_A_PROMPT = /^\s*(\[Request interrupted by user|<(task-notification|local-command|bash-stdout|bash-stderr|system-reminder)[\s>-])/;

const READ_CHUNK = 1024 * 1024;

export async function eachEntry(path: string, visit: (entry: Record<string, any>) => void, { start = 0, whole = false } = {}): Promise<number> {
  const read = (line: string) => {
    if (!line.includes('"uuid"')) return;
    let entry: Record<string, any>;
    try {
      entry = JSON.parse(line) as Record<string, any>;
    } catch {
      return;
    }
    if (typeof entry.uuid === "string" && !entry.isSidechain) visit(entry);
  };
  let end = start;
  let at = start;
  let rest: Buffer[] = [];
  for await (const chunk of createReadStream(path, { start, highWaterMark: READ_CHUNK }) as AsyncIterable<Buffer>) {
    const cut = chunk.lastIndexOf(10) + 1;
    at += chunk.length;
    if (cut === 0) {
      rest.push(chunk);
      continue;
    }
    end = at - chunk.length + cut;
    for (const line of Buffer.concat([...rest, chunk.subarray(0, cut)]).toString("utf8").split("\n")) read(line);
    rest = [chunk.subarray(cut)];
  }
  if (!whole) read(Buffer.concat(rest).toString("utf8"));
  return end;
}

export function lightEntry(entry: TranscriptEntry, planCalls: Set<string>): TranscriptEntry {
  const { uuid, parentUuid, logicalParentUuid, type, subtype, isMeta, isCompactSummary, origin, timestamp, message, toolUseResult } = entry;
  let planned = false;
  const lightBlock = (block: Block): Block => {
    if (block.type === "text") return { type: block.type, text: block.text };
    if (block.type === "tool_use") {
      const plan = PLAN_TOOLS.has(block.name ?? "");
      if (plan && block.id) planCalls.add(block.id);
      return { type: block.type, id: block.id, name: block.name, ...(plan ? { input: block.input } : {}) };
    }
    if (block.type === "tool_result") {
      const plan = planCalls.has(block.tool_use_id ?? "");
      planned ||= plan;
      return { type: block.type, tool_use_id: block.tool_use_id, ...(plan ? { is_error: block.is_error, content: block.content } : {}) };
    }
    return { type: block.type };
  };
  const content = Array.isArray(message?.content) ? message.content.map(lightBlock) : message?.content;
  return { uuid, parentUuid, logicalParentUuid, type, subtype, isMeta, isCompactSummary, origin, timestamp, message: message && { id: message.id, content }, ...(planned ? { toolUseResult } : {}) };
}

export async function readTranscript(path: string): Promise<TranscriptEntry[]> {
  const entries: TranscriptEntry[] = [];
  const planCalls = new Set<string>();
  try {
    await eachEntry(path, (entry) => entries.push(lightEntry(entry as TranscriptEntry, planCalls)));
  } catch {
    return [];
  }
  return entries;
}

const SCAN_CHUNK = 4 * 1024 * 1024;
const LOST_FIELD_MARKERS = ['"sentAtMs"', '"isApiErrorMessage":true'].map((marker) => Buffer.from(marker));

export function errorFields(entry: Record<string, unknown>): Record<string, unknown> {
  const { error, apiError, apiErrorParams } = entry;
  return { ...(error ? { error } : {}), ...(apiError ? { api_error: apiError, api_error_params: apiErrorParams } : {}) };
}

function keepLostFields(line: string, fields: Map<string, Record<string, unknown>>): void {
  try {
    const entry = JSON.parse(line) as { type?: string; uuid?: string; sentAtMs?: unknown; isApiErrorMessage?: boolean };
    if (!entry.uuid) return;
    if (entry.type === "user" && typeof entry.sentAtMs === "number") fields.set(entry.uuid, { timestamp: new Date(entry.sentAtMs).toISOString() });
    else if (entry.type === "assistant" && entry.isApiErrorMessage) fields.set(entry.uuid, errorFields(entry));
  } catch {
    return;
  }
}

export async function scanTranscript(path: string): Promise<{ lost: Map<string, Record<string, unknown>>; usesPlan: boolean }> {
  const lost = new Map<string, Record<string, unknown>>();
  let usesPlan = false;
  const scan = (block: Buffer) => {
    usesPlan ||= PLAN_CALL.test(block.toString("latin1"));
    for (const marker of LOST_FIELD_MARKERS) {
      for (let at = block.indexOf(marker); at >= 0; ) {
        const newline = block.indexOf(10, at);
        const end = newline < 0 ? block.length : newline;
        keepLostFields(block.toString("utf8", block.lastIndexOf(10, at) + 1, end), lost);
        at = block.indexOf(marker, end);
      }
    }
  };
  try {
    let rest: Buffer[] = [];
    for await (const chunk of createReadStream(path, { highWaterMark: SCAN_CHUNK }) as AsyncIterable<Buffer>) {
      const cut = chunk.lastIndexOf(10) + 1;
      if (cut === 0) {
        rest.push(chunk);
        continue;
      }
      scan(Buffer.concat([...rest, chunk.subarray(0, cut)]));
      rest = [chunk.subarray(cut)];
    }
    scan(Buffer.concat(rest));
  } catch {
    return { lost, usesPlan };
  }
  return { lost, usesPlan };
}

function blocks(entry: TranscriptEntry): Block[] {
  const content = entry.message?.content;
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content : [];
}

function textOf(entry: TranscriptEntry): string {
  return blocks(entry)
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n")
    .trim();
}

function spokenText(entry: TranscriptEntry): string {
  const text = textOf(entry);
  const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1]?.trim();
  if (!command) return text;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim();
  return `${command.startsWith("/") ? "" : "/"}${command}${args ? ` ${args}` : ""}`;
}

function toolUses(entry: TranscriptEntry): Block[] {
  return entry.type === "assistant" ? blocks(entry).filter((block) => block.type === "tool_use") : [];
}

function toolResults(entry: TranscriptEntry): string[] {
  return entry.type === "user" ? blocks(entry).flatMap((block) => (block.type === "tool_result" && block.tool_use_id ? [block.tool_use_id] : [])) : [];
}

function isPrompt(entry: TranscriptEntry): boolean {
  if (entry.type !== "user" || entry.isMeta || entry.isCompactSummary || toolResults(entry).length > 0) return false;
  const text = textOf(entry);
  if (NOT_A_PROMPT.test(text)) return false;
  return text.length > 0 || blocks(entry).some((block) => block.type === "image");
}

function holdsPoint(entry: TranscriptEntry): boolean {
  if (entry.type === "user") return true;
  return entry.type === "assistant" && (textOf(entry).length > 0 || toolUses(entry).length > 0);
}

function chainFrom(entries: TranscriptEntry[], leaf: string): TranscriptEntry[] {
  const places = new Map(entries.map((entry, index) => [entry.uuid, index]));
  const chain: TranscriptEntry[] = [];
  const seen = new Set<string>();
  for (let at = places.get(leaf); at !== undefined; ) {
    const entry = entries[at];
    if (!entry || seen.has(entry.uuid)) break;
    seen.add(entry.uuid);
    chain.push(entry);
    const parent = entry.parentUuid ?? entry.logicalParentUuid;
    const before = parent ? places.get(parent) : undefined;
    at = before ?? (entry.subtype === "compact_boundary" ? at - 1 : undefined);
  }
  return chain.reverse();
}

export function keptUuids(entries: TranscriptEntry[], leaf: string): Set<string> {
  const chain = chainFrom(entries, leaf);
  const kept = new Set(chain.map((entry) => entry.uuid));
  const tools = new Set(chain.flatMap(toolUses).map((block) => block.id));
  for (const entry of entries) if (toolResults(entry).some((id) => tools.has(id))) kept.add(entry.uuid);
  return kept;
}

export function transcriptChain<T extends TranscriptEntry>(entries: T[], leaf: string): T[] {
  const kept = keptUuids(entries, leaf);
  return entries.filter((entry) => kept.has(entry.uuid));
}

function settled(chain: TranscriptEntry[], results: Set<string>): { chain: TranscriptEntry[]; unfinished: string[] } {
  let end = chain.length;
  const last = chain.findLastIndex((entry) => entry.type === "assistant");
  const unfinished: string[] = [];
  if (last >= 0 && !chain.slice(last + 1).some(isPrompt)) {
    const messageId = chain[last]!.message?.id;
    const calls = chain.flatMap((entry, index) => (index === last || (messageId && entry.message?.id === messageId) ? toolUses(entry).map((block) => ({ index, block })) : []));
    unfinished.push(...calls.filter(({ block }) => !results.has(block.id ?? "")).map(({ block }) => block.name ?? "tool"));
    if (unfinished.length > 0) end = calls[0]!.index;
  }
  while (end > 0 && !holdsPoint(chain[end - 1]!)) end -= 1;
  return { chain: chain.slice(0, end), unfinished };
}

function preview(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS - 1)}…` : line;
}

function lastSpoken(chain: TranscriptEntry[]): AgentUiForkInfo["last"] {
  const entry = chain.findLast((item) => (isPrompt(item) && speakerOf({ text: textOf(item), origin: item.origin }) === "user") || (item.type === "assistant" && textOf(item).length > 0));
  if (!entry) return null;
  return { role: entry.type === "user" ? "user" : "assistant", text: preview(spokenText(entry)) };
}

export function forkPoint(entries: TranscriptEntry[], source: Omit<ForkSource, "sessionId" | "path">, messageUuid: string | null): ForkPoint {
  const leaf = source.limit ?? entries.findLast((entry) => entry.type === "user" || entry.type === "assistant")?.uuid ?? null;
  const whole = leaf ? chainFrom(entries, leaf) : [];
  const results = new Set(entries.flatMap(toolResults));
  const total = whole.filter(isPrompt).length;
  let chain = whole;
  let draft: string | null = null;
  let images = 0;
  if (messageUuid) {
    const index = whole.findIndex((entry) => entry.uuid === messageUuid);
    if (index < 0) throw new ForkPointError(tr("agent.you_cant_duplicate_from_this_message"));
    const picked = whole[index]!;
    if (picked.type === "user") {
      draft = spokenText(picked);
      images = blocks(picked).filter((block) => block.type === "image").length;
      chain = whole.slice(0, index);
    } else chain = whole.slice(0, index + 1);
  }
  const cut = settled(chain, results);
  const at = cut.chain.at(-1)?.uuid ?? null;
  const prompts = cut.chain.filter(isPrompt).length;
  const position = at ? entries.findIndex((entry) => entry.uuid === at) : -1;
  const live = messageUuid === null;
  return {
    at,
    compacted: at !== null && entries.slice(position + 1).some((entry) => entry.subtype === "compact_boundary"),
    draft,
    kept: at ? keptUuids(entries, at) : new Set(),
    coverage: {
      busy: source.running || source.approvals.length > 0,
      prompts,
      last: lastSpoken(cut.chain),
      left: {
        tools: cut.unfinished,
        answer: live && source.running && cut.unfinished.length === 0 && source.approvals.length === 0,
        approvals: live ? source.approvals.length : 0,
        queued: live ? source.queued : 0,
        tasks: live ? source.tasks : [],
        prompts: total - prompts,
        images,
      },
    },
  };
}

export function leftText(left: AgentUiForkInfo["left"]): string[] {
  const parts: string[] = [];
  if (left.tools.length > 0) parts.push(tr(left.approvals > 0 ? "agent.tools_waiting_for_approval" : "agent.unfinished_tools", { count: left.tools.length, tools: [...new Set(left.tools)].join(", ") }));
  else if (left.approvals > 0) parts.push(tr("agent.prompt_waiting_for_an_answer", { approvals: left.approvals }));
  if (left.answer) parts.push(tr("agent.the_answer_being_written"));
  if (left.queued > 0) parts.push(tr("agent.queued_message", { queued: left.queued }));
  if (left.tasks.length > 0) parts.push(tr("agent.background_task", { count: left.tasks.length, tasks: left.tasks.join(", ") }));
  if (left.prompts > 0) parts.push(tr("agent.later_request_and_their_answers", { prompts: left.prompts }));
  if (left.images > 0) parts.push(tr("agent.image_attached_to_the_selected_message", { images: left.images }));
  return parts;
}

export function forkNote(name: string, info: Pick<AgentUiForkInfo, "busy" | "left">, fromMessage: boolean): string {
  const left = leftText(info.left);
  const lines = [tr(fromMessage ? "agent.duplicated_up_to_message" : "agent.duplicated", { name })];
  if (left.length > 0) lines.push(tr(info.busy && !fromMessage ? "agent.not_carried_over_busy" : "agent.not_carried_over", { left: left.join(", ") }));
  return lines.join("\n");
}

export function cloneName(name: string, taken: Set<string>): string {
  const base = name.replace(/ \((?:복제|copy)(?: \d+)?\)$/, "");
  const first = tr("agent.copy_name", { name: base });
  if (!taken.has(first)) return first;
  let number = 2;
  while (taken.has(tr("agent.copy_name_numbered", { name: base, number }))) number += 1;
  return tr("agent.copy_name_numbered", { name: base, number });
}
