import type { OsName } from "@handler/shared/os-name";

const CONTROL = /[\x00-\x1f\x7f-\x9f]/;
const READ_BY_A_WINDOWS_SHELL = /[$`%!"\u201c-\u201f]/;

function quoteForUnix(path: string): string {
  if (CONTROL.test(path)) {
    const octal = (ch: string) => [...new TextEncoder().encode(ch)].map((byte) => `\\${byte.toString(8).padStart(3, "0")}`).join("");
    return `$'${path.replace(/[\\']/g, "\\$&").replace(new RegExp(CONTROL, "g"), octal)}'`;
  }
  return /^[A-Za-z0-9/._\-+=:@%~,]+$/.test(path) ? path : `'${path.replace(/'/g, "'\\''")}'`;
}

export function quotePath(path: string, os: OsName): string | null {
  if (os !== "windows" || path.startsWith("/")) return quoteForUnix(path);
  if (CONTROL.test(path) || READ_BY_A_WINDOWS_SHELL.test(path)) return null;
  return `"${path.replace(/\\$/, "/")}"`;
}
