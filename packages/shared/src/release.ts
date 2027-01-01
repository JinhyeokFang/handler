import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";

const ANSWER_MS = 20_000;
const DOWNLOAD_MS = 30 * 60_000;
const MOST_BYTES = 1024 * 1024 * 1024;

export interface ReleaseFile {
  name: string;
  url: string;
  size: number;
  sha256: string;
}

export interface Release {
  version: string;
  notes: string;
  page: string;
  files: ReleaseFile[];
}

interface GithubRelease {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  body: string | null;
  html_url: string;
  assets: { name: string; browser_download_url: string; size: number; digest?: string | null }[];
}

type Fetch = typeof fetch;

function isSafe(address: string): boolean {
  try {
    const { protocol, hostname } = new URL(address);
    return protocol === "https:" || (protocol === "http:" && hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

interface Version {
  numbers: [number, number, number];
  before: (string | number)[];
}

function versionOf(text: string): Version | null {
  const found = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(text.trim());
  if (!found) return null;
  return { numbers: [Number(found[1]), Number(found[2]), Number(found[3])], before: (found[4]?.split(".") ?? []).map((part) => (/^\d+$/.test(part) ? Number(part) : part)) };
}

export function isNewer(version: string, than: string): boolean {
  const [a, b] = [versionOf(version), versionOf(than)];
  if (!a || !b) return false;
  for (const index of [0, 1, 2] as const) if (a.numbers[index] !== b.numbers[index]) return a.numbers[index] > b.numbers[index];
  if (a.before.length === 0 || b.before.length === 0) return a.before.length === 0 && b.before.length > 0;
  for (let index = 0; index < Math.max(a.before.length, b.before.length); index += 1) {
    const [one, other] = [a.before[index], b.before[index]];
    if (one === other) continue;
    if (one === undefined || other === undefined) return other === undefined;
    if (typeof one === typeof other) return one > other;
    return typeof one === "string";
  }
  return false;
}

function readRelease(release: GithubRelease): Release | null {
  if (release.draft || !versionOf(release.tag_name)) return null;
  const files = release.assets.flatMap(({ name, browser_download_url: url, size, digest }) => {
    const sha256 = /^sha256:([0-9a-f]{64})$/.exec(digest ?? "")?.[1];
    return sha256 && isSafe(url) ? [{ name, url, size, sha256 }] : [];
  });
  return { version: release.tag_name.replace(/^v/, ""), notes: release.body ?? "", page: release.html_url, files };
}

export async function newestRelease(address: string, channel: "stable" | "preview", current: string, get: Fetch = fetch): Promise<Release | null> {
  if (!isSafe(address)) throw new NoReleases(address);
  const answer = await get(address, { headers: { accept: "application/vnd.github+json", "user-agent": "Handler" }, signal: AbortSignal.timeout(ANSWER_MS) });
  if (answer.status === 404) throw new NoReleases(address);
  if (!answer.ok) throw new Error(`GitHub ${answer.status}`);
  let newest: Release | null = null;
  for (const each of (await answer.json()) as GithubRelease[]) {
    const release = channel === "stable" && each.prerelease ? null : readRelease(each);
    if (release && isNewer(release.version, newest?.version ?? current)) newest = release;
  }
  return newest;
}

export function fileFor({ files, version }: Release, kind: "app" | "server", platform: string = process.platform, arch: string = process.arch): ReleaseFile | null {
  const system = platform === "darwin" ? "mac" : platform === "win32" ? "windows" : platform;
  const names = kind === "app" ? [`Handler-${version}-${system}-${arch}.${platform === "linux" ? "AppImage" : "zip"}`] : [`handler-server-${version}-${system}-${arch}.tar.gz`];
  return files.find(({ name }) => names.includes(name)) ?? null;
}

export async function download(file: ReleaseFile, path: string, told: (share: number) => void = () => undefined, get: Fetch = fetch): Promise<void> {
  if (file.size > MOST_BYTES) throw new Error(`${file.name}: ${file.size}`);
  const answer = await get(file.url, { headers: { "user-agent": "Handler" }, signal: AbortSignal.timeout(DOWNLOAD_MS) });
  if (!answer.ok || !answer.body) throw new Error(`${file.name}: ${answer.status}`);
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    await pipeline(
      Readable.fromWeb(answer.body as ReadableStream<Uint8Array>),
      async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          bytes += chunk.length;
          if (bytes > file.size) throw new DamagedDownload(file.name);
          hash.update(chunk);
          yield chunk;
          told(bytes / file.size);
        }
      },
      createWriteStream(path, { mode: 0o600 }),
    );
    if (bytes !== file.size || hash.digest("hex") !== file.sha256) throw new DamagedDownload(file.name);
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
}

export class DamagedDownload extends Error {}

export class NoReleases extends Error {
  constructor(address: string) {
    super(`no releases at ${address}`);
  }
}
