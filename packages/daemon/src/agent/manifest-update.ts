import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { loadConfig, readEnv } from "@handler/shared";
import { ApiFailure } from "../state.js";
import { type Agent, parseAgentLabel } from "./agents.js";
import { compareManifestVersions, manifestStateRoot, parseRemoteManifestForAgent, remoteManifestPath, setRemoteStatusReader } from "./manifest.js";

const CATALOG_URL_ENV = "AGENT_DETECTION_MANIFEST_CATALOG_URL";
const MAX_FETCH_BYTES = 256 * 1024;

export interface AgentRemoteStatus {
  cached_version?: string;
  attempted_version?: string;
  last_checked_unix?: number;
  last_result: string;
  last_error?: string;
}

export interface ManifestUpdateStatus {
  last_check_unix?: number;
  last_result?: string;
  agents: Record<string, AgentRemoteStatus>;
}

function statusPath(): string {
  return join(manifestStateRoot(), "status.toml");
}

export function readManifestStatus(): ManifestUpdateStatus {
  try {
    const parsed = parseToml(readFileSync(statusPath(), "utf8")) as unknown as ManifestUpdateStatus;
    return { ...parsed, agents: parsed.agents ?? {} };
  } catch {
    return { agents: {} };
  }
}

setRemoteStatusReader((agent) => {
  const status = readManifestStatus().agents[agent];
  return status ? { lastResult: status.last_result, lastError: status.last_error ?? null } : null;
});

function writeAtomic(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, content);
  renameSync(temp, path);
}

function saveStatus(status: ManifestUpdateStatus): void {
  writeAtomic(statusPath(), stringifyToml(status as unknown as Record<string, unknown>));
}

export function catalogUrl(): string | null {
  return readEnv(CATALOG_URL_ENV)?.trim() || loadConfig().config.update.manifest_catalog.trim() || null;
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (Buffer.byteLength(text) > MAX_FETCH_BYTES) throw new Error(`response exceeds ${MAX_FETCH_BYTES} bytes`);
  return text;
}

function parseCatalog(content: string): { agent: Agent; path: string }[] {
  let catalog: Record<string, unknown>;
  try {
    catalog = parseToml(content) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`failed to parse catalog TOML: ${(err as Error).message}`);
  }
  if (catalog.schema_version !== 1) throw new Error(`unsupported catalog schema_version ${String(catalog.schema_version)}`);
  const seen = new Set<string>();
  const agents: { agent: Agent; path: string }[] = [];
  for (const raw of (catalog.agents as { id: string; path: string }[] | undefined) ?? []) {
    const agent = parseAgentLabel(raw.id);
    if (!agent) continue;
    if (!raw.path || raw.path.trim().length === 0) throw new Error(`catalog entry ${raw.id} has an empty path`);
    if (raw.path.includes("://") || raw.path.startsWith("/") || raw.path.split("/").includes("..")) throw new Error(`catalog entry ${raw.id} has an unsafe path ${raw.path}`);
    if (seen.has(agent)) throw new Error(`catalog contains duplicate agent ${raw.id}`);
    seen.add(agent);
    agents.push({ agent, path: raw.path });
  }
  return agents;
}

function cachedRemoteVersion(agent: Agent): string | null {
  try {
    return parseRemoteManifestForAgent(agent, readFileSync(remoteManifestPath(agent), "utf8")).version;
  } catch {
    return null;
  }
}

export async function updateAgentManifests(): Promise<ManifestUpdateStatus> {
  const url = catalogUrl();
  if (!url) throw new ApiFailure("agent_manifest_update_unavailable", `remote agent detection updates are not configured; set update.manifest_catalog in config.toml or HANDLER_${CATALOG_URL_ENV} to a catalog URL`);
  const now = Math.floor(Date.now() / 1000);
  const status = readManifestStatus();
  let catalog: { agent: Agent; path: string }[];
  try {
    catalog = parseCatalog(await fetchText(url));
  } catch (err) {
    status.last_check_unix = now;
    status.last_result = `failed: ${(err as Error).message}`;
    saveStatus(status);
    return status;
  }
  status.last_check_unix = now;
  status.last_result = "checked";
  for (const entry of catalog) {
    const cached = cachedRemoteVersion(entry.agent);
    try {
      const content = await fetchText(new URL(entry.path, url).toString()).catch((err: Error) => {
        throw new Error(`fetch failed: ${err.message}`);
      });
      const parsed = parseRemoteManifestForAgent(entry.agent, content);
      const version = parsed.version!;
      if (cached && compareManifestVersions(version, cached) < 0) throw new Error(`remote version ${version} is older than cached ${cached}`);
      if (cached && compareManifestVersions(version, cached) === 0) {
        const committed = existsSync(remoteManifestPath(entry.agent)) ? readFileSync(remoteManifestPath(entry.agent), "utf8") : "";
        if (committed !== content) throw new Error(`remote version ${version} changed content without a version bump`);
        status.agents[entry.agent] = { cached_version: cached, last_checked_unix: now, last_result: "current" };
        continue;
      }
      writeAtomic(remoteManifestPath(entry.agent), content);
      status.agents[entry.agent] = { cached_version: version, attempted_version: version, last_checked_unix: now, last_result: "updated" };
    } catch (err) {
      status.agents[entry.agent] = { ...(cached ? { cached_version: cached } : {}), last_checked_unix: now, last_result: "failed", last_error: (err as Error).message };
    }
  }
  saveStatus(status);
  return status;
}

const CHECK_EVERY_MS = 30 * 60_000;

export function followManifestCatalog(updated: () => void): void {
  const check = async () => {
    if (!catalogUrl() || !loadConfig().config.update.manifest_check) return;
    await updateAgentManifests();
    updated();
  };
  const quietly = () => void check().catch((error: Error) => console.error(`agent detection update: ${error.message}`));
  quietly();
  setInterval(quietly, CHECK_EVERY_MS).unref();
}
