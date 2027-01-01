import { tr } from "@handler/shared/i18n";
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { UsageProfile, UsageReport, UsageSource } from "@handler/shared/plugin-daemon";
import { emptyAt, usageReadings, type Readings } from "../usage-readings.js";
import type { Params } from "./host.js";

const API_FRESH_SECS = 3600;

export interface UsageWindow {
  key: string;
  label: string;
  used: number;
  resets_at: number;
  right: string | null;
  empty_at?: number | null;
}

let source: UsageSource | null = null;

export function setUsageSource(given: UsageSource): () => void {
  source = given;
  return () => {
    if (source === given) source = null;
  };
}

const NOTHING: UsageReport = { api: null, api_age_seconds: Infinity, latest: null, profiles: [] };

async function reported(refresh: boolean): Promise<UsageReport> {
  return (await source?.read(refresh)) ?? NOTHING;
}

function epochOf(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !value) return 0;
  const parsed = Date.parse(value.replace(/\.[0-9]+/, "").replace(/\+00:00$/, "Z"));
  if (Number.isNaN(parsed)) return 0;
  return Math.floor(parsed / 1000) + (/\.[0-9]/.test(value) ? 1 : 0);
}

export function labelFor(key: string): string {
  if (key === "five_hour") return tr("usage.session_5_hours");
  if (key === "seven_day") return tr("usage.week_all_models");
  if (key === "seven_day_overage_included") return tr("usage.week_by_model");
  if (key.startsWith("seven_day_")) {
    const model = key.slice("seven_day_".length);
    return tr("usage.week", { initial: model.charAt(0).toUpperCase(), model: model.slice(1) });
  }
  if (key.startsWith("week:")) return tr("usage.week_2", { key: key.slice(5) });
  if (key === "spend" || key === "overage") return tr("usage.extra_usage_2");
  return key;
}

function windowsOf(payload: Record<string, unknown> | null): UsageWindow[] {
  if (!payload) return [];
  const source = (payload.rate_limits && typeof payload.rate_limits === "object" ? payload.rate_limits : payload) as Record<string, unknown>;
  const out: UsageWindow[] = [];
  for (const [key, value] of Object.entries(source)) {
    if (!value || typeof value !== "object") continue;
    const record = value as Record<string, unknown>;
    const used = (record.used_percentage ?? record.utilization) as number | null | undefined;
    if (used === null || used === undefined) continue;
    out.push({ key, label: labelFor(key), used: Math.round(Number(used)), resets_at: epochOf(record.resets_at), right: null });
  }
  const rank = (key: string) => (key === "five_hour" ? 0 : key === "seven_day" ? 1 : 2);
  return out.sort((a, b) => rank(a.key) - rank(b.key));
}

function primaryOf(profiles: UsageProfile[], api: Record<string, unknown> | null): UsageProfile | null {
  const weekOf = (payload: Record<string, unknown> | null) => windowsOf(payload).find((item) => item.key === "seven_day")?.resets_at ?? 0;
  const apiWeek = weekOf(api);
  const same = apiWeek > 0 ? profiles.find(({ payload }) => Math.abs(weekOf(payload) - apiWeek) <= 2) : undefined;
  return same ?? profiles[0] ?? null;
}

function apiExtraWindows(api: Record<string, unknown> | null): UsageWindow[] {
  const limits = api && Array.isArray(api.limits) ? (api.limits as Record<string, unknown>[]) : [];
  const out: UsageWindow[] = [];
  for (const limit of limits) {
    if (limit.kind === "session" || limit.kind === "weekly_all" || limit.percent === null || limit.percent === undefined) continue;
    const scope = (limit.scope ?? {}) as { model?: { display_name?: string }; surface?: string };
    const key = `week:${scope.model?.display_name ?? scope.surface ?? String(limit.kind)}`;
    out.push({ key, label: labelFor(key), used: Math.round(Number(limit.percent)), resets_at: epochOf(limit.resets_at), right: null });
  }
  return out;
}

