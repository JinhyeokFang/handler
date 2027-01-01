import { ApiFailure } from "./state.js";

export const METADATA_TTL_MAX_MS = 86_400_000;
export const METADATA_SOURCE_MAX_CHARS = 80;
export const MAX_METADATA_TOKEN_KEYS_PER_REQUEST = 16;
export const MAX_METADATA_TOKEN_KEYS_PER_RESOURCE = 32;
export const MAX_METADATA_TOKEN_KEY_LEN = 32;
export const MAX_METADATA_TOKEN_VALUE_LEN = 80;
export const MAX_SEQUENCE_SOURCES = 32;

export function normalizeMetadataSource(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new ApiFailure("invalid_metadata_source", "metadata source must not be empty");
  if ([...trimmed].length > METADATA_SOURCE_MAX_CHARS) throw new ApiFailure("invalid_metadata_source", "metadata source must be 80 characters or fewer");
  if (!/^[A-Za-z0-9:._-]+$/.test(trimmed)) {
    throw new ApiFailure("invalid_metadata_source", "metadata source may contain only ASCII letters, digits, colon, dot, underscore, and hyphen");
  }
  return trimmed;
}

export function normalizeMetadataTtl(ttl: number | null): number | null {
  if (ttl === null) return null;
  if (ttl < 1) throw new ApiFailure("invalid_metadata_ttl", "metadata ttl_ms must be at least 1");
  if (ttl > METADATA_TTL_MAX_MS) throw new ApiFailure("invalid_metadata_ttl", "metadata ttl_ms must be 86400000 or less");
  return ttl;
}

export function normalizeTokenValue(value: string): string | null {
  const normalized = [...value.trim()].filter((ch) => !/\p{Cc}/u.test(ch)).slice(0, MAX_METADATA_TOKEN_VALUE_LEN).join("");
  return normalized.trim().length > 0 ? normalized.trim() : null;
}

export function normalizeMetadataTokens(raw: Record<string, unknown>): Map<string, string | null> {
  const entries = Object.entries(raw);
  if (entries.length === 0) throw new ApiFailure("invalid_metadata_token", "missing token to set or clear");
  if (entries.length > MAX_METADATA_TOKEN_KEYS_PER_REQUEST) {
    throw new ApiFailure("invalid_metadata_token", `a metadata report may update at most ${MAX_METADATA_TOKEN_KEYS_PER_REQUEST} tokens`);
  }
  const tokens = new Map<string, string | null>();
  for (const [key, value] of entries) {
    if (key.length === 0 || key.length > MAX_METADATA_TOKEN_KEY_LEN || !/^[A-Za-z0-9_-]+$/.test(key)) {
      throw new ApiFailure("invalid_metadata_token", `invalid metadata token key: ${key}`);
    }
    tokens.set(key, typeof value === "string" ? normalizeTokenValue(value) : null);
  }
  return tokens;
}

export class SequenceTracker {
  private readonly sequences = new Map<string, number>();

  isFresh(source: string, seq: number | null): boolean {
    if (seq === null) return true;
    const last = this.sequences.get(source);
    return last === undefined || seq > last;
  }

  accept(source: string, seq: number | null): "accepted" | "stale" | "limit" {
    if (seq === null) return "accepted";
    if (!this.isFresh(source, seq)) return "stale";
    if (!this.sequences.has(source) && this.sequences.size >= MAX_SEQUENCE_SOURCES) return "limit";
    this.sequences.set(source, seq);
    return "accepted";
  }
}

export class MetadataTokens {
  private readonly entries = new Map<string, { value: string; expiresAt: number | null }>();

  patch(patch: Map<string, string | null>, ttl: number | null, now = Date.now()): boolean {
    const expiresAt = ttl === null ? null : now + ttl;
    let changed = false;
    for (const [key, value] of patch) {
      if (value === null) {
        changed = this.entries.delete(key) || changed;
        continue;
      }
      const before = this.entries.get(key);
      if (!before || before.value !== value || before.expiresAt !== expiresAt) {
        this.entries.set(key, { value, expiresAt });
        changed = true;
      }
    }
    return changed;
  }

  keyCountAfterPatch(patch: Map<string, string | null>): number {
    const keys = new Set(this.entries.keys());
    for (const [key, value] of patch) value === null ? keys.delete(key) : keys.add(key);
    return keys.size;
  }

  expire(now = Date.now()): boolean {
    let changed = false;
    for (const [key, token] of this.entries) {
      if (token.expiresAt !== null && token.expiresAt <= now) {
        this.entries.delete(key);
        changed = true;
      }
    }
    return changed;
  }

  values(): Record<string, string> | undefined {
    if (this.entries.size === 0) return undefined;
    const out: Record<string, string> = {};
    for (const [key, token] of this.entries) out[key] = token.value;
    return out;
  }
}
