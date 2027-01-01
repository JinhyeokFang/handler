import { configDir } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import { emptyLook, lineOf, nearest, parseTheme, THEME_FILE, type ThemeEntry } from "@handler/shared/theme-file";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { basename, extname, join, sep } from "node:path";
import { setThemeText } from "@handler/shared/theme-text";
import { PLUGIN_SCHEME, type PluginRoot } from "./plugin-path.js";

const SETTLE_MS = 150;
const OWN = "theme:";
const FILES = /\.(toml|css|json|png|jpe?g|gif|webp|avif|svg|woff2?|ttf|otf|wav|mp3|ogg|m4a)$/i;

interface Registered extends PluginRoot {
  name?: string;
  version?: string;
  description?: string | null;
}

export type ThemeChange = { section: string | null; key: string; value: unknown; file?: string };

export interface ThemeDraft {
  id: string | null;
  name: string;
  extends: string[];
  changes: ThemeChange[];
}

export function themesDir(): string {
  return join(configDir(), "themes");
}

export function ownThemeRoots(): PluginRoot[] {
  const dir = themesDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => !name.startsWith(".") && existsSync(join(dir, name, THEME_FILE))).map((name) => ({ plugin_id: `${OWN}${name}`, plugin_root: join(dir, name), enabled: true }));
}

function registered(): Registered[] {
  const path = join(configDir(), "plugins.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Registered[]) : [];
}

function newest(folder: string, depth = 0): number {
  let latest = 0;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) latest = depth < 3 ? Math.max(latest, newest(path, depth + 1)) : latest;
    else if (FILES.test(entry.name)) latest = Math.max(latest, statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0);
  }
  return latest;
}

const lastRead = new Map<string, Pick<ThemeEntry, "look" | "extends" | "name">>();

function readTheme(root: PluginRoot, own: boolean, spare: { name: string; version: string; description: string }): ThemeEntry {
  const folder = realpathSync(root.plugin_root);
  const path = join(folder, THEME_FILE);
  const id = own ? root.plugin_id.slice(OWN.length) : root.plugin_id;
  const stampOf = (file: string) => Math.round(file.endsWith(".css") ? newest(folder) : (statSync(join(folder, file), { throwIfNoEntry: false })?.mtimeMs ?? 0)).toString(36);
  const urlOf = (file: string) => `${PLUGIN_SCHEME}://local/${encodeURIComponent(root.plugin_id)}/${stampOf(file)}/${file.split(/[\\/]/).map(encodeURIComponent).join("/")}`;
  const parsed = parseTheme(readFileSync(path, "utf8"), urlOf, (file) => existsSync(join(folder, file)));
  const kept = parsed.broken ? lastRead.get(path) : undefined;
  if (kept) return { id, name: kept.name, version: own ? "" : spare.version, description: own ? "" : spare.description, own, folder, path, extends: kept.extends, look: kept.look, problems: parsed.problems };
  if (!parsed.broken) lastRead.set(path, { look: parsed.look, extends: parsed.extends, name: own ? (parsed.name ?? spare.name) : spare.name });
  return { id, name: own ? (parsed.name ?? spare.name) : spare.name, version: own ? parsed.version : spare.version, description: own ? parsed.description : spare.description || parsed.description, own, folder, path, extends: parsed.extends, look: parsed.look, problems: parsed.problems };
}

