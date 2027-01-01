import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { stateHome, configDir, readEnv } from "@handler/shared";
import { type Agent, type AgentState, SCREEN_MANIFEST_AGENTS, parseAgentLabel } from "./agents.js";
import { BUNDLED_MANIFEST_FILES } from "./bundled.js";
import { compileRustRegex } from "./regex.js";

export const MANIFEST_ENGINE_VERSION = 3;
export const DEFAULT_KNOWN_AGENT_IDLE_FALLBACK = "default_known_agent_idle_fallback";
const TOP_NON_EMPTY_LINES_ENGINE_VERSION = 3;
const MAX_TOP_REGION_LINE_COUNT = 65535;
const MAX_RULES_PER_MANIFEST = 128;
const MAX_GATE_DEPTH = 8;
const MAX_TOTAL_GATES = 512;
const MAX_MATCHERS_PER_GATE = 32;
const MAX_TOTAL_MATCHERS = 1024;
const MAX_MATCHER_CHARS = 512;

const BUNDLED_FILE_FOR_AGENT: Record<string, string> = {
  agy: "antigravity.toml",
  copilot: "github-copilot.toml",
};

export interface DetectionInput {
  screen: string;
  oscTitle: string;
  oscProgress: string;
}

export interface AgentDetection {
  state: AgentState;
  skipStateUpdate: boolean;
  visibleIdle: boolean;
  visibleBlocker: boolean;
  visibleWorking: boolean;
}

interface ManifestGate {
  all: ManifestGate[];
  any: ManifestGate[];
  not: ManifestGate[];
  contains: string[];
  regex: string[];
  line_regex: string[];
}

interface ManifestRule extends ManifestGate {
  id: string;
  state: AgentState | null;
  priority: number;
  region: string;
  visible_idle: boolean;
  visible_blocker: boolean;
  visible_working: boolean;
  skip_state_update: boolean;
}

export interface AgentManifest {
  id: string;
  version: string | null;
  min_engine_version: number | null;
  aliases: string[];
  rules: ManifestRule[];
}

interface CompiledGate {
  all: CompiledGate[];
  any: CompiledGate[];
  not: CompiledGate[];
  contains: string[];
  regex: RegExp[];
  lineRegex: RegExp[];
}

export type ManifestSource =
  | { kind: "bundled" }
  | { kind: "remote"; path: string; version: string }
  | { kind: "override"; path: string };

export function sourceLabel(source: ManifestSource): string {
  if (source.kind === "bundled") return "bundled";
  if (source.kind === "remote") return `remote:${source.path}`;
  return source.path;
}

export function sourceKind(source: ManifestSource): string {
  if (source.kind === "override") return "local override";
  return source.kind;
}

interface LoadedManifest {
  manifest: AgentManifest;
  compiled: CompiledGate[];
  source: ManifestSource;
  warning: string | null;
  cachedRemoteVersion: string | null;
  localOverrideShadowingRemote: boolean;
}

export interface MatchedRule {
  id: string;
  priority: number;
  region: string;
  state: AgentState;
}

export interface EvaluatedRule {
  id: string;
  priority: number;
  region: string;
  state: AgentState;
  matched: boolean;
  evidence: {
    contains: string[];
    regex: string[];
    line_regex: string[];
    all_count: number;
    any_count: number;
    not_count: number;
    region_bytes: number;
    region_preview: string;
  };
}

export interface DetectionExplain {
  agent: string | null;
  state: AgentState;
  source: ManifestSource | null;
  matchedRule: MatchedRule | null;
  visibleIdle: boolean;
  visibleBlocker: boolean;
  visibleWorking: boolean;
  skipStateUpdate: boolean;
  skippedUpdateReason: string | null;
  fallbackReason: string | null;
  evaluatedRules: EvaluatedRule[];
  warning: string | null;
  manifestVersion: string | null;
  cachedRemoteVersion: string | null;
  localOverrideShadowingRemote: boolean;
  remoteUpdateStatus: string | null;
  remoteUpdateError: string | null;
}

