import { tr } from "./i18n.js";
export type ClaudeSettingsScope = "user" | "project" | "local" | "managed";

export type SettingsOp =
  | { op: "set"; path: string[]; value: unknown }
  | { op: "delete"; path: string[] }
  | { op: "append"; path: string[]; value: unknown }
  | { op: "without"; path: string[]; value: unknown }
  | { op: "swap"; path: string[]; from: unknown; to: unknown };

export type SettingsChange =
  | { kind: "settings"; scope: Exclude<ClaudeSettingsScope, "managed">; ops: SettingsOp[] }
  | { kind: "file"; path: string; content: string; base: string | null };

export interface ClaudeSettingsFile {
  scope: ClaudeSettingsScope;
  path: string;
  exists: boolean;
  settings: Record<string, unknown>;
  error: string | null;
}

export type ClaudeDocGroup = "managed" | "user" | "project" | "local" | "rules" | "parent" | "import" | "nested" | "folders" | "auto" | "agents" | "styles" | "keybindings";

export interface ClaudeDoc {
  group: ClaudeDocGroup;
  path: string;
  exists: boolean;
  writable: boolean;
  description: string | null;
  imported_by: string | null;
  excluded: boolean;
}

export interface ClaudeSkill {
  name: string;
  kind: "skill" | "command";
  source: "user" | "project" | "plugin" | "bundled";
  plugin: string | null;
  description: string | null;
  path: string | null;
  real_path: string | null;
  writable: boolean;
  model_invocable: boolean;
  used_count: number | null;
  used_at: number | null;
}

export interface ClaudePlugin {
  key: string;
  version: string | null;
  scope: string | null;
  path: string | null;
  description: string | null;
  updated_at: string | null;
  skills: number;
  hooks: number;
  mcp: number;
  agents: number;
}

export interface ClaudePluginHook {
  plugin: string;
  path: string;
  event: string;
  matcher: string;
  hook: Record<string, unknown>;
}

export interface ClaudeMcpServer {
  name: string;
  source: "user" | "local" | "project" | "plugin";
  path: string;
  config: Record<string, unknown>;
  disabled_here: boolean;
  denied: boolean;
  approval: "approved" | "rejected" | "pending" | null;
}

export interface Snippet {
  name: string;
  text: string;
}

export interface ClaudeOverview {
  type: "settings_overview";
  cwd: string;
  settings: ClaudeSettingsFile[];
  docs: ClaudeDoc[];
  skills: ClaudeSkill[];
  plugins: ClaudePlugin[];
  plugin_hooks: ClaudePluginHook[];
  claude_json: string;
  trusted: { path: string; exists: boolean }[];
  snippets: string;
  errors: string[];
}

export interface ClaudeNestedDocs {
  type: "settings_nested";
  docs: ClaudeDoc[];
  partial: boolean;
}

export interface SettingsPreviewFile {
  path: string;
  exists: boolean;
  before: string;
  after: string;
  hash: string;
  reformats: boolean;
}

export const SETTINGS_METHODS = {
  overview: "settings.overview",
  nested: "settings.nested",
  file: "settings.file",
  preview: "settings.preview",
  apply: "settings.apply",
  snippets: "settings.snippets",
} as const;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  );
}

export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

export function getSetting(root: Json, path: string[]): unknown {
  let value: unknown = root;
  for (const part of path) {
    if (!isObject(value) || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

function assertPath(path: string[]): void {
  if (path.length === 0 || path.some((part) => typeof part !== "string" || part === "" || part === "__proto__")) throw new Error(tr("settings.the_setting_path_isnt_valid"));
}

function setAt(root: Json, path: string[], value: unknown): void {
  let node = root;
  for (const part of path.slice(0, -1)) {
    const next = Object.hasOwn(node, part) ? node[part] : undefined;
    if (next === undefined) node[part] = {};
    else if (!isObject(next)) throw new Error(tr("settings.isnt_an_object", { path: path.join("."), detail: part }));
    node = node[part] as Json;
  }
  node[path[path.length - 1]!] = value;
}

function deleteAt(root: Json, path: string[]): void {
  const parents: Json[] = [root];
  for (const part of path.slice(0, -1)) {
    const next = parents[parents.length - 1]![part];
    if (!isObject(next)) return;
    parents.push(next);
  }
  delete parents[parents.length - 1]![path[path.length - 1]!];
  for (let i = parents.length - 1; i > 0; i -= 1) {
    if (Object.keys(parents[i]!).length > 0) return;
    delete parents[i - 1]![path[i - 1]!];
  }
}

function listAt(root: Json, path: string[]): unknown[] {
  const value = getSetting(root, path);
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(tr("settings.isnt_a_list", { path: path.join(".") }));
  return [...value];
}

export function applySettingsOps(current: Json, ops: SettingsOp[]): Json {
  const root = structuredClone(current);
  for (const op of ops) {
    assertPath(op.path);
    if (op.op === "set") setAt(root, op.path, structuredClone(op.value));
    else if (op.op === "delete") deleteAt(root, op.path);
    else {
      const list = listAt(root, op.path);
      if (op.op === "append") {
        if (!list.some((item) => sameJson(item, op.value))) list.push(structuredClone(op.value));
      } else {
        const target = op.op === "swap" ? op.from : op.value;
        const index = list.findIndex((item) => sameJson(item, target));
        if (index < 0) throw new Error(tr("settings.the_item_you_were_editing_isnt", { path: op.path.join(".") }));
        if (op.op === "swap") list[index] = structuredClone(op.to);
        else list.splice(index, 1);
      }
      if (list.length > 0) setAt(root, op.path, list);
      else deleteAt(root, op.path);
    }
  }
  return root;
}
