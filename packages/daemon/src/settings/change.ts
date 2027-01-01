import { tr } from "@handler/shared/i18n";
import { applySettingsOps, maskJson, maskText, unmaskJson, unmaskText, type SettingsChange, type SettingsPreviewFile } from "@handler/shared";
import { ApiFailure } from "../state.js";
import { parseSnippets, snippetsPath } from "./snippets.js";
import { hashOf, isEditable, keybindingsPath, parseSettings, readText, settingsPath, writeFiles } from "./files.js";

export interface PlannedFile {
  path: string;
  content: string;
  preview: SettingsPreviewFile;
}

function indentOf(raw: string): string {
  return /^\{\s*?\n([ \t]+)"/.exec(raw)?.[1] ?? "  ";
}

function serialize(value: unknown, raw: string): string {
  return `${JSON.stringify(value, null, indentOf(raw))}\n`;
}

function maskedJson(value: Record<string, unknown>, raw: string): string {
  return serialize(maskJson(value), raw);
}

async function planSettings(change: Extract<SettingsChange, { kind: "settings" }>, cwd: string): Promise<PlannedFile> {
  const path = settingsPath(change.scope, cwd);
  const raw = await readText(path);
  let current: Record<string, unknown>;
  try {
    current = parseSettings(raw ?? "");
  } catch (err) {
    throw new ApiFailure("settings_invalid", tr("settings.cant_be_read_so_it_wasnt", { path, message: (err as Error).message }));
  }
  let next: Record<string, unknown>;
  try {
    next = applySettingsOps(current, unmaskJson(change.ops));
  } catch (err) {
    throw new ApiFailure("settings_conflict", `${path}: ${(err as Error).message}`);
  }
  const content = serialize(next, raw ?? "");
  return {
    path,
    content,
    preview: {
      path,
      exists: raw !== null,
      before: raw === null ? "" : maskedJson(current, raw),
      after: maskedJson(next, raw ?? ""),
      hash: hashOf(raw),
      reformats: raw !== null && raw.trimEnd() !== serialize(current, raw).trimEnd(),
    },
  };
}

async function planFile(change: Extract<SettingsChange, { kind: "file" }>, cwd: string): Promise<PlannedFile> {
  const { path } = change;
  if (!(await isEditable(path, cwd))) throw new ApiFailure("invalid_request", tr("settings.isnt_a_file_the_settings_screen", { path }));
  const raw = await readText(path);
  const hash = hashOf(raw);
  if (change.base !== null && change.base !== hash) throw new ApiFailure("settings_conflict", tr("settings.changed_in_the_meantime_read_it", { path }));
  let content: string;
  try {
    content = unmaskText(change.content);
    if (path === keybindingsPath()) parseSettings(content);
    if (path === snippetsPath()) parseSnippets(content);
  } catch (err) {
    throw new ApiFailure("settings_invalid", `${path}: ${(err as Error).message}`);
  }
  return { path, content, preview: { path, exists: raw !== null, before: maskText(raw ?? ""), after: maskText(content), hash, reformats: false } };
}

export async function planChanges(changes: SettingsChange[], cwd: string): Promise<PlannedFile[]> {
  const files: PlannedFile[] = [];
  for (const change of changes) files.push(change.kind === "settings" ? await planSettings(change, cwd) : await planFile(change, cwd));
  if (new Set(files.map((file) => file.path)).size !== files.length) throw new ApiFailure("invalid_request", tr("settings.send_all_changes_to_one_file"));
  return files;
}

export async function applyChanges(changes: SettingsChange[], expect: Record<string, string>, cwd: string): Promise<PlannedFile[]> {
  const files = await planChanges(changes, cwd);
  for (const file of files) {
    if (expect[file.path] !== file.preview.hash) throw new ApiFailure("settings_conflict", tr("settings.changed_after_you_previewed_it_review", { path: file.path }));
  }
  try {
    await writeFiles(files);
  } catch (err) {
    throw new ApiFailure("settings_write_failed", tr("settings.couldnt_save_so_the_original_file", { message: (err as Error).message }));
  }
  return files;
}

export function parseChanges(value: unknown): SettingsChange[] {
  if (!Array.isArray(value) || value.length === 0) throw new ApiFailure("invalid_request", "changes must be a non-empty array");
  return value.map((item) => {
    const change = item as SettingsChange;
    if (change?.kind === "settings" && ["user", "project", "local"].includes(change.scope) && Array.isArray(change.ops)) return change;
    if (change?.kind === "file" && typeof change.path === "string" && typeof change.content === "string") return { ...change, base: typeof change.base === "string" ? change.base : null };
    throw new ApiFailure("invalid_request", "unknown settings change");
  });
}
