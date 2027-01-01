import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { errorLogPath, notificationLogPath } from "./paths.js";

const MAX_LOG_BYTES = 1 << 20;
const REPEAT_WINDOW_MS = 60_000;

export interface ErrorRecord {
  at: string;
  source: string;
  message: string;
  pane_id: string | null;
}

export type NotificationResult = "published" | "shown" | "failed" | "skipped";

export interface NotificationRecord {
  at: string;
  source: string;
  title: string;
  body: string | null;
  result: NotificationResult;
  reason: string | null;
}

const lastError = new Map<string, number>();

function appendRecord(path: string, record: object): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    if (statSync(path).size > MAX_LOG_BYTES) writeFileSync(path, readFileSync(path, "utf8").slice(-MAX_LOG_BYTES / 2).replace(/^[^\n]*\n/, ""));
  } catch {
    return;
  }
}

function readRecords<T>(path: string, limit: number): T[] {
  try {
    const records: T[] = [];
    for (const line of readFileSync(path, "utf8").split("\n").filter(Boolean).slice(-limit)) {
      try {
        records.push(JSON.parse(line) as T);
      } catch {
        continue;
      }
    }
    return records.reverse();
  } catch {
    return [];
  }
}

export function recordError(source: string, error: unknown, paneId: string | null = null): void {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
  const key = `${source}\n${message}`;
  const now = Date.now();
  if (now - (lastError.get(key) ?? 0) < REPEAT_WINDOW_MS) return;
  lastError.set(key, now);
  appendRecord(errorLogPath(), { at: new Date(now).toISOString(), source, message, pane_id: paneId } satisfies ErrorRecord);
}

export function recentErrors(limit = 200): ErrorRecord[] {
  return readRecords<ErrorRecord>(errorLogPath(), limit);
}

export function recordNotification(source: string, title: string, body: string | null, result: NotificationResult, reason: string | null = null): void {
  appendRecord(notificationLogPath(), { at: new Date().toISOString(), source, title: title.slice(0, 200), body: body === null ? null : body.slice(0, 400), result, reason } satisfies NotificationRecord);
}

export function recentNotifications(limit = 100): NotificationRecord[] {
  return readRecords<NotificationRecord>(notificationLogPath(), limit);
}
