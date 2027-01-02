import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { configDir, homePath, os, type AgentUiMemoryFile, type ClaudeDoc, type ClaudeDocGroup, type ClaudeSettingsFile, type ClaudeSettingsScope } from "@handler/shared";
import { folderTrusted } from "../agent/runtime/trust.js";
import { options } from "../options.js";
import { frontmatter } from "./frontmatter.js";
import { agentsFiles, foldersAbove, importedFiles, isExcluded, markdownUnder, nestedInstructions, repositoryRoot } from "./instructions.js";

const MANAGED_DIR = { linux: "/etc/claude-code", macos: "/Library/Application Support/ClaudeCode", windows: "C:\\Program Files\\ClaudeCode" }[os.name];
export const MANAGED_MEMORY = `${MANAGED_DIR}/CLAUDE.md`;
const MANAGED_SETTINGS = `${MANAGED_DIR}/managed-settings.json`;
const SETTINGS_SCOPES: ClaudeSettingsScope[] = ["managed", "user", "project", "local"];
const EDITABLE_DIRS = ["rules", "agents", "commands", "output-styles", "skills"];

export function claudeDir(): string {
  return join(homedir(), ".claude");
}

export function claudeJsonPath(): string {
  return join(homedir(), ".claude.json");
}

export function keybindingsPath(): string {
  return join(claudeDir(), "keybindings.json");
}

export function settingsPath(scope: ClaudeSettingsScope, cwd: string): string {
  if (scope === "managed") return MANAGED_SETTINGS;
  if (scope === "user") return join(claudeDir(), "settings.json");
  return join(cwd, ".claude", scope === "project" ? "settings.json" : "settings.local.json");
}

export async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR") return null;
    throw err;
  }
}

export function parseSettings(raw: string): Record<string, unknown> {
  const parsed = raw.trim() ? (JSON.parse(raw) as unknown) : {};
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
  return parsed as Record<string, unknown>;
}

export async function readSettings<S extends ClaudeSettingsScope>(scope: S, cwd: string): Promise<ClaudeSettingsFile & { scope: S }> {
  const path = settingsPath(scope, cwd);
  let raw: string | null;
  try {
    raw = await readText(path);
  } catch (err) {
    return { scope, path, exists: true, settings: {}, error: (err as Error).message };
  }
  if (raw === null) return { scope, path, exists: false, settings: {}, error: null };
  try {
    return { scope, path, exists: true, settings: parseSettings(raw), error: null };
  } catch (err) {
    return { scope, path, exists: true, settings: {}, error: (err as Error).message };
  }
}

export async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readText(path);
    return raw === null ? null : parseSettings(raw);
  } catch {
    return null;
  }
}

export function hashOf(content: string | null): string {
  return content === null ? "missing" : createHash("sha256").update(content).digest("hex");
}

export interface PendingWrite {
  path: string;
  content: string;
}

export async function writeFiles(writes: PendingWrite[]): Promise<void> {
  const staged: { target: string; temp: string; previous: string | null }[] = [];
  const replaced: typeof staged = [];
  try {
    for (const [index, write] of writes.entries()) {
      const target = await realpath(write.path).catch(() => write.path);
      await mkdir(dirname(target), { recursive: true });
      const temp = `${target}.handler-${process.pid}-${Date.now()}-${index}`;
      staged.push({ target, temp, previous: await readText(target) });
      const mode = await stat(target).then((info) => info.mode & 0o777, () => 0o644);
      await writeFile(temp, write.content, { mode });
      await chmod(temp, mode);
    }
    for (const entry of staged) {
      await rename(entry.temp, entry.target);
      replaced.push(entry);
    }
  } catch (err) {
    for (const entry of replaced) {
      if (entry.previous === null) await rm(entry.target, { force: true });
      else await writeFile(entry.target, entry.previous);
    }
    for (const entry of staged) await rm(entry.temp, { force: true });
    throw err;
  }
}

async function markdownIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith(".md"))
    .map((entry) => join(dir, entry.name))
    .sort();
}

async function autoMemoryDir(cwd: string): Promise<string> {
  const scopes: ClaudeSettingsScope[] = folderTrusted(cwd) ? ["managed", "local", "project", "user"] : ["managed", "user"];
  for (const scope of scopes) {
    const chosen = (await readSettings(scope, cwd)).settings.autoMemoryDirectory;
    if (typeof chosen !== "string") continue;
    if (chosen.startsWith("~/")) return resolve(homedir(), chosen.slice(2));
    if (isAbsolute(chosen)) return resolve(chosen);
  }
  return join(claudeDir(), "projects", (await repositoryRoot(cwd)).replace(/[^A-Za-z0-9]/g, "-"), "memory");
}

async function endsInMarkdown(path: string): Promise<boolean> {
  return path.endsWith(".md") && (await realpath(path).catch(() => path)).endsWith(".md");
}

async function describe(found: Pick<AgentUiMemoryFile, "scope" | "path" | "imported_by">[], cwd: string): Promise<AgentUiMemoryFile[]> {
  const patterns = (await Promise.all(SETTINGS_SCOPES.map((scope) => readSettings(scope, cwd)))).flatMap((file) => (Array.isArray(file.settings.claudeMdExcludes) ? file.settings.claudeMdExcludes : [])).filter((pattern) => typeof pattern === "string");
  return Promise.all(
    found.map(async (file) => ({
      ...file,
      exists: existsSync(file.path),
      writable: file.scope !== "managed" && (await endsInMarkdown(file.path)),
      excluded: file.scope !== "managed" && file.scope !== "auto" && (await isExcluded(file.path, patterns)),
    })),
  );
}

