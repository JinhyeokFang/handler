import type { AgentUiRequest } from "../agent-pane.js";
import { relativePath } from "./names.js";

type Json = Record<string, any>;

export interface FileChange {
  path: string;
  hunks: { lines: string[]; oldStart?: number; newStart?: number }[];
}

export interface RequestShape {
  kind: "command" | "edit" | "changes" | "look" | "plain";
  changes: FileChange[];
  look: { value: string; path: boolean }[];
  rest: Json;
}

const LOOKS: Record<string, string[]> = { Read: ["file_path"], Edit: ["file_path"], Write: ["file_path"], Grep: ["pattern", "path"], Glob: ["pattern", "path"], WebFetch: ["url"], WebSearch: ["query"] };
const EDITED: Record<string, string[]> = { Edit: ["file_path", "old_string", "new_string"], Write: ["file_path", "content"], MultiEdit: ["file_path", "edits"] };
const PATHS = new Set(["file_path", "path"]);

const isText = (value: unknown): value is string => typeof value === "string";
const isTable = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const onlyHas = (table: Json, keys: string[]) => Object.keys(table).every((key) => keys.includes(key));
const lines = (text: string, mark: string) => text.split("\n").map((line) => `${mark}${line}`);

export function areHunks(value: unknown): value is { lines: string[] }[] {
  return Array.isArray(value) && value.every((hunk) => isTable(hunk) && Array.isArray(hunk.lines) && hunk.lines.every(isText));
}

export function fileChanges(name: string, input: Json): FileChange[] {
  if ((name !== "Edit" && name !== "Write") || !Array.isArray(input.changes)) return [];
  const sound = input.changes.every((each) => isTable(each) && isText(each.path) && areHunks(each.hunks) && onlyHas(each, ["path", "hunks"]));
  return sound ? (input.changes as FileChange[]) : [];
}

export function changedFiles(changes: FileChange[], cwd: string | null): string {
  return [...new Set(changes.map(({ path }) => relativePath(path, cwd)))].join(", ");
}

export function givenEdits(name: string, input: Json): FileChange["hunks"] | null {
  if (name === "Edit" && isText(input.old_string) && isText(input.new_string)) return [{ lines: [...lines(input.old_string, "-"), ...lines(input.new_string, "+")] }];
  if (name === "Write" && isText(input.content)) return [{ lines: lines(input.content, "+") }];
  if (name !== "MultiEdit" || !Array.isArray(input.edits) || input.edits.length === 0) return null;
  const sound = input.edits.every((edit) => isTable(edit) && isText(edit.old_string) && isText(edit.new_string) && !edit.replace_all && onlyHas(edit, ["old_string", "new_string", "replace_all"]));
  return sound ? input.edits.map((edit: Json) => ({ lines: [...lines(edit.old_string, "-"), ...lines(edit.new_string, "+")] })) : null;
}

export function requestShape({ tool_name: name, input: given, choices }: Pick<AgentUiRequest, "tool_name" | "input" | "choices">): RequestShape {
  const input = given as Json;
  const received = choices && isTable(input.received) ? input.received : null;
  const shaped = (kind: RequestShape["kind"], shown: string[], more: Partial<RequestShape> = {}): RequestShape => {
    const hidden = new Set([...shown, ...(received ? ["received"] : [])]);
    const left = Object.entries(input).filter(([key, value]) => !hidden.has(key) && value !== undefined);
    const added = Object.entries(received ?? {}).map(([key, value]) => [left.some(([other]) => other === key) ? `received.${key}` : key, value]);
    return { kind, changes: [], look: [], rest: Object.fromEntries([...left, ...added]), ...more };
  };
  if (name === "Bash" && isText(input.command)) return shaped("command", ["command", ...["description", "cwd"].filter((key) => isText(input[key]))]);
  const changes = choices ? fileChanges(name, input) : [];
  if (changes.length > 0) return shaped("changes", ["changes", ...(changes.some(({ path }) => path === input.file_path) ? ["file_path"] : [])], { changes });
  const hunks = isText(input.file_path) ? givenEdits(name, input) : null;
  if (hunks) return shaped("edit", [...EDITED[name]!, ...(input.replace_all === false ? ["replace_all"] : [])], { changes: [{ path: input.file_path, hunks }] });
  const [first, ...others] = LOOKS[name] ?? [];
  if (first && isText(input[first])) {
    const keys = [first, ...others.filter((key) => isText(input[key]))];
    const none = choices && Array.isArray(input.changes) && input.changes.length === 0 ? ["changes"] : [];
    return shaped("look", [...keys, ...none], { look: keys.map((key) => ({ value: input[key], path: PATHS.has(key) })) });
  }
  return shaped("plain", []);
}
