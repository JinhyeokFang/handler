import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sessionDataDir, type AgentUiImage } from "@handler/shared";

interface Kept {
  text: string;
  images: AgentUiImage[];
}

const KEEP_MS = 30 * 86_400_000;

const folder = (): string => join(sessionDataDir(), "agent-pictures");
const pathOf = (agent: string, sessionId: string): string => join(folder(), `${createHash("sha256").update(`${agent}\n${sessionId}`).digest("hex").slice(0, 32)}.json`);

function read(path: string): Kept[] {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Kept[];
  } catch {
    return [];
  }
}

function dropOld(): void {
  for (const name of readdirSync(folder())) {
    const path = join(folder(), name);
    if (Date.now() - statSync(path).mtimeMs > KEEP_MS) rmSync(path, { force: true });
  }
}

export function keepPictures(agent: string, sessionId: string, text: string, images: AgentUiImage[]): void {
  const path = pathOf(agent, sessionId);
  mkdirSync(folder(), { recursive: true });
  if (!existsSync(path)) dropOld();
  writeFileSync(path, JSON.stringify([...read(path), { text: text.trim(), images }]), { mode: 0o600 });
}

export function keptPictures(agent: string, sessionId: string): (text: string) => AgentUiImage[] {
  const left = read(pathOf(agent, sessionId));
  return (text) => {
    const at = left.findIndex((kept) => kept.text === text.trim());
    return at < 0 ? [] : left.splice(at, 1)[0]!.images;
  };
}
