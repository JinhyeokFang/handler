import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, sep } from "node:path";
import { promisify } from "node:util";
import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { processTable } from "../../os.js";
import { ps as tablePs } from "../../linux/ps.js";
import type { AgentPaneSession } from "./session.js";

const run = promisify(execFile);
const SCRIPTS = new Set([".js", ".mjs", ".cjs"]);
const SETTLE_MS = 30_000;
const PS_TIMEOUT_MS = 3_000;
const CHILD_ROW = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/;

interface Child {
  pid: number;
  startedAt: number;
  script: string;
}

export function scriptOf(command: string): string | null {
  return command.split(/\s+/).find((part) => isAbsolute(part) && SCRIPTS.has(extname(part)) && !part.includes(`${sep}node_modules${sep}`)) ?? null;
}

export function childrenOf(table: string): Map<number, Child[]> {
  const children = new Map<number, Child[]>();
  for (const line of table.split("\n")) {
    const match = CHILD_ROW.exec(line);
    const script = match && scriptOf(match[4]!);
    if (!match || !script) continue;
    const parent = Number(match[2]);
    children.set(parent, [...(children.get(parent) ?? []), { pid: Number(match[1]), startedAt: new Date(match[3]!).getTime(), script }]);
  }
  return children;
}

export async function changedAt(script: string): Promise<number> {
  let latest = 0;
  const folders = [dirname(script)];
  for (let folder = folders.pop(); folder; folder = folders.pop()) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith(".")) folders.push(path);
      else if (entry.isFile() && SCRIPTS.has(extname(entry.name))) latest = Math.max(latest, (await stat(path)).mtimeMs);
    }
  }
  return latest;
}

function runsScript(server: McpServerStatus, script: string): boolean {
  const config = server.config as { args?: string[] } | undefined;
  return config?.args?.includes(script) === true;
}

export class McpRefresher {
  private readonly tried = new Map<number, number>();
  private names = new Map<number, string | null>();
  private checking = false;

  constructor(private readonly sessions: () => AgentPaneSession[]) {}

  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const asked = ["-axww", "-o", "pid=,ppid=,lstart=,command="];
      const stdout = processTable ? tablePs(asked, processTable) : (await run("/bin/ps", asked, { env: { ...process.env, LC_ALL: "C" }, timeout: PS_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 })).stdout;
      const children = childrenOf(stdout);
      const changes = new Map<string, Promise<number>>();
      const names = new Map<number, string | null>();
      for (const session of this.sessions()) {
        for (const child of children.get(session.processId ?? -1) ?? []) {
          const name = this.names.has(child.pid) ? this.names.get(child.pid)! : await this.serverName(session, child.script);
          if (name === undefined) continue;
          names.set(child.pid, name);
          if (name === null) continue;
          if (!changes.has(child.script)) changes.set(child.script, changedAt(child.script).catch(() => 0));
          const changed = await changes.get(child.script)!;
          if (changed > child.startedAt && Date.now() - changed > SETTLE_MS && this.tried.get(child.pid) !== changed) await this.reconnect(session, name, child.pid, changed);
        }
      }
      this.names = names;
      for (const pid of this.tried.keys()) if (!names.has(pid)) this.tried.delete(pid);
    } finally {
      this.checking = false;
    }
  }

  private async serverName(session: AgentPaneSession, script: string): Promise<string | null | undefined> {
    try {
      const servers = (await session.control("mcpServerStatus", [])) as McpServerStatus[];
      return servers.find((server) => runsScript(server, script))?.name ?? null;
    } catch {
      return undefined;
    }
  }

  private async reconnect(session: AgentPaneSession, name: string, pid: number, changed: number): Promise<void> {
    if (!session.quiet) return;
    this.tried.set(pid, changed);
    try {
      await session.control("reconnectMcpServer", [name]);
      console.log(`agent ${session.paneId}: ${name} restarted with its new code`);
    } catch (err) {
      console.error(`agent ${session.paneId}: mcp refresh ${name}: ${(err as Error).message}`);
    }
  }
}
