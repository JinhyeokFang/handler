import { outRaw, readAsset } from "./common.js";

let cache: Record<string, string> | null = null;

function helpTable(): Record<string, string> {
  cache ??= JSON.parse(readAsset("help.json")) as Record<string, string>;
  return cache;
}

export function printRequestedHelp(args: string[], table = helpTable()): boolean {
  const helpIndex = args.findIndex((arg) => arg === "--help" || arg === "-h");
  if (helpIndex < 1) return false;
  if (args.slice(0, helpIndex).includes("--")) return false;
  const path: string[] = [];
  for (const segment of args.slice(0, helpIndex)) {
    const candidate = [...path, segment].join(" ");
    if (!(candidate in table)) break;
    path.push(segment);
  }
  if (path.length === 0 || helpIndex !== path.length) return false;
  outRaw(table[path.join(" ")]!);
  return true;
}

function commandPath(args: string[], table: Record<string, string>): string[] {
  const path: string[] = [];
  for (const segment of args) {
    if (segment.startsWith("-")) break;
    const candidate = [...path, segment].join(" ");
    if (!(candidate in table)) break;
    path.push(segment);
  }
  return path;
}

export function declaredValueOptions(path: string[], table = helpTable()): Set<string> {
  const text = table[path.join(" ")] ?? "";
  return new Set([...text.matchAll(/^\s+(?:-[A-Za-z], )?(--[a-z0-9][a-z0-9-]*)[ =][<[]/gm)].map((m) => m[1]!));
}

export function expandDeclaredOptions(args: string[], table = helpTable()): string[] {
  const path = commandPath(args, table);
  if (path.length === 0) return args;
  const options = declaredValueOptions(path, table);
  if (options.size === 0) return args;
  const expanded = args.slice(0, path.length);
  for (let i = path.length; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      expanded.push(...args.slice(i));
      break;
    }
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq > 2 && options.has(arg.slice(0, eq))) expanded.push(arg.slice(0, eq), arg.slice(eq + 1));
    else expanded.push(arg);
  }
  return expanded;
}
