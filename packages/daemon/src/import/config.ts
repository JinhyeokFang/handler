import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { configPath, currentConfig, keyDiagnostics, parseConfigText, setConfigText, tomlValue, writeConfigText, type HerdrImportValues } from "@handler/shared";
import { parse } from "smol-toml";

type Table = Record<string, unknown>;

interface Leaf {
  section: string;
  key: string;
  value: unknown;
}

export interface ConfigPart extends HerdrImportValues {
  leaves: Leaf[];
  commands: Table[];
}

export interface ConfigPlan {
  settings: ConfigPart;
  keys: ConfigPart;
}

const LEFT_OUT = ["onboarding", "update"];
const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const SOUND_PATHS = ["path", "done_path", "request_path"];

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function readTable(path: string): Table {
  return existsSync(path) ? currentConfig(parse(readFileSync(path, "utf8")) as Table) : {};
}

function leavesOf(table: Table, section: string): Leaf[] {
  return Object.entries(table).flatMap(([key, value]) => {
    if (section === "keys" && key === "command") return [];
    return isTable(value) ? leavesOf(value, `${section}.${key}`) : [{ section, key, value }];
  });
}

function valueAt(table: Table, section: string, key: string): unknown {
  let at: unknown = table;
  for (const name of [...section.split("."), key]) at = isTable(at) ? at[name] : undefined;
  return at;
}

function forHandler(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(forHandler);
  if (!isTable(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === "command" && typeof item === "string" ? handlerCommand(item) : forHandler(item)]));
}

export function handlerCommand(command: string): string {
  return command.replace(/(^|[\s;&|(`"'])herdr(?=\s)/g, "$1$HANDLER_BIN_PATH").replace(/\bHERDR_(?=[A-Z])/g, "HANDLER_");
}

function commandText(command: Table): string {
  return `[[keys.command]]\n${Object.entries(command).map(([key, value]) => `${key} = ${tomlValue(value)}\n`).join("")}`;
}

function accepted(text: string): boolean {
  const parsed = parseConfigText(text, null);
  return !("error" in parsed) && parsed.diagnostics.length === 0;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function commandsOf(table: Table): Table[] {
  const commands = isTable(table.keys) ? table.keys.command : undefined;
  return Array.isArray(commands) ? commands.filter(isTable) : [];
}

export function planConfig(file: string, own = configPath()): ConfigPlan {
  const part = (): ConfigPart => ({ count: 0, kept: [], unsupported: [], leaves: [], commands: [] });
  const plan: ConfigPlan = { settings: part(), keys: part() };
  const mine = readTable(own);
  const theirs = readTable(file);
  for (const [name, value] of Object.entries(theirs)) {
    if (LEFT_OUT.includes(name)) continue;
    const into = name === "keys" ? plan.keys : plan.settings;
    if (!isTable(value)) {
      into.unsupported.push(name);
      continue;
    }
    for (const leaf of leavesOf(value, name)) {
      const label = `${leaf.section}.${leaf.key}`;
      let given = forHandler(leaf.value);
      if (leaf.section === "ui.sound" && SOUND_PATHS.includes(leaf.key) && typeof given === "string" && given && !given.startsWith("~") && !isAbsolute(given)) given = join(dirname(file), given);
      const current = valueAt(mine, leaf.section, leaf.key);
      if (current !== undefined) {
        if (!same(current, given)) into.kept.push(label);
      } else if (![...leaf.section.split("."), leaf.key].every((part) => BARE_KEY.test(part)) || !accepted(setConfigText("", leaf.section, leaf.key, given))) into.unsupported.push(label);
      else into.leaves.push({ ...leaf, value: given });
    }
  }
  const taken = new Map(commandsOf(mine).map((command) => [JSON.stringify(command.key), command]));
  for (const command of commandsOf(theirs).map((item) => forHandler(item) as Table)) {
    const label = `keys.command ${Array.isArray(command.key) ? command.key.join(", ") : String(command.key)}`;
    const existing = taken.get(JSON.stringify(command.key));
    if (existing) {
      if (!same(existing, command)) plan.keys.kept.push(label);
    } else if (!accepted(commandText(command))) plan.keys.unsupported.push(label);
    else plan.keys.commands.push(command);
  }
  for (const into of [plan.settings, plan.keys]) into.count = into.leaves.length + into.commands.length;
  return plan;
}

export function mergedConfig(text: string, parts: ConfigPart[]): string {
  let merged = text;
  for (const { section, key, value } of parts.flatMap((part) => part.leaves)) merged = setConfigText(merged, section, key, value);
  for (const command of parts.flatMap((part) => part.commands)) merged = `${merged.replace(/\n*$/, merged ? "\n\n" : "")}${commandText(command)}`;
  return merged;
}

function clashes(text: string): string[] {
  const parsed = parseConfigText(text, null);
  if ("error" in parsed) throw new Error(parsed.error);
  return keyDiagnostics(parsed.config);
}

export function addConfig(parts: ConfigPart[], path = configPath()): { before: string | null; clashes: string[] } {
  const before = existsSync(path) ? readFileSync(path, "utf8") : null;
  const after = mergedConfig(before ?? "", parts);
  const old = clashes(before ?? "");
  const added = clashes(after).filter((line) => !old.includes(line));
  writeConfigText(after, path);
  return { before, clashes: added };
}
