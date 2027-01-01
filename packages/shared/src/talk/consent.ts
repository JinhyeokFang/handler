import { tr } from "../i18n.js";
import type { PaneRequest } from "../protocol.js";
import { shortenHome } from "./home.js";
import { relativePath, toolDisplayName } from "./names.js";

type Json = Record<string, unknown>;
type Rule = { toolName: string; ruleContent?: string };

const REASONS: [RegExp, string | null][] = [
  [/^Path is outside allowed working directories\.?$/i, tr("chat.its_outside_the_working_folder")],
  [/^This command requires approval\.?$/i, null],
];

export function reasonText(reason: string): string | null {
  const known = REASONS.find(([pattern]) => pattern.test(reason.trim()));
  return known ? known[1] : reason;
}

export function reasonFirst(request: Omit<PaneRequest, "id">): string | null {
  const reason = request.reason ? reasonText(request.reason) : null;
  return reason ? [reason.trim().replace(/\s*\n\s*/g, " "), shortenHome(request.text)].filter(Boolean).join(" · ") : null;
}

function folderOfRule(rule: Rule): string | null {
  const match = /^\/\/(.+)\/\*\*$/.exec(rule.ruleContent ?? "");
  return match && rule.toolName === "Read" ? `/${match[1]}` : null;
}

const PLACES: Record<string, string> = {
  session: tr("chat.in_this_session"),
  cliArg: tr("chat.in_this_session"),
  localSettings: tr("chat.in_this_folder"),
  projectSettings: tr("chat.for_everyone_on_this_project"),
  userSettings: tr("chat.in_all_folders"),
};

function bashLabel(content: string): string {
  const prefix = /^(.*?)(?::\*| \*)$/.exec(content)?.[1];
  return prefix ? tr("chat.all_commands_that_start_with", { prefix }) : tr("chat.the_command", { content });
}

function rulesLabel(rules: Rule[], cwd: string | null): string {
  const folders = rules.map(folderOfRule).filter((folder) => folder !== null);
  const others = rules
    .filter((rule) => folderOfRule(rule) === null)
    .map((rule) => {
      if (!rule.ruleContent) return tr("chat.all_of", { tool: toolDisplayName(rule.toolName) });
      return rule.toolName === "Bash" ? bashLabel(rule.ruleContent) : `${rule.toolName}(${rule.ruleContent})`;
    });
  return [...(folders.length > 0 ? [tr("chat.reading", { names: folders.map((folder) => relativePath(folder, cwd)).join(", ") })] : []), ...others].join(", ");
}

function describe(suggestion: Json, cwd: string | null): string | null {
  const place = PLACES[String(suggestion.destination)];
  if (!place) return null;
  if (suggestion.type === "setMode") return suggestion.mode === "acceptEdits" && suggestion.destination === "session" ? tr("chat.editing_all_files", { place }) : null;
  if (suggestion.type === "addDirectories" && Array.isArray(suggestion.directories) && suggestion.directories.length > 0) {
    return tr("chat.reading_and_editing", { place, names: (suggestion.directories as string[]).map((folder) => relativePath(folder, cwd) || folder).join(", ") });
  }
  if ((suggestion.type === "addRules" || suggestion.type === "replaceRules") && suggestion.behavior === "allow" && Array.isArray(suggestion.rules) && suggestion.rules.length > 0) {
    return tr("chat.what_is_allowed_where", { place, what: rulesLabel(suggestion.rules as Rule[], cwd) });
  }
  return null;
}

export function alwaysAllow(suggestions: Json[], cwd: string | null): { label: string; updates: Json[]; acceptsEdits: boolean } | null {
  const described = suggestions.map((update) => ({ update, text: describe(update, cwd) })).filter((item) => item.text !== null);
  if (described.length === 0) return null;
  const updates = described.map((item) => item.update);
  const acceptsEdits = updates.some((update) => update.type === "setMode");
  const label = acceptsEdits && updates.length === 1 ? tr("chat.allow_all_file_edits_in_this") : tr("chat.allow_and_dont_ask_again_for", { names: described.map((item) => item.text).join(", ") });
  return { label, updates, acceptsEdits };
}