export function listThemes(): ThemeEntry[] {
  const found = new Map<string, ThemeEntry>();
  const add = (root: PluginRoot, own: boolean, spare: { name: string; version: string; description: string }) => {
    try {
      const theme = readTheme(root, own, spare);
      found.set(theme.id, theme);
    } catch (error) {
      const id = own ? root.plugin_id.slice(OWN.length) : root.plugin_id;
      found.set(id, { id, name: spare.name, version: spare.version, description: "", own, folder: root.plugin_root, path: join(root.plugin_root, THEME_FILE), extends: [], look: emptyLook(), problems: [{ line: null, text: (error as Error).message }] });
    }
  };
  for (const plugin of registered()) {
    if (plugin.enabled && existsSync(join(plugin.plugin_root, THEME_FILE))) add(plugin, false, { name: plugin.name ?? plugin.plugin_id, version: plugin.version ?? "", description: plugin.description ?? "" });
  }
  for (const root of ownThemeRoots()) add(root, true, { name: basename(root.plugin_root), version: "", description: "" });
  for (const theme of found.values()) {
    for (const parent of theme.extends.filter((each) => !found.has(each))) {
      const near = nearest(parent, [...found.keys()].filter((id) => id !== theme.id));
      theme.problems = [...theme.problems, { line: lineOf(readFileSync(theme.path, "utf8"), ["extends"]), text: near ? tr("themes.problem_no_theme_near", { name: parent, near }) : tr("themes.problem_no_theme", { name: parent }) }];
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function freeFolder(name: string): string {
  const plain = name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "theme";
  const taken = new Set(listThemes().map(({ id }) => id));
  for (let turn = 1; ; turn += 1) {
    const id = turn === 1 ? plain : `${plain}-${turn}`;
    if (!taken.has(id) && !existsSync(join(themesDir(), id))) return id;
  }
}

function keepFile(from: string, folder: string): string {
  const extension = extname(from);
  const plain = basename(from, extension).replace(/[^\p{L}\p{N}_-]+/gu, "-") || "file";
  for (let turn = 1; ; turn += 1) {
    const name = `${plain}${turn === 1 ? "" : `-${turn}`}${extension.toLowerCase()}`;
    const to = join(folder, name);
    if (existsSync(to) && !readFileSync(to).equals(readFileSync(from))) continue;
    if (!existsSync(to)) copyFileSync(from, to);
    return name;
  }
}

export function saveTheme(draft: ThemeDraft): { id: string } | { error: string } {
  try {
    const mine = draft.id === null ? undefined : ownThemeRoots().find(({ plugin_id }) => plugin_id === `${OWN}${draft.id}`);
    if (draft.id !== null && !mine) return { error: tr("themes.not_yours") };
    const id = draft.id ?? freeFolder(draft.name);
    const folder = mine?.plugin_root ?? join(themesDir(), id);
    const path = join(folder, THEME_FILE);
    const head = [`name = ${JSON.stringify(draft.name.trim() || id)}`, `version = "1.0.0"`, ...(draft.extends.length > 0 ? [`extends = [${draft.extends.map((each) => JSON.stringify(each)).join(", ")}]`] : [])].join("\n");
    let text = mine ? readFileSync(path, "utf8") : `${head}\n`;
    mkdirSync(folder, { recursive: true });
    for (const change of draft.changes) {
      const value = change.file && typeof change.value === "string" ? keepFile(change.value, folder) : change.file && typeof change.value === "object" && change.value !== null ? { ...change.value, [change.file]: keepFile((change.value as Record<string, string>)[change.file]!, folder) } : change.value;
      text = setThemeText(text, change.section, change.key, value);
    }
    const parsed = parseTheme(text, (file) => file, (file) => existsSync(join(folder, file)));
    if (parsed.broken) return { error: `${parsed.problems[0]!.line ?? ""} ${parsed.problems[0]!.text}`.trim() };
    writeFileSync(path, text);
    return { id };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

export function followThemes(changed: () => void): { look(): void; stop(): void } {
  const watchers = new Map<string, FSWatcher>();
  let timer: NodeJS.Timeout | null = null;
  const settle = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      look();
      changed();
    }, SETTLE_MS);
  };
  const look = () => {
    const wanted = new Map<string, boolean>();
    if (existsSync(themesDir())) wanted.set(themesDir(), true);
    for (const plugin of registered()) {
      if (plugin.enabled && existsSync(join(plugin.plugin_root, THEME_FILE))) wanted.set(realpathSync(plugin.plugin_root), true);
    }
    if (existsSync(configDir())) wanted.set(configDir(), false);
    for (const [folder, watcher] of watchers) {
      if (wanted.has(folder)) continue;
      watcher.close();
      watchers.delete(folder);
    }
    for (const [folder, deep] of wanted) {
      if (watchers.has(folder)) continue;
      try {
        const watcher = watch(folder, { persistent: false, recursive: deep }, (_event, name) => {
          const file = String(name ?? "");
          if (deep ? file === "" || (FILES.test(file) && !file.split(sep).some((part) => part === "node_modules" || part.startsWith("."))) || !basename(file).includes(".") : file === "plugins.json" || file === "themes") settle();
        });
        watcher.on("error", () => {
          watcher.close();
          watchers.delete(folder);
        });
        watchers.set(folder, watcher);
      } catch {
        continue;
      }
    }
  };
  look();
  return {
    look,
    stop() {
      if (timer) clearTimeout(timer);
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
    },
  };
}
