import { tr } from "./i18n.js";
import { createHmac, randomBytes } from "node:crypto";

const SALT = randomBytes(16);
const PLACEHOLDER = /‹숨김 ([0-9a-f]{12})›/g;
const SECRET_NAME = /(token|secret|passw(or)?d|passphrase|api[-_]?key|access[-_]?key|private[-_]?key|credential|cookie|authorization|bearer)/i;
const COMMAND_NAME = /helper$/i;
const PLAIN_VALUE = /^(\d{1,9}|true|false|\$\{?[A-Za-z_][A-Za-z0-9_]*(:-)?\}?)$/;
const VALUE = "(?![~/.$<{‹])(?=[^\\s\"'`,;]*\\d)(?=[^\\s\"'`,;]*[A-Za-z])[^\\s\"'`,;]{16,}";
const SECRET_TEXT = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[a-z]-[A-Za-z0-9-]{10,}/g,
  /\blin_(?:api|oauth|wh)_[A-Za-z0-9]{16,}/g,
  /\bntn_[A-Za-z0-9]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g,
  /(?<=\bBearer\s+)(?![$<{‹])[A-Za-z0-9._~+/=-]{8,}/g,
  /(?<=:\/\/[^\s/:@]+:)(?![$<{‹])[^\s/@]+(?=@)/g,
  new RegExp(`(?<=(?:token|secret|passw(?:or)?d|api[-_]?key|access[-_]?key)["']?\\s*[=: ]\\s*["']?)${VALUE}`, "gi"),
];

const known = new Map<string, string>();

function hide(secret: string): string {
  const id = createHmac("sha256", SALT).update(secret).digest("hex").slice(0, 12);
  known.set(id, secret);
  return `‹숨김 ${id}›`;
}

export function maskText(text: string): string {
  let out = text;
  for (const pattern of SECRET_TEXT) out = out.replace(pattern, (match) => hide(match));
  return out;
}

export function findSecrets(text: string): { line: number; text: string }[] {
  return SECRET_TEXT.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => ({ line: text.slice(0, match.index).split("\n").length, text: `${match[0].slice(0, 4)}…` }))).sort((a, b) => a.line - b.line);
}

export function maskJson(value: unknown, name = "", secret = false): unknown {
  if (typeof value === "string") {
    if (!value || PLAIN_VALUE.test(value)) return value;
    return secret && !COMMAND_NAME.test(name) ? hide(value) : maskText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      const flag = value[index - 1];
      return maskJson(item, name, typeof flag === "string" && /^--?[\w-]+$/.test(flag) && SECRET_NAME.test(flag));
    });
  }
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, maskJson(item, key, SECRET_NAME.test(key) || name === "headers")]));
}

export function unmaskText(text: string): string {
  return text.replace(PLACEHOLDER, (_, id: string) => {
    const secret = known.get(id);
    if (secret === undefined) throw new Error(tr("settings.couldnt_find_the_original_of_a"));
    return secret;
  });
}

export function unmaskJson<T>(value: T): T {
  if (typeof value === "string") return unmaskText(value) as T;
  if (Array.isArray(value)) return value.map((item) => unmaskJson(item)) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unmaskJson(item)])) as T;
}
