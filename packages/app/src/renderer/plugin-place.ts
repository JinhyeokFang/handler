import { tr } from "@handler/shared/i18n";

const SPOT = /handler-plugin:\/\/local\/[^/\s]+\/[^/\s]+\/([^\s?:)]+)(?:\?[^\s:)]*)?:(\d+)(?::(\d+))?/;

export function spotOf(text: string): { file: string; line: number } | null {
  const found = SPOT.exec(text);
  return found ? { file: decodeURIComponent(found[1]!), line: Number(found[2]) } : null;
}

export function pluginIn(text: string): string | null {
  const found = /handler-plugin:\/\/local\/([^/\s]+)\//.exec(text)?.[1];
  return found === undefined ? null : decodeURIComponent(found);
}

export function placeAt(url: string, line: number): string | null {
  const spot = line > 0 ? spotOf(`${url}:${line}`) : null;
  return spot && tr("plugins.line_of_file", spot);
}

export function placeOf(error: unknown): string | null {
  const spot = error instanceof Error ? spotOf(error.stack ?? "") : null;
  return spot && tr("plugins.line_of_file", spot);
}