async function instructionMode(cwd: string): Promise<unknown> {
  for (const scope of ["managed", "user"] as const) {
    const plugins = (await readSettings(scope, cwd)).settings.pluginConfigs as Record<string, { options?: { instructionFiles?: unknown } } | undefined> | undefined;
    const mode = (plugins?.["cc-plugin-agents-md@builtin"] ?? plugins?.["agents-md@builtin"])?.options?.instructionFiles;
    if (mode !== undefined) return mode;
  }
  return undefined;
}

export async function memoryFiles(cwd: string): Promise<AgentUiMemoryFile[]> {
  const found = new Map<string, Pick<AgentUiMemoryFile, "scope" | "path" | "imported_by">>();
  const add = (scope: AgentUiMemoryFile["scope"], path: string, importer: string | null = null) => found.has(path) || found.set(path, { scope, path, imported_by: importer });
  if (existsSync(MANAGED_MEMORY)) add("managed", MANAGED_MEMORY);
  add("user", join(claudeDir(), "CLAUDE.md"));
  for (const path of await markdownUnder(join(claudeDir(), "rules"))) add("rules", path);
  for (const dir of foldersAbove(cwd)) {
    for (const path of [join(dir, "CLAUDE.md"), join(dir, ".claude", "CLAUDE.md"), join(dir, "CLAUDE.local.md")]) if (existsSync(path)) add("parent", path);
    for (const path of await markdownUnder(join(dir, ".claude", "rules"))) add("parent", path);
  }
  const agents = await agentsFiles(cwd, await instructionMode(cwd));
  for (const path of agents) if (dirname(path) !== cwd && path !== join(cwd, ".claude", "AGENTS.md")) add("parent", path);
  const own = [join(cwd, "CLAUDE.md"), join(cwd, ".claude", "CLAUDE.md")].filter((path) => existsSync(path) && !found.has(path));
  for (const path of own.length > 0 ? own : [join(cwd, "CLAUDE.md")]) add("project", path);
  for (const path of agents) add("project", path);
  for (const path of await markdownUnder(join(cwd, ".claude", "rules"))) add("rules", path);
  add("local", join(cwd, "CLAUDE.local.md"));
  for (const { path, importer } of await importedFiles([...found.keys()])) add("import", path, importer);
  const autoDir = await autoMemoryDir(cwd);
  const auto = await markdownIn(autoDir);
  for (const path of auto.length > 0 ? auto : [join(autoDir, "MEMORY.md")]) add("auto", path);
  return describe([...found.values()], cwd);
}

async function nestedFiles(cwd: string): Promise<{ files: AgentUiMemoryFile[]; partial: boolean }> {
  const [loaded, nested] = await Promise.all([memoryFiles(cwd), nestedInstructions(cwd)]);
  const known = new Set(loaded.map((file) => file.path));
  const paths = nested.paths.filter((path) => !known.has(path));
  const imports = (await importedFiles(paths)).filter(({ path }) => !known.has(path));
  const found = [...paths.map((path) => ({ path, importer: null })), ...imports];
  return { files: await describe(found.map(({ path, importer }) => ({ scope: "nested", path, imported_by: importer })), cwd), partial: nested.partial };
}

export async function isListed(path: string, cwd: string): Promise<boolean> {
  return [...(await memoryFiles(cwd)), ...(await nestedFiles(cwd)).files].some((file) => file.path === path);
}

export async function listNestedDocs(cwd: string): Promise<{ docs: ClaudeDoc[]; partial: boolean }> {
  const { files, partial } = await nestedFiles(cwd);
  return { docs: files.map(({ scope, ...file }) => ({ ...file, group: scope, description: null })), partial };
}

const ruleFolders = (): string[] => options().folders.rules.map((folder) => resolve(homePath(folder)));

export async function listDocs(cwd: string): Promise<ClaudeDoc[]> {
  const docs: ClaudeDoc[] = [];
  const add = async (group: ClaudeDocGroup, path: string, file: Pick<ClaudeDoc, "writable" | "imported_by" | "excluded"> = { writable: true, imported_by: null, excluded: false }) => {
    const described = group === "rules" || group === "agents" || group === "styles" || group === "auto";
    const text = described ? await readText(path).catch(() => null) : null;
    docs.push({ group, path, exists: existsSync(path), writable: file.writable, description: text === null ? null : (frontmatter(text).description ?? null), imported_by: file.imported_by, excluded: file.excluded });
  };
  for (const file of await memoryFiles(cwd)) await add(file.scope, file.path, file);
  for (const folder of ruleFolders()) {
    for (const path of await markdownUnder(folder)) if (!docs.some((doc) => doc.path === path)) await add("folders", path, { writable: await endsInMarkdown(path), imported_by: null, excluded: false });
  }
  const roots = cwd === homedir() ? [claudeDir()] : [claudeDir(), join(cwd, ".claude")];
  for (const root of roots) {
    for (const path of await markdownIn(join(root, "agents"))) await add("agents", path);
    for (const path of await markdownIn(join(root, "output-styles"))) await add("styles", path);
  }
  await add("keybindings", keybindingsPath());
  return docs;
}

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

export async function isEditable(path: string, cwd: string): Promise<boolean> {
  if (!isAbsolute(path) || resolve(path) !== path) return false;
  if (path === keybindingsPath() || path === join(configDir(), "snippets.json")) return true;
  if (basename(path) === ".md" || !(await endsInMarkdown(path))) return false;
  if ((await memoryFiles(cwd)).some((file) => file.writable && file.path === path)) return true;
  if ([await autoMemoryDir(cwd), ...ruleFolders()].some((folder) => within(folder, path))) return true;
  if ([claudeDir(), join(cwd, ".claude")].some((root) => EDITABLE_DIRS.some((dir) => within(join(root, dir), path)))) return true;
  return (await nestedFiles(cwd)).files.some((file) => file.writable && file.path === path);
}
