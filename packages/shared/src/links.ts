export interface LinkSettings {
  ticket_pattern: string;
  ticket_url: string;
  pull_url: string;
}

export interface FoundTicket {
  start: number;
  id: string;
}

const patterns = new Map<string, RegExp>();

function patternOf(source: string, flags: string): RegExp {
  const key = `${flags} ${source}`;
  let pattern = patterns.get(key);
  if (!pattern) patterns.set(key, (pattern = new RegExp(source, flags)));
  return pattern;
}

const FILE_END = "\\.[a-z]";
const WORD = "[A-Za-z\\u0080-\\uffff]";

export function ticketsIn({ ticket_pattern: ticket }: LinkSettings, text: string): FoundTicket[] {
  if (!ticket) return [];
  return [...text.matchAll(patternOf(`(?<![\\w/.-])(?:${ticket})(?![\\w-]|${FILE_END})`, "g"))].flatMap((match) => (match[0] ? [{ start: match.index, id: match[0] }] : []));
}

export function ticketNamed({ ticket_pattern: ticket }: LinkSettings, ...texts: (string | null | undefined)[]): string | null {
  if (!ticket) return null;
  const whole = `(?:${ticket})(?!\\d|-\\d{2}-\\d{2})`;
  const written = patternOf(`(?<![A-Za-z0-9])${whole}`, "g");
  const leading = patternOf(`(?<![^/])${whole}(?=$|/|[-_](?:[^/.]*${WORD}|[^/.]*(?:$|/)))`, "gi");
  const anywhere = patternOf(`(?<![A-Za-z0-9])${whole}`, "gi");
  for (const text of texts) {
    if (!text) continue;
    for (const pattern of [written, /[\s.]/.test(text) ? leading : anywhere]) {
      const found = [...text.matchAll(pattern)].find(([id]) => id && !/\D0\d*$/.test(id));
      if (found) return found[0].toUpperCase();
    }
  }
  return null;
}

export function ticketLink({ ticket_url: url }: LinkSettings, id: string): string | null {
  return url ? url.replaceAll("{id}", encodeURIComponent(id)) : null;
}

export function pullLink({ pull_url: url }: LinkSettings, repo: string, number: number): string | null {
  return url ? url.replaceAll("{repo}", repo).replaceAll("{number}", String(number)) : null;
}
