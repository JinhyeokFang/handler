import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import type * as Sdk from "@anthropic-ai/claude-agent-sdk";
import { readEnv, tr, type ClaudeSdkStatus } from "@handler/shared";
import { ApiFailure } from "../state.js";

const NAME = "@anthropic-ai/claude-agent-sdk";
export const CLAUDE_SDK = {
  version: "0.3.355",
  integrity: "sha512-17eq37sz6AMnrKjmIcFA840LZX6lUFTYk2NGNtoKPH9zwTeKXs7GkROWNV7lpC8ipIfGERQ/ZhNA8YwKsyfyxQ==",
  terms: "https://code.claude.com/docs/en/legal-and-compliance",
};
const REGISTRY = "https://registry.npmjs.org";
const DOWNLOAD_LIMIT_MS = 60_000;
const ENTRY = "sdk.mjs";
const BLOCK = 512;

let loaded: typeof Sdk | null = null;
let installing: Promise<void> | null = null;
let problem: string | null = null;
const broken = new Set<string>();

export class ClaudeSdkMissing extends ApiFailure {
  constructor() {
    super("claude_sdk_missing", tr("agent.sdk_missing"));
  }
}

export function claudeSdkDir(version = CLAUDE_SDK.version): string {
  const data = process.env.XDG_DATA_HOME || (process.platform === "win32" && process.env.LOCALAPPDATA) || join(homedir(), ".local", "share");
  return join(data, "handler", "claude-agent-sdk", version);
}

export const claudeSdkReady = (): boolean => loaded !== null;

export function claudeSdkStatus(): ClaudeSdkStatus {
  return { version: CLAUDE_SDK.version, ready: loaded !== null, installing: installing !== null, problem, terms: CLAUDE_SDK.terms };
}

function kept(): string[] {
  const parent = dirname(claudeSdkDir());
  if (!existsSync(parent)) return [];
  const numbers = (version: string) => version.split(".").map(Number);
  return readdirSync(parent)
    .filter((version) => /^\d+\.\d+\.\d+$/.test(version) && existsSync(join(parent, version, ENTRY)))
    .sort((a, b) => numbers(b).reduce((order, part, at) => order || part - numbers(a)[at]!, 0));
}

async function read(version: string): Promise<typeof Sdk | null> {
  const { href } = pathToFileURL(join(claudeSdkDir(version), ENTRY));
  try {
    const found = (await import(broken.has(version) ? `${href}?${Date.now()}` : href)) as typeof Sdk;
    broken.delete(version);
    return found;
  } catch (error) {
    broken.add(version);
    problem = (error as Error).message;
    console.error(`claude agent sdk ${version}: ${problem}`);
    return null;
  }
}

export async function loadClaudeSdk(): Promise<void> {
  try {
    loaded = (await import(NAME)) as typeof Sdk;
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
  }
  const older = kept();
  const versions = older.includes(CLAUDE_SDK.version) ? [CLAUDE_SDK.version, ...older.filter((each) => each !== CLAUDE_SDK.version)] : older;
  let version: string | undefined;
  for (version of versions) if ((loaded = await read(version))) break;
  if (loaded && version !== CLAUDE_SDK.version) void installClaudeSdk().catch((error: Error) => console.error(`claude agent sdk ${CLAUDE_SDK.version}: ${error.message}`));
}

export function unpack(archive: Buffer, into: string): void {
  const tar = gunzipSync(archive);
  const text = (from: number, length: number) => tar.subarray(from, from + length).toString("utf8").replace(/\0.*$/s, "");
  for (let at = 0; at + BLOCK <= tar.length && tar[at] !== 0; ) {
    const size = Number.parseInt(text(at + 124, 12).trim() || "0", 8);
    const kind = text(at + 156, 1);
    const name = [text(at + 345, 155), text(at, 100)].filter(Boolean).join("/");
    const body = tar.subarray(at + BLOCK, at + BLOCK + size);
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (kind !== "0" && kind !== "") continue;
    const path = resolve(into, name.split("/").slice(1).join("/"));
    if (!path.startsWith(resolve(into) + sep)) throw new Error(`${name} points outside the package`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }
}

async function download(): Promise<Buffer> {
  const registry = (readEnv("NPM_REGISTRY") || REGISTRY).replace(/\/+$/, "");
  const url = `${registry}/${NAME}/-/claude-agent-sdk-${CLAUDE_SDK.version}.tgz`;
  const answer = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_LIMIT_MS) }).catch((error: Error) => {
    throw new Error(tr("agent.sdk_unreachable", { url, detail: (error.cause as Error | undefined)?.message ?? error.message }));
  });
  if (!answer.ok) throw new Error(tr("agent.sdk_unreachable", { url, detail: String(answer.status) }));
  const archive = Buffer.from(await answer.arrayBuffer());
  if (`sha512-${createHash("sha512").update(archive).digest("base64")}` !== CLAUDE_SDK.integrity) throw new Error(tr("agent.sdk_changed", { url }));
  return archive;
}

async function install(): Promise<void> {
  const target = claudeSdkDir();
  if (existsSync(join(target, ENTRY)) && !loaded && !broken.has(CLAUDE_SDK.version)) loaded = await read(CLAUDE_SDK.version);
  if (!existsSync(join(target, ENTRY)) || broken.has(CLAUDE_SDK.version)) {
    const archive = await download();
    mkdirSync(dirname(target), { recursive: true });
    const fresh = mkdtempSync(`${target}.new-`);
    try {
      unpack(archive, fresh);
      if (!existsSync(join(fresh, ENTRY))) throw new Error(`${ENTRY} is missing from the package`);
      rmSync(target, { recursive: true, force: true });
      renameSync(fresh, target);
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  }
  loaded ??= await read(CLAUDE_SDK.version);
  if (!loaded) throw new Error(problem ?? ENTRY);
  problem = null;
  for (const version of kept()) if (version !== CLAUDE_SDK.version) rmSync(claudeSdkDir(version), { recursive: true, force: true });
}

export function installClaudeSdk(): Promise<void> {
  problem = null;
  installing ??= install()
    .catch((error: Error) => {
      problem = error.message;
      throw error;
    })
    .finally(() => (installing = null));
  return installing;
}

function sdk(): typeof Sdk {
  if (!loaded) throw new ClaudeSdkMissing();
  return loaded;
}

export const query: typeof Sdk.query = (given) => sdk().query(given);
export const forkSession: typeof Sdk.forkSession = async (...given) => await sdk().forkSession(...given);
export const getSessionInfo: typeof Sdk.getSessionInfo = async (...given) => await sdk().getSessionInfo(...given);
export const getSessionMessages: typeof Sdk.getSessionMessages = async (...given) => await sdk().getSessionMessages(...given);
export const listSessions: typeof Sdk.listSessions = async (...given) => await sdk().listSessions(...given);