function apiSpend(api: Record<string, unknown> | null): UsageWindow | null {
  const spend = api?.spend as { enabled?: boolean; percent?: number; used?: { amount_minor: number; exponent: number; currency: string }; limit?: { amount_minor: number; exponent: number } } | undefined;
  if (!spend || spend.enabled !== true || spend.percent === null || spend.percent === undefined || !spend.used || !spend.limit) return null;
  const currency = spend.used.currency === "EUR" ? "€" : spend.used.currency === "USD" ? "$" : spend.used.currency;
  const used = Math.round(spend.used.amount_minor / 10 ** spend.used.exponent);
  const limit = Math.round(spend.limit.amount_minor / 10 ** spend.limit.exponent);
  return { key: "spend", label: labelFor("spend"), used: Math.round(spend.percent), resets_at: 0, right: `${currency}${used} of ${currency}${limit}` };
}

interface CurrentWindow extends UsageWindow {
  precise: number | null;
  at: number;
}

const SAME_RESET_SECS = 60;
const LIMIT_KEYS: Record<string, string> = { session: "five_hour", weekly_all: "seven_day" };

export function currentWindows(api: Record<string, unknown> | null, apiAt: number, readings: Readings, now: number): CurrentWindow[] {
  const out = new Map<string, CurrentWindow>();
  const limits = api && Array.isArray(api.limits) ? (api.limits as Record<string, unknown>[]) : [];
  for (const limit of limits) {
    const key = LIMIT_KEYS[String(limit.kind)];
    const resetsAt = epochOf(limit.resets_at);
    if (!key || typeof limit.percent !== "number" || resetsAt * 1000 <= now) continue;
    out.set(key, { key, label: labelFor(key), used: Math.round(limit.percent), precise: typeof limit.percent_precise === "number" ? limit.percent_precise : null, resets_at: resetsAt, right: null, at: apiAt });
  }
  const apiWeek = out.get("seven_day")?.resets_at;
  const readWeek = readings.seven_day?.resets_at;
  if (apiWeek && readWeek && Math.abs(apiWeek - readWeek) > SAME_RESET_SECS) return [...out.values()];
  for (const [key, reading] of Object.entries(readings)) {
    if ((out.get(key)?.at ?? 0) >= reading.at) continue;
    out.set(key, { key, label: labelFor(key), used: reading.used, precise: null, resets_at: reading.resets_at, right: null, at: reading.at });
  }
  const rank = (key: string) => (key === "five_hour" ? 0 : key === "seven_day" ? 1 : 2);
  return [...out.values()].sort((a, b) => rank(a.key) - rank(b.key));
}

function ageOfWindows(windows: CurrentWindow[]): number {
  return Math.max(0, Math.floor((Date.now() - Math.min(...windows.map((window) => window.at))) / 1000));
}

export async function claudeUsage(params: Params) {
  const { api: lastApi, api_age_seconds: apiAge, profiles } = await reported(params.refresh === true);
  const api = apiAge < API_FRESH_SECS ? lastApi : null;
  const primary = primaryOf(profiles, lastApi);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const readings = usageReadings.of(null);
  const current = currentWindows(api, Date.now() - apiAge * 1000, readings, Date.now());
  if (!primary && current.length === 0) return { type: "ext_claude_usage", tz, primary: null, others: [] };
  const windows: UsageWindow[] = current.length > 0 ? current.map(({ key, label, used, resets_at, right }) => ({ key, label, used, resets_at, right, empty_at: emptyAt(key, readings[key], Date.now()) })) : windowsOf(primary!.payload);
  if (!windows.some((item) => item.key === "five_hour")) windows.unshift({ key: "five_hour", label: labelFor("five_hour"), used: 0, resets_at: 0, right: null });
  windows.push(...apiExtraWindows(api));
  const spend = apiSpend(api);
  if (spend) windows.push(spend);
  const others = profiles
    .filter((profile) => profile !== primary)
    .map(({ payload, sessions, names }) => {
      const other = windowsOf(payload);
      return { five_hour: other.find((item) => item.key === "five_hour")?.used ?? null, seven_day: other.find((item) => item.key === "seven_day")?.used ?? null, sessions, names };
    });
  return { type: "ext_claude_usage", tz, primary: { age_seconds: current.length > 0 ? ageOfWindows(current) : primary!.age_seconds, sessions: primary?.sessions ?? null, windows }, others };
}

