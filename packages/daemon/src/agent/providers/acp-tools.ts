import { tr } from "@handler/shared/i18n";
import { hunksBetween, type Hunk } from "./patch.js";
import type { ResultPart } from "./talk-writer.js";

type Json = Record<string, any>;

export interface ShownTool {
  id: string;
  name: string;
  input: Record<string, unknown>;
  hunks: Hunk[] | null;
  rest: Record<string, unknown>;
}

const PATHS = ["file_path", "filePath", "path", "absolute_path"];
const COMMANDS = ["command", "cmd", "script"];
const FOLDERS = ["cwd", "workdir", "working_directory", "workingDirectory", "directory"];
const PLAIN_WORD = /^[\w@%+=:,./-]+$/;

function typed(words: unknown[]): string {
  return words.map((word) => (typeof word === "string" ? (PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`) : JSON.stringify(word))).join(" ");
}

function commandIn(raw: Json): { text: string; keys: string[] } | null {
  const key = COMMANDS.find((name) => (typeof raw[name] === "string" && raw[name]) || (Array.isArray(raw[name]) && raw[name].length > 0));
  if (!key) return null;
  const command = Array.isArray(raw[key]) ? typed(raw[key]) : String(raw[key]);
  if (!Array.isArray(raw.args)) return { text: command, keys: [key] };
  return { text: [command, ...(raw.args.length > 0 ? [typed(raw.args)] : [])].join(" "), keys: [key, "args"] };
}

function without(raw: Json, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(raw).filter(([key, value]) => !keys.includes(key) && value !== null && value !== undefined));
}

export function bare(title: string): string {
  return title.trim().replace(/^`([\s\S]*)`$/, "$1");
}

function textIn(raw: Json, keys: string[]): string | null {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "string" && value) return value;
  }
  return null;
}

export function mergeCall(before: Json | undefined, update: Json): Json {
  const next: Json = { ...(before ?? {}) };
  for (const [key, value] of Object.entries(update)) if (value !== undefined && value !== null && key !== "sessionUpdate") next[key] = value;
  return next;
}

export function shownTools(call: Json): ShownTool[] {
  const id = String(call.toolCallId);
  const title = bare(String(call.title ?? call.name ?? tr("agent.tool")));
  const given = call.rawInput;
  const raw: Json = given === undefined || given === null ? {} : typeof given === "object" && !Array.isArray(given) ? given : { input: given };
  const content = (call.content ?? []) as Json[];
  const path = call.locations?.[0]?.path ?? textIn(raw, PATHS);
  const diffs = content.filter((part) => part.type === "diff");
  if (diffs.length > 0) {
    return diffs.map((diff, index) => ({
      id: index === 0 ? id : `${id}#${index}`,
      name: diff.oldText === null || diff.oldText === undefined ? "Write" : "Edit",
      input: { file_path: String(diff.path) },
      hunks: hunksBetween(String(diff.oldText ?? ""), String(diff.newText ?? "")),
      rest: {},
    }));
  }
  const one = (name: string, input: Record<string, unknown>, shown: string[] = Object.keys(raw)): ShownTool[] => [{ id, name, input, hunks: null, rest: without(raw, shown) }];
  const pathKeys = PATHS.filter((key) => raw[key] === path);
  switch (call.kind) {
    case "execute": {
      const command = commandIn(raw);
      const folder = textIn(raw, FOLDERS);
      const described = typeof raw.description === "string" ? { description: raw.description } : {};
      return one("Bash", { command: command?.text ?? title, ...described, ...(folder ? { cwd: folder } : {}) }, [...(command?.keys ?? []), ...Object.keys(described), ...FOLDERS.filter((key) => raw[key] === folder)]);
    }
    case "read":
      return path ? one("Read", { file_path: String(path) }, pathKeys) : one(title, raw);
    case "edit":
      return path ? one("Edit", { file_path: String(path) }, pathKeys) : one(title, raw);
    case "search": {
      const pattern = textIn(raw, ["pattern", "query", "regex"]);
      return one("Grep", { pattern: pattern ?? title, ...(path ? { path: String(path) } : {}) }, [...pathKeys, ...["pattern", "query", "regex"].filter((key) => raw[key] === pattern)]);
    }
    case "fetch": {
      if (typeof raw.query === "string") return one("WebSearch", { query: raw.query }, ["query"]);
      const url = textIn(raw, ["url", "uri"]);
      return one("WebFetch", { url: url ?? title }, ["url", "uri"].filter((key) => raw[key] === url));
    }
    default:
      return one(title, raw);
  }
}

export function resultOf(call: Json): ResultPart[] {
  const parts = ((call.content ?? []) as Json[]).flatMap((part): ResultPart[] => {
    const block = part.type === "content" ? (part.content as Json | undefined) : undefined;
    if (block?.type === "text") return [{ text: String(block.text) }];
    if (block?.type === "image" && block.data) return [{ image: { media_type: String(block.mimeType), data: String(block.data) } }];
    if (block?.type === "resource_link") return [{ text: String(block.uri) }];
    if (block?.type === "resource" && typeof block.resource?.text === "string") return [{ text: block.resource.text }];
    return [];
  });
  if (parts.length > 0) return parts;
  const raw = call.rawOutput;
  if (raw === undefined || raw === null) return [];
  if (typeof raw === "string") return [{ text: raw }];
  const text = textIn(raw as Json, ["output", "stdout", "text", "content"]);
  return [{ text: text ?? JSON.stringify(raw, null, 2) }];
}
