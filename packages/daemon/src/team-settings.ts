import { isAbsolute } from "node:path";
import { tr } from "@handler/shared/i18n";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { TEAM_COLORS, type TeamSettings } from "@handler/shared";
import { options } from "./options.js";
import { ApiFailure } from "./state.js";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const PERMISSION_MODES = ["default", "acceptEdits", "bypassPermissions", "plan", "dontAsk", "auto"];
const MAX_CHOICE = 100;
const AGENT_CHOICES = ["model", "effort", "permission_mode"] as const;
const MAX_ICON = 8;
const MAX_THEME_ID = 200;
const MAX_INSTRUCTIONS = 20_000;

function invalid(message: string): never {
  throw new ApiFailure("invalid_team_settings", message);
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function text(key: string, value: unknown, max: number): string {
  if (typeof value !== "string") invalid(tr("settings.must_be_text", { key }));
  const trimmed = value.trim();
  if (trimmed.length > max) invalid(tr("settings.too_long", { key, count: max }));
  return trimmed;
}

function oneOf(key: string, value: unknown, values: readonly string[]): string {
  if (typeof value !== "string" || !values.includes(value)) invalid(tr("settings.must_be_one_of", { key, values: values.join(", ") }));
  return value;
}

const READERS: { [K in keyof TeamSettings]-?: (value: unknown) => TeamSettings[K] } = {
  color: (value) => oneOf("color", value, Object.keys(TEAM_COLORS)),
  icon: (value) => text("icon", value, MAX_ICON) || undefined,
  cwd: (value) => {
    const path = text("cwd", value, 4096).replace(/^~(?=\/|$)/, homedir()).replace(/(.)\/+$/, "$1");
    if (!path) return undefined;
    if (!isAbsolute(path) || !isDirectory(path)) invalid(tr("settings.no_such_folder", { path }));
    return path;
  },
  agent: (value) => text("agent", value, 40) || undefined,
  model: (value) => text("model", value, 200) || undefined,
  effort: (value) => text("effort", value, MAX_CHOICE) || undefined,
  permission_mode: (value) => text("permission_mode", value, MAX_CHOICE) || undefined,
  instructions: (value) => text("instructions", value, MAX_INSTRUCTIONS) || undefined,
  theme: (value) => {
    if (!Array.isArray(value)) invalid(tr("settings.must_be_a_list", { key: "theme" }));
    return value.map((id) => text("theme", id, MAX_THEME_ID)).filter(Boolean);
  },
  muted: (value) => (typeof value === "boolean" ? value || undefined : invalid(tr("settings.muted_must_be_boolean"))),
};

const added = new Map<string, (value: unknown) => unknown>();

export function addTeamSetting(key: string, read: (value: unknown) => unknown): () => void {
  if (key in READERS || added.has(key)) throw new Error(`team setting ${key} is already registered`);
  added.set(key, read);
  return () => void added.delete(key);
}

export function patchTeamSettings(current: TeamSettings, patch: Record<string, unknown>): TeamSettings {
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    const read = (READERS[key as keyof TeamSettings] as ((value: unknown) => unknown) | undefined) ?? added.get(key);
    if (!read) invalid(tr("settings.not_a_workspace_setting", { key }));
    const parsed = value === null ? undefined : read(value);
    if (parsed === undefined) delete next[key];
    else next[key] = parsed;
  }
  const own = options().agents.default;
  if (!next.agent && own !== "claude" && AGENT_CHOICES.some((key) => patch[key])) {
    next.agent = own;
    for (const key of AGENT_CHOICES) if (!patch[key]) delete next[key];
  }
  const settings = next as TeamSettings;
  if ((settings.agent ?? options().agents.default) === "claude") {
    if ("effort" in patch && settings.effort) oneOf("effort", settings.effort, EFFORTS);
    if ("permission_mode" in patch && settings.permission_mode) oneOf("permission_mode", settings.permission_mode, PERMISSION_MODES);
  }
  return settings;
}

export function teamFolder(settings: TeamSettings): string | null {
  return settings.cwd && isDirectory(settings.cwd) ? settings.cwd : null;
}
