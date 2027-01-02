import { tr } from "@handler/shared";

export function placeIn(folderUrl: string, error: unknown): string | null {
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  const from = stack.indexOf(folderUrl);
  const found = from < 0 ? null : /^([^\s?:)]+)(?:\?[^\s:)]*)?:(\d+)/.exec(stack.slice(from + folderUrl.length));
  return found && tr("plugins.line_of_file", { file: decodeURIComponent(found[1]!), line: Number(found[2]) });
}