interface UsageRecord {
  id: string;
  ts: number;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

interface FileCache {
  size: number;
  offset: number;
  records: UsageRecord[];
}

const transcriptCache = new Map<string, FileCache>();

async function transcriptFiles(sinceMs: number): Promise<string[]> {
  const root = join(homedir(), ".claude", "projects");
  const out: string[] = [];
  const projects = await readdir(root).catch(() => [] as string[]);
  for (const project of projects) {
    const dir = join(root, project);
    const names = await readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
      const path = join(dir, name);
      if (name.endsWith(".jsonl")) {
        const info = await stat(path).catch(() => null);
        if (info && info.mtimeMs >= sinceMs) out.push(path);
        continue;
      }
      const subDir = join(path, "subagents");
      const subs = await readdir(subDir).catch(() => [] as string[]);
      for (const sub of subs) {
        if (!sub.endsWith(".jsonl")) continue;
        const subPath = join(subDir, sub);
        const info = await stat(subPath).catch(() => null);
        if (info && info.mtimeMs >= sinceMs) out.push(subPath);
      }
    }
  }
  return out;
}

async function recordsOf(path: string): Promise<UsageRecord[]> {
  const info = await stat(path).catch(() => null);
  if (!info) return [];
  let cache = transcriptCache.get(path);
  if (!cache || info.size < cache.size) cache = { size: 0, offset: 0, records: [] };
  if (info.size > cache.offset) {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(info.size - cache.offset);
      await handle.read(buffer, 0, buffer.length, cache.offset);
      const text = buffer.toString("utf8");
      const end = text.lastIndexOf("\n");
      if (end >= 0) {
        for (const line of text.slice(0, end).split("\n")) {
          if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
          try {
            const entry = JSON.parse(line) as { type?: string; timestamp?: string; message?: { id?: string; model?: string; usage?: Record<string, number> } };
            const usage = entry.message?.usage;
            if (entry.type !== "assistant" || !usage || !entry.message?.model || entry.message.model === "<synthetic>") continue;
            cache.records.push({
              id: entry.message.id ?? "",
              ts: Date.parse(entry.timestamp ?? "") || 0,
              model: entry.message.model,
              input: usage.input_tokens ?? 0,
              output: usage.output_tokens ?? 0,
              cacheRead: usage.cache_read_input_tokens ?? 0,
              cacheWrite: usage.cache_creation_input_tokens ?? 0,
            });
          } catch {
            continue;
          }
        }
        cache.offset += Buffer.byteLength(text.slice(0, end + 1), "utf8");
      }
    } finally {
      await handle.close();
    }
  }
  cache.size = info.size;
  transcriptCache.set(path, cache);
  return cache.records;
}

