import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { domainToASCII } from "node:url";

const OPENED = "md|html?|csv|tsv|xlsx?|docx?|pptx?|pdf|png|jpe?g|gif|webp|svg|mp4|mov|webm|m4a|mp3|wav|zip";
const FILE = new RegExp(`(?<![\\w.:/~-])(?:~|/[^\\s/"'\`<>|:*?()\\[\\]{},;\\\\]+)(?:/[^\\s/"'\`<>|:*?()\\[\\]{},;\\\\]+)+\\.(?:${OPENED})(?![\\w.])`, "gi");
const NAME = new RegExp(`\\.(?:${OPENED})$`, "i");
const SCREEN = /https?:\/\/(?:(?:localhost|127\.0\.0\.1):(?<port>\d{2,5})(?!\d)|(?<name>(?:[\p{L}\p{N}_-]+\.)+localhost)(?![\p{L}\p{N}_.-])(?::(?<gate>\d{2,5})(?!\d))?)(?<path>\/[^\s"'`<>()[\]{}|\\?#]*)?/giu;
const WEB_PORT = 80;
const EDITS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const MOST_TEXT = 200_000;
const MOST_FILES = 60;

export interface ScreenSeen {
  port: number;
  path: string | null;
  name?: string;
}

export interface NamedServer {
  port: number;
  hosts: (string | null)[];
}

export function filesIn(text: string): string[] {
  const found = (text.slice(0, MOST_TEXT).match(FILE) ?? []).map((path) => resolve(path.replace(/^~(?=\/)/, homedir())));
  return [...new Set(found)].slice(0, MOST_FILES);
}

export function opensAsFile(path: string): boolean {
  return NAME.test(path);
}

export function screensIn(text: string): ScreenSeen[] {
  return [...text.slice(0, MOST_TEXT).matchAll(SCREEN)].map(({ groups }) => {
    const { port, name, gate, path } = groups!;
    return { port: Number(port ?? gate ?? WEB_PORT), path: path && path !== "/" ? path : null, ...(name ? { name: domainToASCII(name) } : {}) };
  });
}

export function portNamed(name: string, servers: NamedServer[]): number | null {
  const hosts = servers.flatMap(({ port, hosts }) => hosts.flatMap((host) => (host ? [{ port, host: domainToASCII(host) }] : [])));
  return (hosts.find(({ host }) => host === name) ?? hosts.find(({ host }) => name.endsWith(`.${host}`)))?.port ?? null;
}

export function editedFile(name: string, input: Record<string, unknown>): string | null {
  const path = EDITS.has(name) ? (input.file_path ?? input.notebook_path) : null;
  return typeof path === "string" && isAbsolute(path) ? path : null;
}

export function textsIn(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null) return "";
  return Object.values(value).map(textsIn).filter(Boolean).join("\n");
}
