import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

const MENTION = /(?:^|\s)@(?:"([^"]+)"|(\S+))/g;

export function mentioned(text: string, cwd: string): string[] {
  const named = [...text.matchAll(MENTION)].map(([, quoted, plain]) => quoted ?? plain!.replace(/[,.;:!?)]+$/, ""));
  const paths = named.map((name) => (name.startsWith("~/") ? join(homedir(), name.slice(2)) : isAbsolute(name) ? name : resolve(cwd, name)));
  return [...new Set(paths)].filter((path) => existsSync(path));
}
