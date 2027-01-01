import type source from "./locales/ko.json";

export type MessageKey = keyof typeof source;
export type Messages = Record<string, string>;
export type MessageValues = Record<string, string | number | null | undefined>;

export interface Catalog {
  language: string;
  locale: string;
  messages: Messages;
}

const PARTICLES: Record<string, [string, string]> = { 을: ["을", "를"], 은: ["은", "는"], 이: ["이", "가"], 과: ["과", "와"], 으로: ["으로", "로"] };
const SLOT = /\{\{|\}\}|\{(\w+)(?:([:#])([^{}]+))?\}/g;

let current: Catalog | null = null;
let readSource: (() => Catalog) | null = null;

export function setCatalog(catalog: Catalog): void {
  current = catalog;
}

export function setCatalogSource(read: () => Catalog): void {
  readSource = read;
  current = null;
}

function catalog(): Catalog {
  return (current ??= readSource?.() ?? { language: "en", locale: "en-US", messages: {} });
}

export function language(): string {
  return catalog().language;
}

export function locale(): string {
  return catalog().locale;
}

function ending(text: string): "none" | "rieul" | "closed" {
  const last = /[가-힣a-z0-9](?=[^가-힣a-z0-9]*$)/i.exec(text)?.[0]?.toLowerCase();
  if (!last) return "none";
  if (last >= "가" && last <= "힣") {
    const tail = (last.charCodeAt(0) - 0xac00) % 28;
    return tail === 0 ? "none" : tail === 8 ? "rieul" : "closed";
  }
  if ("178l".includes(last)) return "rieul";
  return "036mnbckp".includes(last) ? "closed" : "none";
}

export function withParticle(text: string | number, particle: string): string {
  const pair = PARTICLES[particle];
  if (!pair) return `${text}${particle}`;
  const end = ending(String(text));
  const closed = particle === "으로" ? end === "closed" : end !== "none";
  return `${text}${pair[closed ? 0 : 1]}`;
}

const numbers = new Map<string, Intl.NumberFormat>();
const dates = new Map<string, Intl.DateTimeFormat>();
const plurals = new Map<string, Intl.PluralRules>();

function kept<T>(made: Map<string, T>, options: object, make: (tag: string) => T): T {
  const tag = locale();
  const key = `${tag} ${JSON.stringify(options)}`;
  const old = made.get(key);
  if (old) return old;
  const fresh = make(tag);
  made.set(key, fresh);
  return fresh;
}

export function formatNumber(value: number, options: Intl.NumberFormatOptions = {}): string {
  return kept(numbers, options, (tag) => new Intl.NumberFormat(tag, options)).format(value);
}

export function formatDate(value: Date | number | string, options: Intl.DateTimeFormatOptions): string {
  return kept(dates, options, (tag) => new Intl.DateTimeFormat(tag, options)).format(new Date(value));
}

export function hourCycle(): "h23" | undefined {
  return language() === "ko" ? "h23" : undefined;
}

export function formatTime(value: Date | number | string): string {
  return formatDate(value, language() === "ko" ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : { hour: "numeric", minute: "2-digit" });
}

function counted(value: string | number, forms: string[]): string {
  const rules = kept(plurals, {}, (tag) => new Intl.PluralRules(tag));
  const count = typeof value === "number" ? value : Number(value.replace(/[^\d.-]/g, ""));
  const at = rules.resolvedOptions().pluralCategories.indexOf(rules.select(count));
  return forms[at] ?? forms.at(-1)!;
}

export function fillMessage(message: string, values: MessageValues = {}): string {
  return message.replace(SLOT, (whole, name: string | undefined, kind: string | undefined, rest: string | undefined) => {
    if (name === undefined) return whole[0]!;
    if (!(name in values)) return whole;
    const value = values[name] ?? "";
    if (kind === "#") return counted(value, rest!.split("|"));
    if (kind === ":") return rest === "n" ? formatNumber(Number(value)) : withParticle(value, rest!);
    return String(value);
  });
}

export type Translate = (key: string, values?: MessageValues) => string;

export function translator(messages: () => Messages): Translate {
  return (key, values) => {
    const message = messages()[key];
    return message === undefined ? key : fillMessage(message, values);
  };
}

export const tr: (key: MessageKey, values?: MessageValues) => string = translator(() => catalog().messages);