export interface ManifestSummary {
  agent: Agent;
  activeSource: ManifestSource;
  activeVersion: string | null;
  cachedRemoteVersion: string | null;
  localOverrideShadowingRemote: boolean;
  warning: string | null;
}

export function stateDir(): string {
  if (readEnv("CONFIG_DIR")) return join(configDir(), "state");
  return stateHome();
}

export function manifestStateRoot(): string {
  return join(stateDir(), "agent-detection");
}

export function remoteManifestPath(agent: Agent): string {
  return join(manifestStateRoot(), "remote", `${agent}.toml`);
}

export function overridePath(agent: Agent): string {
  return join(configDir(), "agent-detection", `${agent}.toml`);
}

export function parseManifestVersion(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new Error("version must not be empty");
  for (const segment of trimmed.split(".")) {
    if (segment.length === 0) throw new Error(`version "${trimmed}" contains an empty segment`);
    if (!/^[0-9]+$/.test(segment)) throw new Error(`version "${trimmed}" must be dotted numeric`);
  }
  return trimmed;
}

export function compareManifestVersions(left: string, right: string): number {
  const a = left.split(".").map((part) => Number(part));
  const b = right.split(".").map((part) => Number(part));
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

const RULE_KEYS = new Set(["id", "state", "priority", "region", "visible_idle", "visible_blocker", "visible_working", "skip_state_update", "all", "any", "not", "contains", "regex", "line_regex"]);
const GATE_KEYS = new Set(["all", "any", "not", "contains", "regex", "line_regex"]);
const MANIFEST_KEYS = new Set(["id", "version", "min_engine_version", "updated_at", "aliases", "rules"]);
const STATES = new Set(["idle", "working", "blocked", "unknown"]);

function stringList(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new Error(`${field} must be a list of strings`);
  return value as string[];
}

function rejectUnknown(table: Record<string, unknown>, allowed: Set<string>, context: string): void {
  for (const key of Object.keys(table)) {
    if (!allowed.has(key)) throw new Error(`unknown field \`${key}\` in ${context}`);
  }
}

function readGate(value: unknown): ManifestGate {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("gate must be a table");
  const table = value as Record<string, unknown>;
  rejectUnknown(table, GATE_KEYS, "gate");
  return readGateFields(table);
}

function readGateFields(table: Record<string, unknown>): ManifestGate {
  const gates = (key: string) => {
    const list = table[key];
    if (list === undefined) return [];
    if (!Array.isArray(list)) throw new Error(`${key} must be a list of gates`);
    return list.map(readGate);
  };
  return {
    all: gates("all"),
    any: gates("any"),
    not: gates("not"),
    contains: stringList(table.contains, "contains"),
    regex: stringList(table.regex, "regex"),
    line_regex: stringList(table.line_regex, "line_regex"),
  };
}

function bool(value: unknown, field: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new Error(`${field} must be a boolean`);
  return value;
}

export function parseManifest(content: string): AgentManifest {
  const table = parseToml(content) as Record<string, unknown>;
  rejectUnknown(table, MANIFEST_KEYS, "manifest");
  if (typeof table.id !== "string") throw new Error("missing field `id`");
  const rulesRaw = table.rules ?? [];
  if (!Array.isArray(rulesRaw)) throw new Error("rules must be a list");
  const rules: ManifestRule[] = rulesRaw.map((raw) => {
    if (typeof raw !== "object" || raw === null) throw new Error("rule must be a table");
    const rule = raw as Record<string, unknown>;
    rejectUnknown(rule, RULE_KEYS, "rule");
    if (typeof rule.id !== "string") throw new Error("missing field `id` in rule");
    if (rule.state !== undefined && (typeof rule.state !== "string" || !STATES.has(rule.state))) throw new Error(`rule ${rule.id} has invalid state`);
    return {
      id: rule.id,
      state: (rule.state as AgentState | undefined) ?? null,
      priority: typeof rule.priority === "number" ? rule.priority : rule.priority === undefined ? 0 : Number(rule.priority),
      region: typeof rule.region === "string" ? rule.region : "whole_recent",
      visible_idle: bool(rule.visible_idle, "visible_idle"),
      visible_blocker: bool(rule.visible_blocker, "visible_blocker"),
      visible_working: bool(rule.visible_working, "visible_working"),
      skip_state_update: bool(rule.skip_state_update, "skip_state_update"),
      ...readGateFields(rule),
    };
  });
  const manifest: AgentManifest = {
    id: table.id,
    version: table.version === undefined ? null : parseManifestVersion(String(table.version)),
    min_engine_version: table.min_engine_version === undefined ? null : Number(table.min_engine_version),
    aliases: stringList(table.aliases, "aliases"),
    rules,
  };
  validateManifest(manifest);
  return manifest;
}

function gateHasPositiveMatcher(gate: ManifestGate): boolean {
  return gate.contains.length > 0 || gate.regex.length > 0 || gate.line_regex.length > 0 || gate.all.length > 0 || gate.any.length > 0;
}

function gateHasAnyMatcher(gate: ManifestGate): boolean {
  return gateHasPositiveMatcher(gate) || gate.not.length > 0;
}

function validateManifest(manifest: AgentManifest): void {
  if (manifest.rules.length === 0) throw new Error("manifest must contain at least one rule");
  if (manifest.rules.length > MAX_RULES_PER_MANIFEST) throw new Error(`manifest contains ${manifest.rules.length} rules, max is ${MAX_RULES_PER_MANIFEST}`);
  const complexity = { gates: 0, matchers: 0 };
  const limits = (gate: ManifestGate, context: string) => {
    const count = gate.contains.length + gate.regex.length + gate.line_regex.length;
    if (count > MAX_MATCHERS_PER_GATE) throw new Error(`${context} has ${count} direct matchers, max is ${MAX_MATCHERS_PER_GATE}`);
    complexity.matchers += count;
    if (complexity.matchers > MAX_TOTAL_MATCHERS) throw new Error(`manifest exceeds max matcher count ${MAX_TOTAL_MATCHERS}`);
    for (const value of [...gate.contains, ...gate.regex, ...gate.line_regex]) {
      if ([...value].length > MAX_MATCHER_CHARS) throw new Error(`${context} matcher exceeds max length ${MAX_MATCHER_CHARS}`);
    }
    for (const pattern of [...gate.regex, ...gate.line_regex]) {
      try {
        compileRustRegex(pattern);
      } catch (err) {
        throw new Error(`${context} contains invalid regex pattern ${JSON.stringify(pattern)}: ${(err as Error).message}`);
      }
    }
  };
  const count = (depth: number, context: string) => {
    if (depth > MAX_GATE_DEPTH) throw new Error(`${context} exceeds max gate depth ${MAX_GATE_DEPTH}`);
    complexity.gates += 1;
    if (complexity.gates > MAX_TOTAL_GATES) throw new Error(`manifest exceeds max gate count ${MAX_TOTAL_GATES}`);
  };
  const validateGate = (gate: ManifestGate, context: string, depth: number) => {
    count(depth, context);
    limits(gate, context);
    if (!gateHasPositiveMatcher(gate)) throw new Error(`${context} must contain a positive matcher`);
    for (const nested of gate.all) validateGate(nested, "all gate", depth + 1);
    for (const nested of gate.any) validateGate(nested, "any gate", depth + 1);
    for (const nested of gate.not) {
      if (!gateHasAnyMatcher(nested)) throw new Error(`${context} contains an empty not gate`);
      validateNot(nested, depth + 1);
    }
  };
  const validateNot = (gate: ManifestGate, depth: number) => {
    count(depth, "not gate");
    limits(gate, "not gate");
    if (!gateHasAnyMatcher(gate)) throw new Error("not gate must contain a matcher");
    for (const nested of gate.all) validateGate(nested, "not all gate", depth + 1);
    for (const nested of gate.any) validateGate(nested, "not any gate", depth + 1);
    for (const nested of gate.not) validateNot(nested, depth + 1);
  };
  for (const rule of manifest.rules) {
    if (rule.id.trim().length === 0) throw new Error("manifest rule id must not be empty");
    if (rule.skip_state_update) {
      if (rule.state !== "unknown") throw new Error(`rule ${rule.id} uses skip_state_update without state = "unknown"`);
      if (rule.visible_idle || rule.visible_blocker || rule.visible_working) throw new Error(`rule ${rule.id} uses skip_state_update with visible state evidence`);
    }
    if (!validRegionName(rule.region)) throw new Error(`rule ${rule.id} uses invalid region: ${rule.region.trim()}`);
    if (rule.region.trim().startsWith("top_non_empty_lines(") && manifest.min_engine_version !== null && manifest.min_engine_version < TOP_NON_EMPTY_LINES_ENGINE_VERSION) {
      throw new Error(`rule ${rule.id} uses top_non_empty_lines but min_engine_version is below ${TOP_NON_EMPTY_LINES_ENGINE_VERSION}`);
    }
    try {
      validateGate(rule, "rule", 0);
    } catch (err) {
      throw new Error(`rule ${rule.id} has invalid matcher gates: ${(err as Error).message}`);
    }
  }
}

const NAMED_REGIONS = new Set([
  "whole_recent", "after_last_prompt_marker", "before_current_prompt_marker", "whole_recent_without_current_prompt_marker",
  "current_prompt_block_marker", "after_current_prompt_block_marker", "prompt_box_body", "above_prompt_box",
  "last_non_empty_above_prompt_box", "after_last_horizontal_rule", "osc_title", "osc_progress",
]);

function regionCount(spec: string, name: string): number | null {
  if (!spec.startsWith(`${name}(`) || !spec.endsWith(")")) return null;
  const inner = spec.slice(name.length + 1, -1);
  return /^[0-9]+$/.test(inner) ? Number(inner) : null;
}

function topRegionCount(spec: string): number | null {
  if (!spec.startsWith("top_non_empty_lines(") || !spec.endsWith(")")) return null;
  const inner = spec.slice("top_non_empty_lines(".length, -1);
  if (inner.startsWith("0") || !/^[0-9]+$/.test(inner)) return null;
  const count = Number(inner);
  return count <= MAX_TOP_REGION_LINE_COUNT ? count : null;
}

function validRegionName(spec: string): boolean {
  const trimmed = spec.trim();
  return NAMED_REGIONS.has(trimmed) || regionCount(trimmed, "bottom_lines") !== null || regionCount(trimmed, "bottom_non_empty_lines") !== null || topRegionCount(trimmed) !== null;
}

function compileGate(gate: ManifestGate): CompiledGate {
  return {
    all: gate.all.map(compileGate),
    any: gate.any.map(compileGate),
    not: gate.not.map(compileGate),
    contains: gate.contains.map((needle) => needle.toLowerCase()),
    regex: gate.regex.map(compileRustRegex),
    lineRegex: gate.line_regex.map(compileRustRegex),
  };
}

export function rustLines(text: string): string[] {
  if (text.length === 0) return [];
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

function gateMatches(gate: CompiledGate, text: string, lower: string, lines: string[]): boolean {
  if (!gate.contains.every((needle) => lower.includes(needle))) return false;
  if (!gate.regex.every((regex) => regex.test(text))) return false;
  if (!gate.lineRegex.every((regex) => lines.some((line) => regex.test(line)))) return false;
  if (!gate.all.every((nested) => gateMatches(nested, text, lower, lines))) return false;
  if (gate.any.length > 0 && !gate.any.some((nested) => gateMatches(nested, text, lower, lines))) return false;
  if (gate.not.some((nested) => gateMatches(nested, text, lower, lines))) return false;
  return true;
}

function rawLines(content: string): string[] {
  if (content.length === 0) return [];
  const parts = content.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

function lineStartOffset(content: string, lines: string[], index: number): number {
  let offset = 0;
  for (let i = 0; i < Math.min(index, lines.length); i++) offset += lines[i]!.length + 1;
  return Math.min(offset, content.length);
}

function sliceFromLine(content: string, lines: string[], index: number): string {
  return content.slice(lineStartOffset(content, lines, index));
}

function isHorizontalRule(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return false;
  let count = 0;
  while (count < trimmed.length && trimmed[count] === "─") count++;
  if (count === 0) return false;
  const suffix = trimmed.slice(count).trimStart();
  return suffix.length === 0 || count >= 3;
}

function codexPromptLine(line: string): boolean {
  return line === "›" || line.startsWith("› ");
}

function codexBlockMarkerLine(line: string): boolean {
  return line.startsWith("•") || line.startsWith("■") || line.startsWith("✗") || line.startsWith("✓");
}

function currentCodexPromptIndex(lines: string[]): number | null {
  let index = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (codexPromptLine(lines[i]!)) {
      index = i;
      break;
    }
  }
  if (index < 0) return null;
  if (lines.slice(index + 1).some(codexBlockMarkerLine)) return null;
  return index;
}

function promptBoxTopBorderIndex(lines: string[]): number | null {
  let borders = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (isHorizontalRule(lines[i]!)) {
      borders += 1;
      if (borders === 2) return i;
    }
  }
  return null;
}

function abovePromptBox(content: string): string {
  const lines = rawLines(content);
  const top = promptBoxTopBorderIndex(lines);
  if (top === null) return content;
  return content.slice(0, lineStartOffset(content, lines, top));
}

export function region(input: DetectionInput, spec: string): string {
  const trimmed = spec.trim();
  if (trimmed === "osc_title") return input.oscTitle;
  if (trimmed === "osc_progress") return input.oscProgress;
  const content = input.screen;
  const lines = rawLines(content);
  switch (trimmed) {
    case "whole_recent":
      return content;
    case "after_last_prompt_marker": {
      let index = -1;
      for (let i = lines.length - 1; i >= 0; i--) {
        if (codexPromptLine(lines[i]!)) {
          index = i;
          break;
        }
      }
      return index < 0 ? content : sliceFromLine(content, lines, index + 1);
    }
    case "before_current_prompt_marker": {
      const index = currentCodexPromptIndex(lines);
      if (index === null) return content;
      return content.slice(0, Math.min(lineStartOffset(content, lines, index), content.length));
    }
    case "whole_recent_without_current_prompt_marker":
      return currentCodexPromptIndex(lines) === null ? content : "";
    case "current_prompt_block_marker": {
      const prompt = currentCodexPromptIndex(lines);
      if (prompt === null) return "";
      for (let i = prompt - 1; i >= 0; i--) if (codexBlockMarkerLine(lines[i]!)) return lines[i]!;
      return "";
    }
    case "after_current_prompt_block_marker": {
      const prompt = currentCodexPromptIndex(lines);
      if (prompt === null) return "";
      for (let i = prompt - 1; i >= 0; i--) if (codexBlockMarkerLine(lines[i]!)) return sliceFromLine(content, lines, i);
      return "";
    }
    case "prompt_box_body": {
      const top = promptBoxTopBorderIndex(lines);
      if (top === null) return "";
      const start = lineStartOffset(content, lines, top + 1);
      let endIndex = lines.length;
      for (let i = top + 1; i < lines.length; i++) {
        if (isHorizontalRule(lines[i]!)) {
          endIndex = i;
          break;
        }
      }
      return content.slice(start, lineStartOffset(content, lines, endIndex));
    }
    case "above_prompt_box":
      return abovePromptBox(content);
    case "last_non_empty_above_prompt_box": {
      const above = rawLines(abovePromptBox(content));
      for (let i = above.length - 1; i >= 0; i--) if (above[i]!.trim().length > 0) return above[i]!;
      return "";
    }
    case "after_last_horizontal_rule": {
      let lastRuleEnd = 0;
      let offset = 0;
      for (const line of lines) {
        const next = offset + line.length + 1;
        if (isHorizontalRule(line)) lastRuleEnd = Math.min(next, content.length);
        offset = next;
      }
      return content.slice(lastRuleEnd);
    }
  }
  const bottom = regionCount(trimmed, "bottom_lines");
  if (bottom !== null) return sliceFromLine(content, lines, Math.max(0, lines.length - bottom));
  const bottomNonEmpty = regionCount(trimmed, "bottom_non_empty_lines");
  if (bottomNonEmpty !== null) {
    let start = -1;
    let seen = 0;
    for (let i = lines.length - 1; i >= 0 && seen < bottomNonEmpty; i--) {
      if (lines[i]!.trim().length > 0) {
        start = i;
        seen++;
      }
    }
    return start < 0 ? "" : sliceFromLine(content, lines, start);
  }
  const top = topRegionCount(trimmed);
  if (top !== null) {
    let end = -1;
    let seen = 0;
    for (let i = 0; i < lines.length && seen < top; i++) {
      if (lines[i]!.trim().length > 0) {
        end = i;
        seen++;
      }
    }
    return end < 0 ? "" : content.slice(0, lineStartOffset(content, lines, end + 1));
  }
  return "";
}

function manifestMatchesAgent(manifest: AgentManifest, agent: Agent): boolean {
  return manifest.id === agent || manifest.aliases.includes(agent) || parseAgentLabel(manifest.id) === agent || manifest.aliases.some((alias) => parseAgentLabel(alias) === agent);
}

function load(manifest: AgentManifest, source: ManifestSource, warning: string | null, cachedRemoteVersion: string | null, shadowing: boolean): LoadedManifest {
  return { manifest, compiled: manifest.rules.map(compileGate), source, warning, cachedRemoteVersion, localOverrideShadowingRemote: shadowing };
}

export function bundledManifestContent(agent: Agent): string | null {
  return BUNDLED_MANIFEST_FILES[BUNDLED_FILE_FOR_AGENT[agent] ?? `${agent}.toml`] ?? null;
}

function bundledManifest(agent: Agent): AgentManifest | null {
  const content = bundledManifestContent(agent);
  return content === null ? null : parseManifest(content);
}

export function parseRemoteManifestForAgent(agent: Agent, content: string): AgentManifest {
  const manifest = parseManifest(content);
  if (!manifestMatchesAgent(manifest, agent)) throw new Error(`manifest id ${manifest.id} does not match ${agent}`);
  if (manifest.version === null) throw new Error("remote manifest must include version");
  if (manifest.min_engine_version === null) throw new Error("remote manifest must include min_engine_version");
  if (manifest.min_engine_version > MANIFEST_ENGINE_VERSION) throw new Error(`manifest requires engine ${manifest.min_engine_version}, current engine is ${MANIFEST_ENGINE_VERSION}`);
  return manifest;
}

function readRemoteManifest(agent: Agent, bundled: AgentManifest): LoadedManifest | null {
  const path = remoteManifestPath(agent);
  if (!existsSync(path)) return null;
  let manifest: AgentManifest;
  try {
    manifest = parseRemoteManifestForAgent(agent, readFileSync(path, "utf8"));
  } catch (err) {
    return load(bundled, { kind: "bundled" }, `ignored remote manifest ${path} because it could not be loaded: ${(err as Error).message}`, null, false);
  }
  const version = manifest.version ?? "unknown";
  if (manifest.version && bundled.version && compareManifestVersions(manifest.version, bundled.version) < 0) {
    return load(bundled, { kind: "bundled" }, `ignored remote manifest ${path} because cached version ${manifest.version} is older than bundled ${bundled.version}`, manifest.version, false);
  }
  try {
    return load(manifest, { kind: "remote", path, version }, null, null, false);
  } catch (err) {
    return load(bundled, { kind: "bundled" }, `ignored remote manifest ${path} because it could not be compiled: ${(err as Error).message}`, null, false);
  }
}

function loadUncached(agent: Agent): LoadedManifest | null {
  const bundled = bundledManifest(agent);
  if (!bundled) return null;
  const remote = readRemoteManifest(agent, bundled);
  const cachedRemoteVersion = remote ? (remote.cachedRemoteVersion ?? (remote.source.kind === "remote" ? remote.source.version : null)) : null;
  const path = overridePath(agent);
  const shadowing = existsSync(path) && cachedRemoteVersion !== null;
  const fallback = () => {
    if (remote) {
      remote.cachedRemoteVersion = cachedRemoteVersion;
      remote.localOverrideShadowingRemote = shadowing;
      return remote;
    }
    return load(bundled, { kind: "bundled" }, null, cachedRemoteVersion, shadowing);
  };
  if (!existsSync(path)) return fallback();
  let manifest: AgentManifest;
  try {
    manifest = parseManifest(readFileSync(path, "utf8"));
  } catch (err) {
    const loaded = fallback();
    loaded.warning = `ignored override ${path} because it could not be loaded: ${(err as Error).message}`;
    return loaded;
  }
  if (!manifestMatchesAgent(manifest, agent)) {
    const loaded = fallback();
    loaded.warning = `ignored override ${path} because manifest id ${manifest.id} does not match ${agent}`;
    return loaded;
  }
  try {
    return load(manifest, { kind: "override", path }, null, cachedRemoteVersion, shadowing);
  } catch (err) {
    const loaded = fallback();
    loaded.warning = `ignored override ${path} because it could not be compiled: ${(err as Error).message}`;
    return loaded;
  }
}

let cache: Map<Agent, LoadedManifest | null> | null = null;

function manifestCache(): Map<Agent, LoadedManifest | null> {
  if (!cache) cache = new Map(SCREEN_MANIFEST_AGENTS.map((agent) => [agent, loadUncached(agent)]));
  return cache;
}

function summaries(map: Map<Agent, LoadedManifest | null>): ManifestSummary[] {
  const out: ManifestSummary[] = [];
  for (const [agent, loaded] of map) {
    if (!loaded) continue;
    out.push({
      agent,
      activeSource: loaded.source,
      activeVersion: loaded.manifest.version,
      cachedRemoteVersion: loaded.cachedRemoteVersion,
      localOverrideShadowingRemote: loaded.localOverrideShadowingRemote,
      warning: loaded.warning,
    });
  }
  return out;
}

export function manifestSummaries(): ManifestSummary[] {
  return summaries(manifestCache());
}

export function reloadManifests(): ManifestSummary[] {
  cache = new Map(SCREEN_MANIFEST_AGENTS.map((agent) => [agent, loadUncached(agent)]));
  return summaries(cache);
}

export interface RemoteStatusReader {
  (agent: Agent): { lastResult: string; lastError: string | null } | null;
}

let remoteStatusReader: RemoteStatusReader = () => null;

export function setRemoteStatusReader(reader: RemoteStatusReader): void {
  remoteStatusReader = reader;
}

function fallbackExplain(agent: Agent | null, context: { loaded: LoadedManifest; evaluated: EvaluatedRule[] } | null, includeUpdate: boolean): DetectionExplain {
  const remote = includeUpdate && agent ? remoteStatusReader(agent) : null;
  return {
    agent,
    state: agent ? "idle" : "unknown",
    source: context?.loaded.source ?? null,
    matchedRule: null,
    visibleIdle: false,
    visibleBlocker: false,
    visibleWorking: false,
    skipStateUpdate: false,
    skippedUpdateReason: null,
    fallbackReason: agent ? DEFAULT_KNOWN_AGENT_IDLE_FALLBACK : null,
    evaluatedRules: context?.evaluated ?? [],
    warning: context?.loaded.warning ?? null,
    manifestVersion: context?.loaded.manifest.version ?? null,
    cachedRemoteVersion: context?.loaded.cachedRemoteVersion ?? null,
    localOverrideShadowingRemote: context?.loaded.localOverrideShadowingRemote ?? false,
    remoteUpdateStatus: remote?.lastResult ?? null,
    remoteUpdateError: remote?.lastError ?? null,
  };
}

function boundedPreview(text: string): string {
  const chars = [...text];
  return chars.length > 240 ? `${chars.slice(0, 240).join("")}...` : text;
}

function evaluate(agent: Agent, input: DetectionInput, loaded: LoadedManifest, includeUpdate: boolean): DetectionExplain {
  let matched: ManifestRule | null = null;
  const evaluated: EvaluatedRule[] = [];
  loaded.manifest.rules.forEach((rule, index) => {
    const text = region(input, rule.region);
    const ok = gateMatches(loaded.compiled[index]!, text, text.toLowerCase(), rustLines(text));
    evaluated.push({
      id: rule.id,
      priority: rule.priority,
      region: rule.region,
      state: rule.state ?? "unknown",
      matched: ok,
      evidence: {
        contains: rule.contains,
        regex: rule.regex,
        line_regex: rule.line_regex,
        all_count: rule.all.length,
        any_count: rule.any.length,
        not_count: rule.not.length,
        region_bytes: Buffer.byteLength(text),
        region_preview: boundedPreview(text),
      },
    });
    if (ok && (!matched || matched.priority < rule.priority)) matched = rule;
  });
  const rule = matched as ManifestRule | null;
  if (!rule) return fallbackExplain(agent, { loaded, evaluated }, includeUpdate);
  const state = rule.state ?? "unknown";
  const remote = includeUpdate ? remoteStatusReader(agent) : null;
  return {
    agent,
    state,
    source: loaded.source,
    matchedRule: { id: rule.id, priority: rule.priority, region: rule.region, state },
    visibleIdle: rule.visible_idle && state === "idle",
    visibleBlocker: rule.visible_blocker && state === "blocked",
    visibleWorking: rule.visible_working && state === "working",
    skipStateUpdate: rule.skip_state_update,
    skippedUpdateReason: rule.skip_state_update ? `matched_rule:${rule.id}` : null,
    fallbackReason: null,
    evaluatedRules: evaluated,
    warning: loaded.warning,
    manifestVersion: loaded.manifest.version,
    cachedRemoteVersion: loaded.cachedRemoteVersion,
    localOverrideShadowingRemote: loaded.localOverrideShadowingRemote,
    remoteUpdateStatus: remote?.lastResult ?? null,
    remoteUpdateError: remote?.lastError ?? null,
  };
}

export function explainWithInput(agent: Agent, input: DetectionInput): DetectionExplain {
  const loaded = manifestCache().get(agent) ?? null;
  if (!loaded) return fallbackExplain(agent, null, true);
  return evaluate(agent, input, loaded, true);
}

export function detectWithOsc(agent: Agent | null, input: DetectionInput): AgentDetection {
  if (!agent) return { state: "unknown", skipStateUpdate: false, visibleIdle: false, visibleBlocker: false, visibleWorking: false };
  const loaded = manifestCache().get(agent) ?? null;
  const explain = loaded ? evaluate(agent, input, loaded, false) : fallbackExplain(agent, null, false);
  return {
    state: explain.state,
    skipStateUpdate: explain.skipStateUpdate,
    visibleIdle: explain.visibleIdle,
    visibleBlocker: explain.visibleBlocker,
    visibleWorking: explain.visibleWorking,
  };
}

export function explainToJson(explain: DetectionExplain): Record<string, unknown> {
  return {
    agent: explain.agent,
    state: explain.state,
    manifest_source: explain.source ? sourceLabel(explain.source) : null,
    manifest_version: explain.manifestVersion,
    cached_remote_version: explain.cachedRemoteVersion,
    local_override_shadowing_remote: explain.localOverrideShadowingRemote,
    remote_update_status: explain.remoteUpdateStatus,
    remote_update_error: explain.remoteUpdateError,
    matched_rule: explain.matchedRule,
    visible_idle: explain.visibleIdle,
    visible_blocker: explain.visibleBlocker,
    visible_working: explain.visibleWorking,
    screen_detection_skipped: false,
    skip_state_update: explain.skipStateUpdate,
    skipped_update_reason: explain.skippedUpdateReason,
    fallback_reason: explain.fallbackReason,
    warning: explain.warning,
    evaluated_rules: explain.evaluatedRules.map((rule) => ({
      id: rule.id,
      priority: rule.priority,
      region: rule.region,
      state: rule.state,
      matched: rule.matched,
      evidence: rule.evidence,
    })),
  };
}
