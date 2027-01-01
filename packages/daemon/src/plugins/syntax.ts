import { execFile } from "node:child_process";
import { relative, sep } from "node:path";
import { tr } from "@handler/shared";

const MOST_FILES = 30;
const LIMIT_MS = 5_000;

export async function syntaxPlace(root: string, files: string[]): Promise<string | null> {
  for (const file of files.slice(0, MOST_FILES)) {
    const said = await new Promise<string>((resolve) => execFile(process.execPath, ["--check", file], { timeout: LIMIT_MS }, (error, _out, err) => resolve(error ? err : "")));
    const line = /SyntaxError/.test(said) ? /^.*:(\d+)\r?\n/.exec(said)?.[1] : undefined;
    if (line) return tr("plugins.line_of_file", { file: relative(root, file).split(sep).join("/"), line: Number(line) });
  }
  return null;
}
