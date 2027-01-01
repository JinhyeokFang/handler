import { tr } from "@handler/shared/i18n";
import { join } from "node:path";
import { configDir, type Snippet } from "@handler/shared";
import { parseSettings, readText } from "./files.js";

export function snippetsPath(): string {
  return join(configDir(), "snippets.json");
}

export function parseSnippets(raw: string): Snippet[] {
  const list = parseSettings(raw).snippets ?? [];
  if (!Array.isArray(list)) throw new Error(tr("settings.snippets_isnt_a_list"));
  const names = new Set<string>();
  return list.map((item: unknown) => {
    const { name, text } = (item ?? {}) as Partial<Snippet>;
    if (typeof name !== "string" || !/^[^\s/]+$/.test(name)) throw new Error(tr("settings.a_name_needs_at_least_one"));
    if (typeof text !== "string" || !text.trim()) throw new Error(tr("settings.the_text_is_empty", { name }));
    if (names.has(name)) throw new Error(tr("settings.this_name_is_used_twice", { name }));
    names.add(name);
    return { name, text };
  });
}

export async function readSnippets(): Promise<Snippet[]> {
  return parseSnippets((await readText(snippetsPath())) ?? "");
}
