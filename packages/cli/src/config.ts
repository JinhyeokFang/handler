import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { configPath, keyDiagnostics, loadConfig } from "@handler/shared";
import { parse } from "smol-toml";
import { err, out } from "./common.js";

function tomlError(content: string): string | null {
  try {
    const value = parse(content) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return "top-level config must be a table";
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

function tableHeaderName(trimmed: string): string | null {
  if (trimmed.startsWith("[[") && trimmed.endsWith("]]")) return trimmed.slice(2, -2).trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) return trimmed.slice(1, -1).trim();
  return null;
}

export function removeKeybindingSections(content: string): [string, boolean] {
  const result: string[] = [];
  let removed = false;
  let skipping = false;
  let inTable = false;
  const lines = content.length === 0 ? [] : content.split("\n");
  if (content.endsWith("\n")) lines.pop();
  for (const line of lines) {
    const trimmed = line.trim();
    const table = tableHeaderName(trimmed);
    if (table !== null) {
      inTable = true;
      skipping = table === "keys" || table.startsWith("keys.");
      if (skipping) {
        removed = true;
        continue;
      }
    } else if (skipping || (!inTable && (trimmed.startsWith("keys ") || trimmed.startsWith("keys=") || trimmed.startsWith("keys.")))) {
      removed = true;
      continue;
    }
    result.push(line);
  }
  let updated = result.join("\n");
  if (content.endsWith("\n") || updated.length > 0) updated += "\n";
  return [updated, removed];
}

export function upsertSectionValue(content: string, section: string, key: string, value: string): string {
  const header = `[${section}]`;
  const assignment = `${key} = ${value}`;
  const lines = content.length === 0 ? [] : content.split("\n");
  if (content.endsWith("\n")) lines.pop();
  const result: string[] = [];
  let found = false;
  let inserted = false;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === header) {
      found = true;
      result.push(line);
      i += 1;
      while (i < lines.length) {
        const current = lines[i]!;
        const t = current.trim();
        if (t.startsWith("[") && t.endsWith("]")) {
          if (!inserted) {
            result.push(assignment);
            inserted = true;
          }
          break;
        }
        if (t.startsWith(`${key} `) || t.startsWith(`${key}=`)) {
          result.push(assignment);
          inserted = true;
        } else result.push(current);
        i += 1;
      }
      continue;
    }
    result.push(line);
    i += 1;
  }
  if (!found) {
    if (result.length > 0 && result[result.length - 1]!.trim().length > 0) result.push("");
    result.push(header, assignment);
  } else if (!inserted) result.push(assignment);
  return `${result.join("\n")}\n`;
}

export function runConfigCommand(args: string[]): number {
  const rest = args.slice(1);
  switch (args[0]) {
    case "check": {
      if (rest.length === 1 && ["help", "--help", "-h"].includes(rest[0]!)) {
        err("usage: handler config check");
        return 0;
      }
      if (rest.length > 0) {
        err("usage: handler config check");
        return 2;
      }
      const loaded = loadConfig();
      const diagnostics = [...loaded.diagnostics, ...keyDiagnostics(loaded.config)];
      if (diagnostics.length === 0) out("config: ok");
      else {
        out("config: issues found");
        for (const d of diagnostics) out(d);
      }
      return diagnostics.length === 0 ? 0 : 1;
    }
    case "reset-keys":
      if (rest.length > 0) {
        err("usage: handler config reset-keys");
        return 2;
      }
      return resetKeys();
    case "help":
    case "--help":
    case "-h":
      printConfigHelp();
      return 0;
    default:
      printConfigHelp();
      return 2;
  }
}

function resetKeys(): number {
  const path = configPath();
  if (!existsSync(path)) {
    out(`No config file found at ${path}. Built-in v2 keybindings already apply.`);
    return 0;
  }
  const content = readFileSync(path, "utf8");
  let table: Record<string, unknown>;
  try {
    table = parse(content) as Record<string, unknown>;
  } catch (e) {
    err(`config file at ${path} is invalid TOML: ${(e as Error).message}. Fix it manually or move it aside to use defaults.`);
    return 1;
  }
  if (!("keys" in table)) {
    out(`No [keys] config found in ${path}. Built-in v2 keybindings already apply.`);
    return 0;
  }
  const [updated, removed] = removeKeybindingSections(content);
  if (!removed) {
    err(`could not safely remove keybinding config from ${path} without rewriting comments; edit the file manually or remove the top-level keys setting.`);
    return 1;
  }
  const invalid = tomlError(updated);
  if (invalid !== null) {
    err(`removing keybinding config would make ${path} invalid TOML: ${invalid}; leaving config unchanged`);
    return 1;
  }
  const backup = join(dirname(path), `${basename(path)}.bak-keybind-v2-${Math.floor(Date.now() / 1000)}`);
  copyFileSync(path, backup);
  writeFileSync(path, updated);
  out(`Created backup: ${backup}`);
  out(`Removed [keys], [keys.indexed], and [[keys.command]] from ${path}.`);
  out("Built-in v2 keybindings will apply after Handler restarts or reloads config.");
  out("If a Handler server is running, run `handler server reload-config` to apply this now.");
  out(`To restore: cp ${backup} ${path}`);
  return 0;
}

function printConfigHelp(): void {
  err("handler config commands:");
  err("  handler config check  validate config.toml and print diagnostics");
  err("  handler config reset-keys  back up config.toml and remove custom keybindings");
}

export function runChannelCommand(args: string[]): number {
  if (args[0] === "show" && args.length === 1) {
    let channel = "stable";
    try {
      channel = (loadConfig().config as unknown as { update?: { channel?: string } }).update?.channel ?? "stable";
    } catch {
      channel = "stable";
    }
    out(channel);
    return 0;
  }
  if (args[0] === "set") {
    const channel = args[1];
    if (args.length !== 2 || (channel !== "stable" && channel !== "preview")) {
      err("usage: handler channel set <stable|preview>");
      return 2;
    }
    const path = configPath();
    const content = existsSync(path) ? readFileSync(path, "utf8") : "";
    const invalid = tomlError(content);
    if (invalid !== null) {
      err(`config file at ${path} is invalid TOML: ${invalid}. Fix it before changing the update channel.`);
      return 1;
    }
    const updated = upsertSectionValue(content, "update", "channel", `"${channel}"`);
    const broken = tomlError(updated);
    if (broken !== null) {
      err(`changing the update channel would make ${path} invalid TOML: ${broken}; leaving config unchanged`);
      return 1;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, updated);
    out(`Handler update channel set to ${channel} in ${path}.`);
    return 0;
  }
  printChannelHelp();
  return ["help", "--help", "-h"].includes(args[0] ?? "") ? 0 : 2;
}

function printChannelHelp(): void {
  err("handler channel commands:");
  err("  handler channel show                  print the configured update channel");
  err("  handler channel set <stable|preview>  choose the update channel");
}
