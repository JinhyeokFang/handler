import { homedir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";

export interface OpenedFile {
  path: string;
  from: number | null;
  to: number | null;
  whole: boolean;
}

export interface Opened {
  files: OpenedFile[];
  text: string;
}

const FILES_PER_CALL = 8;
const COMMAND_CHARS = 20_000;
const SHOWN_CHARS = 200_000;
const NOTHING: Opened = { files: [], text: "" };
const WORDS = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(&&|\|\||[;|\n])|((?:[^\s"';|&\\]|\\.|&(?!&))+)/g;
const NAME = /^[^\s*?<>{}$`"'|]+\/?[^\s*?<>{}$`"'|/]*\.[A-Za-z][A-Za-z0-9]{0,9}$/;
const SKIPPED = /[\\/](?:node_modules|dist|build|\.git)[\\/]|^\/(?:tmp|private|dev|var)\//;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function under(cwd: string, path: string): string {
  const full = path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
  return normalize(isAbsolute(full) ? full : join(cwd, full));
}

export function shownText(response: unknown): string {
  if (typeof response === "string") return response.slice(0, SHOWN_CHARS);
  if (Array.isArray(response)) return response.map((block) => String(record(block).text ?? "")).join("\n").slice(0, SHOWN_CHARS);
  const { stdout, content, file } = record(response);
  if (typeof stdout === "string") return stdout.slice(0, SHOWN_CHARS);
  if (file) return shownText(record(file).content);
  return content === undefined ? "" : shownText(content);
}

function readRange(words: string[]): { from: number | null; to: number | null } {
  for (const word of words) {
    const range = /^(\d+),(\d+)p$/.exec(word);
    if (range) return { from: Number(range[1]), to: Number(range[2]) };
  }
  return { from: null, to: null };
}

export function filesInCommand(command: string, cwd: string): OpenedFile[] {
  const found = new Map<string, OpenedFile>();
  const values = new Map<string, string>();
  let here = cwd;
  let words: string[] = [];
  const close = () => {
    const [name, ...rest] = words;
    words = [];
    if (!name) return;
    const set = /^([A-Za-z_]\w*)=(.*)$/.exec(name);
    if (set) values.set(set[1]!, set[2]!);
    if (name === "cd" && rest[0]) {
      here = under(here, rest[0]);
      return;
    }
    let base = here;
    const range = name === "sed" ? readRange(rest) : { from: null, to: null };
    for (const [at, word] of rest.entries()) {
      if (rest[at - 1] === "-C" && name === "git") {
        base = under(here, word);
        continue;
      }
      if (word.startsWith("-") || word.includes("://") || word.length > 400) continue;
      const bare = word.replace(/:\d+(?:[:,-]\d+)?$/, "").replace(/^[\w./@^~-]+:(?=[\w.@[(])/, "");
      if (!NAME.test(bare)) continue;
      const path = under(base, bare);
      if (!SKIPPED.test(path) && !found.has(path)) found.set(path, { path, ...range, whole: name === "cat" || word !== bare });
    }
  };
  for (const [, double, single, end, plain] of command.slice(0, COMMAND_CHARS).matchAll(WORDS)) {
    if (end) close();
    else words.push((double ?? single ?? plain ?? "").replace(/\$\{?([A-Za-z_]\w*)\}?/g, (whole, key: string) => values.get(key) ?? whole));
  }
  close();
  return [...found.values()].slice(0, FILES_PER_CALL);
}

export function openedFiles(tool: string, input: unknown, response: unknown, cwd: string): Opened {
  const asked = record(input);
  if (tool === "Bash") {
    const files = typeof asked.command === "string" ? filesInCommand(asked.command, cwd) : [];
    return files.length > 0 ? { files, text: shownText(response) } : NOTHING;
  }
  const target = tool === "Grep" ? asked.path : asked.file_path;
  if (typeof target !== "string" || !NAME.test(target)) return NOTHING;
  const path = under(cwd, target);
  if (SKIPPED.test(path)) return NOTHING;
  if (tool === "Read") {
    const file = record(record(response).file);
    const from = number(file.startLine) ?? number(asked.offset) ?? 1;
    const lines = number(file.numLines) ?? number(asked.limit);
    const total = number(file.totalLines);
    return { files: [{ path, from, to: lines === null ? null : from + lines - 1, whole: from === 1 && total !== null && lines === total }], text: shownText(response) };
  }
  if (tool === "Edit") return { files: [{ path, from: null, to: null, whole: false }], text: [asked.old_string, asked.new_string].filter((part) => typeof part === "string").join("\n") };
  if (tool === "Write") return { files: [{ path, from: null, to: null, whole: true }], text: typeof asked.content === "string" ? asked.content.slice(0, SHOWN_CHARS) : "" };
  return tool === "Grep" ? { files: [{ path, from: null, to: null, whole: false }], text: shownText(response) } : NOTHING;
}
