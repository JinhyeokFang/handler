import { tr } from "@handler/shared/i18n";
import { errorText } from "../kit/call.js";
import type { ClaudeNestedDocs, ClaudeOverview, ClaudeSettingsScope, SettingsChange, SettingsOp, SettingsPreviewFile } from "@handler/shared";
import { applySettingsOps, getSetting, sameJson, SETTINGS_METHODS } from "@handler/shared/settings";
import { bridge, type ConfigChange } from "../bridge.js";
import { store } from "../store.js";

export { errorText };

export type EditableScope = Exclude<ClaudeSettingsScope, "managed">;
export type Json = Record<string, unknown>;

export const SCOPES: EditableScope[] = ["user", "project", "local"];
export const SCOPE_LABEL: Record<ClaudeSettingsScope, string> = { user: tr("settings.all_folders"), project: tr("settings.this_folder_shared"), local: tr("settings.this_folder_only_me"), managed: tr("settings.administrator") };

const PRIORITY: ClaudeSettingsScope[] = ["managed", "local", "project", "user"];

export interface LoadedFile {
  path: string;
  exists: boolean;
  writable: boolean;
  content: string;
  hash: string;
}

interface FileEdit {
  content: string;
  base: string;
}

type KeyChange = Extract<ConfigChange, { key: string }>;

export interface PendingEdits {
  ops: Record<EditableScope, SettingsOp[]>;
  files: [string, FileEdit][];
  config: [string, KeyChange][];
  configText: string | null;
}

export interface PreviewResult {
  claude: SettingsPreviewFile[];
  handler: { path: string; before: string; after: string } | null;
}

function ownSetting(path: string[]): unknown {
  return getSetting(store.config as unknown as Json, path) ?? getSetting(store.config.plugins as unknown as Json, path);
}

export class SettingsState {
  overview: ClaudeOverview | null = null;
  error: string | null = null;
  private ops: Record<EditableScope, SettingsOp[]> = { user: [], project: [], local: [] };
  private files = new Map<string, FileEdit>();
  private config = new Map<string, KeyChange>();
  private configText: string | null = null;

  constructor(
    public cwd: string,
    private changed: () => void,
    private report: (message: string) => void,
    saved?: PendingEdits,
  ) {
    if (!saved) return;
    this.ops = saved.ops;
    this.files = new Map(saved.files);
    this.config = new Map(saved.config);
    this.configText = saved.configText;
  }

  edits(): PendingEdits {
    return { ops: this.ops, files: [...this.files], config: [...this.config], configText: this.configText };
  }

  async load(): Promise<void> {
    const cwd = this.cwd;
    try {
      const next = (await bridge.request(SETTINGS_METHODS.overview, { cwd })) as unknown as ClaudeOverview;
      if (cwd !== this.cwd) return;
      this.overview = next;
      this.error = null;
      this.dropStale();
    } catch (error) {
      if (cwd !== this.cwd) return;
      this.error = errorText(error);
    }
  }

  private dropStale(): void {
    for (const scope of SCOPES) {
      try {
        applySettingsOps(this.stored(scope), this.ops[scope]);
      } catch (error) {
        this.ops[scope] = [];
        this.report(tr("settings.was_changed_somewhere_else_so_your", { path: this.path(scope), error: errorText(error) }));
      }
    }
  }

  async nestedDocs(): Promise<ClaudeNestedDocs> {
    return (await bridge.request(SETTINGS_METHODS.nested, { cwd: this.cwd })) as unknown as ClaudeNestedDocs;
  }

  async readFile(path: string): Promise<LoadedFile> {
    return (await bridge.request(SETTINGS_METHODS.file, { cwd: this.cwd, path })) as unknown as LoadedFile;
  }

  scopes(): EditableScope[] {
    const paths = new Set<string>();
    return SCOPES.filter((scope) => {
      const path = this.path(scope);
      if (paths.has(path)) return false;
      paths.add(path);
      return true;
    });
  }

  path(scope: ClaudeSettingsScope): string {
    return this.overview?.settings.find((file) => file.scope === scope)?.path ?? "";
  }

  broken(scope: ClaudeSettingsScope): string | null {
    return this.overview?.settings.find((file) => file.scope === scope)?.error ?? null;
  }

  private stored(scope: ClaudeSettingsScope): Json {
    return this.overview?.settings.find((file) => file.scope === scope)?.settings ?? {};
  }

  settings(scope: ClaudeSettingsScope): Json {
    const stored = this.stored(scope);
    return scope === "managed" || this.ops[scope].length === 0 ? stored : applySettingsOps(stored, this.ops[scope]);
  }

  get(scope: ClaudeSettingsScope, path: string[]): unknown {
    return getSetting(this.settings(scope), path);
  }

  effective(path: string[]): { scope: ClaudeSettingsScope; value: unknown } | null {
    for (const scope of PRIORITY) {
      const value = this.get(scope, path);
      if (value !== undefined) return { scope, value };
    }
    return null;
  }

