import { tr } from "@handler/shared/i18n";
import type { BrowserLogin, BrowserOpen } from "@handler/shared";

export const PARTITION_PREFIX = "persist:browser-";

const TOOL_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const REASON_LIMIT = 80;

type StoredCookie = { name: string; value: string; domain?: string; path?: string; expirationDate?: number; httpOnly?: boolean; secure?: boolean; sameSite: string };

function urlOf(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

export function isWebUrl(raw: string): boolean {
  const protocol = urlOf(raw)?.protocol;
  return protocol === "https:" || protocol === "http:";
}

export function mayRequest(raw: string): boolean {
  return ["https:", "http:", "wss:", "ws:", "data:", "blob:"].includes(urlOf(raw)?.protocol ?? "");
}

export function mayNavigate(raw: string): boolean {
  return ["https:", "http:", "about:", "data:", "blob:"].includes(urlOf(raw)?.protocol ?? "");
}

export function isGoogleLogin(raw: string): boolean {
  return urlOf(raw)?.hostname === "accounts.google.com";
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function parseOpen(message: Record<string, unknown>): BrowserOpen {
  const { tool, reason, url, guard = false, domains = [], storage = [], fresh = {} } = message;
  if (typeof tool !== "string" || !TOOL_NAME.test(tool)) throw new Error(tr("app.a_tool_name_can_have_up"));
  if (typeof reason !== "string" || !reason.trim() || reason.length > REASON_LIMIT) throw new Error(tr("app.give_a_reason_for_opening_the", { limit: REASON_LIMIT }));
  if (typeof url !== "string" || !isWebUrl(url)) throw new Error(tr("app.only_http_and_https_urls_can"));
  if (typeof guard !== "boolean") throw new Error(tr("app.guard_must_be_true_or_false"));
  if (!strings(domains) || !domains.every((domain) => DOMAIN.test(domain))) throw new Error(tr("app.domains_must_look_like_example_com"));
  const places = storage as { origin: string; keys?: string[] }[];
  if (!Array.isArray(storage) || !places.every((place) => typeof place?.origin === "string" && urlOf(place.origin)?.origin === place.origin && (place.keys === undefined || strings(place.keys)))) throw new Error(tr("app.storage_origin_must_look_like_https"));
  if (!places.every(({ origin }) => belongsTo(new URL(origin).hostname, domains))) throw new Error(tr("app.storage_origin_must_be_one_of"));
  const cleared = fresh as { cookies?: string[]; storage?: boolean };
  if (typeof fresh !== "object" || fresh === null || (cleared.cookies !== undefined && !strings(cleared.cookies))) throw new Error(tr("app.fresh_cookies_must_be_a_list"));
  return { tool, reason: reason.trim(), url, guard, domains, storage: places, fresh: { cookies: cleared.cookies ?? [], storage: cleared.storage === true } };
}

export function belongsTo(host: string, domains: string[]): boolean {
  const name = host.replace(/^\./, "").toLowerCase();
  return domains.some((domain) => name === domain || name.endsWith(`.${domain}`));
}

function sameSiteOf(cookie: StoredCookie): "Strict" | "Lax" | "None" {
  if (cookie.sameSite === "strict") return "Strict";
  return cookie.sameSite === "no_restriction" && cookie.secure ? "None" : "Lax";
}

export function loginCookies(cookies: StoredCookie[], domains: string[]): BrowserLogin["cookies"] {
  return cookies
    .filter((cookie) => cookie.domain && belongsTo(cookie.domain, domains))
    .map((cookie) => ({
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain!,
      path: cookie.path ?? "/",
      expires: cookie.expirationDate ?? -1,
      httpOnly: cookie.httpOnly ?? false,
      secure: cookie.secure ?? false,
      sameSite: sameSiteOf(cookie),
    }));
}

export function bodyText(parts: { bytes?: Uint8Array }[] | undefined): string {
  return Buffer.concat((parts ?? []).map((part) => Buffer.from(part.bytes ?? []))).toString("utf8");
}
