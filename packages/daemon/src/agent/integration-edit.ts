import { accessSync, constants, existsSync, lstatSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { os } from "@handler/shared";
import { windowsHookCommand } from "../windows/agent-hook.js";

export type Json = Record<string, unknown>;

export class IntegrationError extends Error {}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function quoted(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function hookCommand(path: string, action: string | null): string {
  if (os.name === "windows") return windowsHookCommand(path, action);
  return `bash ${quoted(path)}${action === null ? "" : ` ${action}`}`;
}

function realTarget(path: string): string {
  let current = path;
  for (let step = 0; step < 40; step++) {
    const info = lstatSync(current, { throwIfNoEntry: false });
    if (!info) return current;
    if (!info.isSymbolicLink()) {
      if (!info.isFile()) throw new IntegrationError(`cannot update ${path}: config is not a regular file`);
      return current;
    }
    const link = readlinkSync(current);
    current = isAbsolute(link) ? link : join(dirname(current), link);
  }
  throw new IntegrationError(`cannot update ${path}: too many symbolic links`);
}

export function checkConfig(path: string): void {
  const info = statSync(path, { throwIfNoEntry: false });
  if (info?.isFile() && info.nlink > 1) throw new IntegrationError(`cannot update ${path}: config has multiple hard links; use a separate file or a symlink before retrying`);
  realTarget(path);
}

export function writeConfig(path: string, text: string): void {
  checkConfig(path);
  const target = realTarget(path);
  const before = statSync(target, { throwIfNoEntry: false });
  if (before) accessSync(target, constants.R_OK | constants.W_OK);
  const temp = join(dirname(target), `.handler-config-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(temp, text, { flag: "wx", mode: before ? before.mode & 0o777 : 0o666 });
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function readJson(path: string, fallback: Json): unknown {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new IntegrationError(`failed to parse ${path}: ${(error as Error).message}`);
  }
}

export function writeJson(path: string, value: unknown, ending = ""): void {
  writeConfig(path, `${JSON.stringify(value, null, 2)}${ending}`);
}

export function objectAt(value: unknown, path: string, name: string): Json {
  if (!isObject(value)) throw new IntegrationError(`${name} at ${path} must be a JSON object`);
  return value;
}

export function hooksOf(root: Json, path: string, name: string, create: boolean): Json | null {
  if (root.hooks === undefined) {
    if (!create) return null;
    root.hooks = {};
  }
  return objectAt(root.hooks, path, `${name} hooks`);
}

function entriesOf(hooks: Json, event: string, create: boolean): unknown[] | null {
  if (hooks[event] === undefined) {
    if (!create) return null;
    hooks[event] = [];
  }
  if (!Array.isArray(hooks[event])) throw new IntegrationError(`hook entries for ${event} must be an array`);
  return hooks[event];
}

const runs = (hook: unknown, command: string): boolean => isObject(hook) && hook.type === "command" && hook.command === command;

export function addGroup(hooks: Json, event: string, command: string, timeout: number, matcher: string | null, extra: Json = {}): void {
  const entries = entriesOf(hooks, event, true)!;
  if (entries.some((entry) => isObject(entry) && Array.isArray(entry.hooks) && entry.hooks.some((hook) => runs(hook, command)))) return;
  entries.push({ ...(matcher === null ? {} : { matcher }), hooks: [{ type: "command", command, timeout, ...extra }] });
}

export function dropGroup(hooks: Json, event: string, command: string): boolean {
  const entries = entriesOf(hooks, event, false);
  if (!entries) return false;
  let removed = false;
  const kept = entries.filter((entry) => {
    if (!isObject(entry) || !Array.isArray(entry.hooks)) return true;
    const left = entry.hooks.filter((hook) => !runs(hook, command));
    removed ||= left.length !== entry.hooks.length;
    entry.hooks = left;
    return left.length > 0;
  });
  keep(hooks, event, kept);
  return removed;
}

function keep(hooks: Json, event: string, entries: unknown[]): void {
  if (entries.length > 0) hooks[event] = entries;
  else delete hooks[event];
}

export function dropEntries(hooks: Json, event: string, matches: (entry: Json) => boolean): boolean {
  const entries = entriesOf(hooks, event, false);
  if (!entries) return false;
  const kept = entries.filter((entry) => !isObject(entry) || !matches(entry));
  keep(hooks, event, kept);
  return kept.length !== entries.length;
}

export function addEntry(hooks: Json, event: string, entry: Json, same: (entry: Json) => boolean): void {
  const entries = entriesOf(hooks, event, true)!;
  if (!entries.some((each) => isObject(each) && same(each))) entries.push(entry);
}

function joined(lines: string[], ended: boolean): string {
  const text = lines.join("\n");
  return ended || text.length === 0 ? `${text}\n` : text;
}

function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function codexConfig(text: string): string {
  const lines = linesOf(text);
  let inFeatures = false;
  let header = -1;
  let hooks = -1;
  const old: number[] = [];
  lines.forEach((line, index) => {
    const table = /^\s*(\[\[.*?\]\]|\[.*?\])\s*(?:#.*)?$/.exec(line)?.[1];
    if (table) {
      inFeatures = table === "[features]";
      if (inFeatures && header < 0) header = index;
    } else if (inFeatures && /^\s*codex_hooks\s*=/.test(line)) old.push(index);
    else if (inFeatures && /^\s*hooks\s*=/.test(line)) hooks = index;
  });
  if (hooks >= 0) lines[hooks] = "hooks = true";
  for (const index of old.reverse()) lines.splice(index, 1);
  if (hooks >= 0) return joined(lines, text.endsWith("\n"));
  if (header >= 0) {
    lines.splice(header + 1, 0, "hooks = true");
    return joined(lines, text.endsWith("\n"));
  }
  const before = text.replace(/\n+$/, "");
  return `${before.length > 0 ? `${before}\n\n` : ""}[features]\nhooks = true\n`;
}

const KIMI_BEGIN = "# >>> handler kimi integration";
const KIMI_END = "# <<< handler kimi integration";
const KIMI_ASK = "^AskUserQuestion$";
const KIMI_HOOKS: [string, string | null, string][] = [
  ["SessionStart", null, "session"],
  ["UserPromptSubmit", null, "working"],
  ["PreToolUse", "^(?!AskUserQuestion$).*$", "working"],
  ["PreToolUse", KIMI_ASK, "blocked"],
  ["PostToolUse", KIMI_ASK, "working"],
  ["PostToolUseFailure", KIMI_ASK, "working"],
  ["SubagentStart", null, "working"],
  ["PreCompact", null, "working"],
  ["PermissionRequest", null, "blocked"],
  ["PermissionResult", null, "working"],
  ["Stop", null, "idle"],
  ["Interrupt", null, "idle"],
];

export function withoutKimi(text: string): string {
  const lines: string[] = [];
  let inside = false;
  let found = false;
  for (const line of linesOf(text)) {
    if (line.trim() === KIMI_BEGIN) {
      inside = true;
      found = true;
    } else if (inside) inside = line.trim() !== KIMI_END;
    else lines.push(line);
  }
  if (!found) return text;
  const rest = joined(lines, text.endsWith("\n")).replace(/\n{2,}$/, "\n");
  return rest === "\n" ? "" : rest;
}

export function withKimi(text: string, hookPath: string): string {
  const before = withoutKimi(text).replace(/\n+$/, "");
  const tables = KIMI_HOOKS.map(([event, matcher, action]) => `[[hooks]]\nevent = ${JSON.stringify(event)}\n${matcher === null ? "" : `matcher = ${JSON.stringify(matcher)}\n`}command = ${JSON.stringify(hookCommand(hookPath, action))}\ntimeout = 10\n\n`);
  return `${before.length > 0 ? `${before}\n\n` : ""}${KIMI_BEGIN}\n${tables.join("")}${KIMI_END}\n`;
}

const HERMES_PLUGIN = "handler-agent-state";

function yamlComment(line: string): string {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (quote === '"' && ch === "\\") i++;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]!))) return line.slice(i);
  }
  return "";
}

function yamlBare(line: string): string {
  const comment = yamlComment(line);
  return comment ? line.slice(0, line.length - comment.length).trimEnd() : line.trimEnd();
}

function yamlIndent(line: string): number | null {
  const text = line.trimStart();
  return text === "" || text.startsWith("#") ? null : line.length - text.length;
}

function yamlKey(line: string): { key: string; value: string } | null {
  const match = /^([^\s#-][^:]*):(.*)$/.exec(yamlBare(line).trimStart());
  return match ? { key: match[1]!.trim(), value: match[2]!.trim() } : null;
}

const yamlNode = (value: string): string => value.replace(/^(?:[&!]\S*\s*)+/, "");
const yamlScalar = (value: string): string => yamlBare(value).trim().replace(/^(['"])(.*)\1$/, "$2");

function flowItems(value: string): string[] | null {
  const inner = /^\[(.*)\]$/.exec(yamlNode(value))?.[1];
  if (inner === undefined) return null;
  return inner.trim() === "" ? [] : (inner.match(/(?:"(?:\\.|[^"])*"|'[^']*'|[^,])+/g) ?? []).map((item) => item.trim());
}

export function hermesPlugin(text: string, enabled: boolean): string {
  const lines = linesOf(text);
  const ended = text.endsWith("\n");
  const top = lines.findIndex((line) => yamlIndent(line) === 0 && yamlKey(line)?.key === "plugins");
  if (top < 0) {
    if (!enabled) return text;
    const before = text.replace(/\n+$/, "");
    return `${before.length > 0 ? `${before}\n` : ""}plugins:\n  enabled:\n    - ${HERMES_PLUGIN}\n`;
  }
  const next = lines.findIndex((line, index) => index > top && yamlIndent(line) === 0 && yamlKey(line) !== null);
  const end = next < 0 ? lines.length : next;
  const isItem = (line: string) => /^\s*-(\s|$)/.test(line);
  const first = lines.findIndex((line, index) => index > top && index < end && yamlIndent(line) !== null);
  const flat = first >= 0 && isItem(lines[first]!);
  const inner = (first >= 0 ? yamlIndent(lines[first]!) : 0) || 2;
  const enabledAt = flat ? -1 : lines.findIndex((line, index) => index > top && index < end && yamlIndent(line) === inner && yamlKey(line)?.key === "enabled");
  const topFlow = flowItems(yamlKey(lines[top]!)!.value);
  if (enabledAt < 0 && !flat && !topFlow) {
    if (!enabled) return text;
    const pad = " ".repeat(inner);
    lines.splice(top + 1, 0, `${pad}enabled:`, `${pad}  - ${HERMES_PLUGIN}`);
    return joined(lines, ended);
  }
  const at = enabledAt >= 0 ? enabledAt : top;
  const indent = enabledAt >= 0 ? inner : 0;
  const value = yamlKey(lines[at]!)!.value;
  const flow = flowItems(value);
  if (flow) {
    const has = flow.some((item) => yamlScalar(item) === HERMES_PLUGIN);
    if (has === enabled) return text;
    const items = enabled ? [HERMES_PLUGIN, ...flow] : flow.filter((item) => yamlScalar(item) !== HERMES_PLUGIN);
    const comment = yamlComment(lines[at]!);
    const bare = yamlBare(lines[at]!);
    const head = bare.slice(0, bare.length - yamlNode(value).length).trimEnd();
    const tail = comment ? ` ${comment.trimEnd()}` : "";
    lines.splice(at, 1, ...(items.length === 0 ? [`${head} []${tail}`] : [`${head}${tail}`, ...items.map((item) => `${" ".repeat(indent)}  - ${item}`)]));
    return joined(lines, ended);
  }
  const stop = lines.findIndex((line, index) => {
    const depth = yamlIndent(line);
    return index > at && index < end && depth !== null && (depth < indent || (depth === indent && !isItem(line)));
  });
  const last = stop < 0 ? end : stop;
  const firstItem = lines.findIndex((line, index) => index > at && index < last && yamlIndent(line) !== null);
  const itemIndent = firstItem >= 0 ? yamlIndent(lines[firstItem]!)! : indent + 2;
  const items = lines.flatMap((line, index) => (index > at && index < last && yamlIndent(line) === itemIndent && isItem(line) ? [index] : []));
  const ours = items.filter((index) => yamlScalar(lines[index]!.trim().slice(1).trim()) === HERMES_PLUGIN);
  if (ours.length > 0 === enabled) return text;
  if (enabled) lines.splice(at + 1, 0, `${" ".repeat(itemIndent)}- ${HERMES_PLUGIN}`);
  else {
    for (const index of [...ours].reverse()) lines.splice(index, 1);
    if (ours.length === items.length && yamlNode(value) === "") {
      const comment = yamlComment(lines[at]!);
      lines[at] = `${yamlBare(lines[at]!)} []${comment ? ` ${comment.trimEnd()}` : ""}`;
    }
  }
  return joined(lines, ended);
}

function plainJson(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; ) {
    const two = text.slice(i, i + 2);
    if (text[i] === '"') {
      const string = /^"(?:\\.|[^"\\])*"/s.exec(text.slice(i))?.[0] ?? text.slice(i);
      out += string;
      i += string.length;
    } else if (two === "//" || two === "/*") {
      const close = two === "//" ? text.indexOf("\n", i) : text.indexOf("*/", i + 2) + 2;
      const until = close < (two === "//" ? 0 : 2) ? text.length : close;
      out += text.slice(i, until).replace(/[^\n]/g, " ");
      i = until;
    } else out += text[i++];
  }
  return out.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/gs, (part) => (part === "," ? " " : part));
}

interface Span {
  start: number;
  end: number;
}

function valueEnd(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') i += /^"(?:\\.|[^"\\])*"/s.exec(text.slice(i))![0].length - 1;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      if (depth === 0) return i;
      if (--depth === 0) return i + 1;
      continue;
    } else if (depth === 0 && ch === ",") return i;
    if (depth === 0 && ch === '"') return i + 1;
  }
  return text.length;
}

function childSpans(plain: string, open: number): Span[] {
  const spans: Span[] = [];
  for (let i = open + 1; i < plain.length; ) {
    while (/[\s,]/.test(plain[i] ?? "x")) i++;
    if (plain[i] === "}" || plain[i] === "]" || i >= plain.length) break;
    const start = i;
    if (plain[open] === "{") i = plain.indexOf(":", valueEnd(plain, i)) + 1;
    while (/\s/.test(plain[i] ?? "x")) i++;
    const end = valueEnd(plain, i);
    spans.push({ start, end: start + plain.slice(start, end).trimEnd().length });
    i = end;
  }
  return spans;
}

interface PluginList {
  text: string;
  plain: string;
  root: Json;
  list: unknown[] | null;
}

function readPluginList(path: string, key: string): PluginList | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  const plain = plainJson(text);
  let root: unknown;
  try {
    root = JSON.parse(plain);
  } catch (error) {
    throw new IntegrationError(`failed to parse OpenCode TUI config at ${path}: ${(error as Error).message}`);
  }
  const object = objectAt(root, path, "OpenCode TUI config");
  if (object[key] !== undefined && !Array.isArray(object[key])) throw new IntegrationError(`OpenCode TUI config plugin list at ${path} must be an array`);
  return { text, plain, root: object, list: (object[key] as unknown[] | undefined) ?? null };
}

const isPlugin = (entry: unknown, spec: string): boolean => entry === spec || (isObject(entry) && entry.package === spec) || (Array.isArray(entry) && entry[0] === spec);

export function checkPluginList(path: string, key: string): void {
  readPluginList(path, key);
}

export function hasPlugin(path: string, key: string, spec: string): boolean {
  try {
    return readPluginList(path, key)?.list?.some((entry) => isPlugin(entry, spec)) ?? false;
  } catch {
    return false;
  }
}

function keySpan(plain: string, key: string): Span | undefined {
  return childSpans(plain, plain.indexOf("{")).find(({ start, end }) => (JSON.parse(`{${plain.slice(start, end)}}`) as Json)[key] !== undefined);
}

export function addPlugin(path: string, key: string, spec: string): void {
  const found = readPluginList(path, key) ?? { text: "{}\n", plain: "{}\n", root: {}, list: null };
  if (found.list?.some((entry) => isPlugin(entry, spec))) return;
  const { text, plain } = found;
  const open = found.list ? plain.indexOf("[", keySpan(plain, key)!.start) : plain.indexOf("{");
  const children = childSpans(plain, open);
  const added = found.list ? JSON.stringify(spec) : `${JSON.stringify(key)}: [${JSON.stringify(spec)}]`;
  const last = children.at(-1);
  const at = last ? last.end : open + 1;
  const gap = last ? text.slice(plain.slice(0, children[0]!.start).trimEnd().length, children[0]!.start) : found.list ? "" : "\n  ";
  const tail = last || found.list ? "" : text.slice(at).trimStart().startsWith("}") && !text.slice(at).startsWith("\n") ? "\n" : "";
  writeConfig(path, `${text.slice(0, at)}${last ? "," : ""}${gap || (last ? " " : "")}${added}${tail}${text.slice(at)}`);
}

export function dropPlugin(path: string, key: string, spec: string): boolean {
  checkConfig(path);
  const found = readPluginList(path, key);
  if (!found?.list?.some((entry) => isPlugin(entry, spec))) return false;
  const { text, plain, list } = found;
  const cut = (span: Span, siblings: Span[]): Span => {
    const index = siblings.indexOf(span);
    if (index < siblings.length - 1) return { start: span.start, end: siblings[index + 1]!.start };
    if (index > 0) return { start: siblings[index - 1]!.end, end: span.end };
    const comma = /^\s*,/.exec(plain.slice(span.end))?.[0].length ?? 0;
    return { start: span.start, end: span.end + comma };
  };
  const own = keySpan(plain, key)!;
  const spans = childSpans(plain, plain.indexOf("[", own.start));
  const gone = list.flatMap((entry, index) => (isPlugin(entry, spec) ? [spans[index]!] : []));
  if (gone.length === list.length) {
    const span = cut(own, childSpans(plain, plain.indexOf("{")).map((each) => (each.start === own.start ? own : each)));
    writeConfig(path, text.slice(0, span.start) + text.slice(span.end));
    return true;
  }
  let out = text;
  for (const span of gone.reverse()) {
    const { start, end } = cut(span, spans);
    out = out.slice(0, start) + out.slice(end);
    spans.splice(spans.indexOf(span), 1);
  }
  writeConfig(path, out);
  return true;
}
