export const QUOTE_LIMIT = 2_000;
const JOINER = "\u2060";

export function quoted(quote: string, text: string): string {
  const trimmed = quote.trim();
  const shown = trimmed.length > QUOTE_LIMIT ? `${trimmed.slice(0, QUOTE_LIMIT).trimEnd()}…` : trimmed;
  const kept = shown.replace(/(^|\s)@(?=\S)/g, `$1@${JOINER}`);
  return `${kept.split("\n").map((line) => `> ${line}`.trimEnd()).join("\n")}\n\n${text}`;
}

export function splitQuote(text: string): { quote: string | null; text: string } {
  const match = /^((?:>[^\n]*\n)+)\n([\s\S]+)$/.exec(text);
  if (!match) return { quote: null, text };
  return { quote: match[1]!.trimEnd().split("\n").map((line) => line.replace(/^> ?/, "")).join("\n").replaceAll(JOINER, ""), text: match[2]! };
}

export function letters(text: string): string {
  return text.replace(/\]\([^)]*\)/g, "").replace(/[^\p{L}\p{N}]/gu, "");
}
