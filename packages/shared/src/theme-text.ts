import { setConfigText } from "./config.js";
import { isDeepStrictEqual } from "node:util";
import { parse, stringify } from "smol-toml";

type Table = Record<string, unknown>;

const isTable = (value: unknown): value is Table => typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

function read(text: string): Table | null {
  try {
    return structuredClone(parse(text)) as Table;
  } catch {
    return null;
  }
}

function changed(table: Table, path: string[], value: unknown): Table {
  const [key, ...rest] = path as [string, ...string[]];
  const inner = table[key];
  return { ...table, [key]: rest.length === 0 ? value : changed(isTable(inner) ? inner : {}, rest, value) };
}

function valueAt(table: Table, path: string[]): unknown {
  return path.reduce<unknown>((at, key) => (isTable(at) ? at[key] : undefined), table);
}

function withoutTables(text: string, path: string[]): string {
  const name = path.join(".");
  let dropping = false;
  return text
    .split("\n")
    .filter((line) => {
      const header = /^\s*\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(#.*)?$/.exec(line)?.[1]?.replace(/["'\s]/g, "");
      if (header !== undefined) dropping = header === name || header.startsWith(`${name}.`);
      return !dropping;
    })
    .join("\n");
}

export function setThemeText(text: string, section: string | null, key: string, value: unknown): string {
  const before = read(text);
  if (!before) return setConfigText(text, section, key, value);
  const path = [...(section === null ? [] : section.split(".")), key];
  const wanted = changed(before, path, value);
  const tries: (() => string)[] = [() => setConfigText(text, section, key, value), () => setConfigText(withoutTables(text, path), section, key, value)];
  for (let cut = path.length - 1; cut >= 0; cut -= 1) {
    const [head, tail] = [path.slice(0, cut), path.slice(cut)];
    const at = head.length > 0 ? head.join(".") : null;
    if (tail.length > 1) tries.push(() => setConfigText(text, at, tail.join("."), value), () => setConfigText(text, at, tail[0]!, valueAt(wanted, [...head, tail[0]!])));
  }
  for (const attempt of tries) {
    const made = attempt();
    const after = read(made);
    if (after && isDeepStrictEqual(after, structuredClone(wanted))) return made;
  }
  return stringify(wanted);
}