export interface ModelTotals {
  model: string;
  messages: number;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

export async function modelUsageBetween(startMs: number, endMs = Infinity): Promise<ModelTotals[]> {
  const seen = new Set<string>();
  const totals = new Map<string, ModelTotals>();
  for (const path of await transcriptFiles(startMs)) {
    for (const record of await recordsOf(path)) {
      if (record.ts < startMs || record.ts >= endMs) continue;
      const key = record.id ? `${record.id}` : "";
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      const total = totals.get(record.model) ?? { model: record.model, messages: 0, input: 0, output: 0, cache_read: 0, cache_write: 0 };
      total.messages += 1;
      total.input += record.input;
      total.output += record.output;
      total.cache_read += record.cacheRead;
      total.cache_write += record.cacheWrite;
      totals.set(record.model, total);
    }
  }
  return [...totals.values()].sort((a, b) => b.output - a.output);
}

interface DetailLimit {
  key: string;
  label: string;
  group: string;
  used: number;
  used_precise: number | null;
  remaining: number;
  resets_at: number;
  active: boolean;
  severity: string | null;
  empty_at?: number | null;
}

function limitLabel(limit: Record<string, unknown>): string {
  const scope = (limit.scope ?? null) as { model?: { display_name?: string | null }; surface?: string | null } | null;
  if (limit.kind === "session") return labelFor("five_hour");
  if (limit.kind === "weekly_all") return labelFor("seven_day");
  return labelFor(`week:${scope?.model?.display_name ?? scope?.surface ?? String(limit.kind)}`);
}

export async function claudeUsageDetails(params: Params) {
  const { api: lastApi, api_age_seconds: apiAge, latest: payload } = await reported(params.refresh === true);
  const api = apiAge < API_FRESH_SECS ? lastApi : null;
  const readings = usageReadings.of(null);
  const current = currentWindows(api, Date.now() - apiAge * 1000, readings, Date.now());
  const limits: DetailLimit[] = [];
  const apiLimits = api && Array.isArray(api.limits) ? (api.limits as Record<string, unknown>[]) : [];
  for (const limit of apiLimits) {
    if (limit.percent === null || limit.percent === undefined) continue;
    const newest = current.find((window) => window.key === LIMIT_KEYS[String(limit.kind)]);
    const used = newest?.used ?? Number(limit.percent);
    const precise = newest ? newest.precise : typeof limit.percent_precise === "number" ? limit.percent_precise : null;
    limits.push({
      key: String(limit.kind),
      label: limitLabel(limit),
      group: String(limit.group ?? ""),
      used,
      used_precise: precise,
      remaining: Math.max(0, 100 - (precise ?? used)),
      resets_at: newest?.resets_at ?? epochOf(limit.resets_at),
      active: limit.is_active === true,
      severity: typeof limit.severity === "string" ? limit.severity : null,
      empty_at: newest ? emptyAt(newest.key, readings[newest.key], Date.now()) : null,
    });
  }
  if (limits.length === 0) {
    for (const window of current.length > 0 ? current : windowsOf(payload)) {
      limits.push({ key: window.key, label: window.label, group: window.key === "five_hour" ? "session" : "weekly", used: window.used, used_precise: null, remaining: Math.max(0, 100 - window.used), resets_at: window.resets_at, active: false, severity: null, empty_at: emptyAt(window.key, readings[window.key], Date.now()) });
    }
  }
  const session = limits.find((limit) => limit.key === "session" || limit.key === "five_hour");
  const week = limits.find((limit) => limit.key === "weekly_all" || limit.key === "seven_day");
  const now = Date.now();
  const sessionStart = session && session.resets_at > 0 ? session.resets_at * 1000 - 5 * 3600 * 1000 : now - 5 * 3600 * 1000;
  const weekStart = week && week.resets_at > 0 ? week.resets_at * 1000 - 7 * 86400 * 1000 : now - 7 * 86400 * 1000;
  const spend = apiSpend(api);
  const extra = (api?.extra_usage ?? null) as Record<string, unknown> | null;
  const cost = (payload?.cost ?? null) as Record<string, number> | null;
  const context = (payload?.context_window ?? null) as Record<string, number> | null;
  const model = (payload?.model ?? null) as { display_name?: string; id?: string } | null;
  return {
    type: "ext_claude_usage_details",
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    limits,
    meter: (api?.meter ?? null) as unknown,
    spend,
    extra_usage: extra ? { enabled: extra.is_enabled === true, monthly_limit: extra.monthly_limit ?? null, used_credits: extra.used_credits ?? null, currency: extra.currency ?? null } : null,
    latest_session: payload
      ? {
          session_id: payload.session_id ?? null,
          name: payload.session_name ?? null,
          model: model?.display_name ?? model?.id ?? null,
          cost_usd: cost?.total_cost_usd ?? null,
          duration_ms: cost?.total_duration_ms ?? null,
          api_duration_ms: cost?.total_api_duration_ms ?? null,
          lines_added: cost?.total_lines_added ?? null,
          lines_removed: cost?.total_lines_removed ?? null,
          context_used_percent: context?.used_percentage ?? null,
          context_size: context?.context_window_size ?? null,
        }
      : null,
    models_session: await modelUsageBetween(sessionStart),
    models_week: await modelUsageBetween(weekStart),
    session_window_start_ms: sessionStart,
    week_window_start_ms: weekStart,
    usage_age_seconds: current.length > 0 ? ageOfWindows(current) : null,
  };
}