  edit(scope: EditableScope, ...ops: SettingsOp[]): void {
    let next = this.ops[scope];
    for (const op of ops) {
      if (op.op === "set" || op.op === "delete") next = next.filter((item) => !(item.op === "set" || item.op === "delete") || item.path.join("\u0000") !== op.path.join("\u0000"));
      next = [...next, op];
    }
    const stored = this.stored(scope);
    try {
      this.ops[scope] = sameJson(applySettingsOps(stored, next), stored) ? [] : next;
    } catch (error) {
      this.report(errorText(error));
    }
    this.changed();
  }

  fileEdit(path: string): string | null {
    return this.files.get(path)?.content ?? null;
  }

  fileBase(path: string): string | null {
    return this.files.get(path)?.base ?? null;
  }

  editFile(file: LoadedFile, content: string): void {
    if (content === file.content && file.exists) this.files.delete(file.path);
    else this.files.set(file.path, { content, base: file.hash });
    this.changed();
  }

  dropFile(path: string): void {
    this.files.delete(path);
    this.changed();
  }

  pendingFiles(): string[] {
    return [...this.files.keys()];
  }

  configValue(section: string | null, key: string): unknown {
    const pending = this.config.get(`${section ?? ""}.${key}`);
    if (pending && pending.value !== null) return pending.value;
    const path = section === null ? [key] : [...section.split("."), key];
    return ownSetting(path);
  }

  configPending(section: string | null, key: string): KeyChange | null {
    return this.config.get(`${section ?? ""}.${key}`) ?? null;
  }

  editConfig(section: string | null, key: string, value: unknown): void {
    const id = `${section ?? ""}.${key}`;
    const current = ownSetting(section === null ? [key] : [...section.split("."), key]);
    if (value === null ? (current ?? null) === null : sameJson(current, value)) this.config.delete(id);
    else this.config.set(id, { section, key, value });
    this.configText = null;
    this.changed();
  }

  editConfigText(content: string | null): void {
    this.configText = content;
    if (content !== null) this.config.clear();
    this.changed();
  }

  dropConfig(): void {
    this.config.clear();
    this.configText = null;
    this.changed();
  }

  pendingConfigText(): string | null {
    return this.configText;
  }

  configChanges(): ConfigChange[] {
    return this.configText !== null ? [{ content: this.configText }] : [...this.config.values()];
  }

  count(): number {
    return SCOPES.reduce((sum, scope) => sum + this.ops[scope].length, 0) + this.files.size + this.configChanges().length;
  }

  cwdCount(): number {
    return this.ops.project.length + this.ops.local.length + this.files.size;
  }

  private changes(): SettingsChange[] {
    return [
      ...SCOPES.filter((scope) => this.ops[scope].length > 0).map((scope): SettingsChange => ({ kind: "settings", scope, ops: this.ops[scope] })),
      ...[...this.files].map(([path, edit]): SettingsChange => ({ kind: "file", path, content: edit.content, base: edit.base })),
    ];
  }

  discard(): void {
    this.ops = { user: [], project: [], local: [] };
    this.files.clear();
    this.config.clear();
    this.configText = null;
    this.changed();
  }

  async preview(): Promise<PreviewResult> {
    const changes = this.changes();
    const claude = changes.length > 0 ? ((await bridge.request(SETTINGS_METHODS.preview, { cwd: this.cwd, changes })) as unknown as { files: SettingsPreviewFile[] }).files : [];
    const config = this.configChanges();
    if (config.length === 0) return { claude, handler: null };
    const handler = await bridge.previewConfig(config);
    if ("error" in handler) throw new Error(handler.error);
    return { claude, handler };
  }

  async save(preview: PreviewResult): Promise<{ paths: string[]; reloaded: number; waiting: number }> {
    const out = { paths: [] as string[], reloaded: 0, waiting: 0 };
    const changes = this.changes();
    if (changes.length > 0) {
      const expect = Object.fromEntries(preview.claude.map((file) => [file.path, file.hash]));
      const result = (await bridge.request(SETTINGS_METHODS.apply, { cwd: this.cwd, changes, expect })) as unknown as { paths: string[]; reloaded: number; waiting: number };
      out.paths.push(...result.paths);
      out.reloaded = result.reloaded;
      out.waiting = result.waiting;
      this.ops = { user: [], project: [], local: [] };
      this.files.clear();
    }
    const config = this.configChanges();
    if (config.length > 0 && preview.handler) {
      const result = await bridge.applyConfig(config, preview.handler.before);
      if ("error" in result) throw new Error(out.paths.length > 0 ? tr("settings.saved_but_couldnt_save_the_handler", { paths: out.paths.join(", "), error: result.error }) : result.error);
      out.paths.push(result.path);
      this.config.clear();
      this.configText = null;
    }
    await this.load();
    this.changed();
    return out;
  }
}
