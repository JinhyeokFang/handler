import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import { processTable } from "./os.js";
import { ps as tablePs } from "./linux/ps.js";
import { processCwds } from "./persist.js";

const execFileAsync = promisify(execFile);

export interface ForegroundProcess {
  pid: number;
  name: string;
  argv0: string | null;
  argv: string[] | null;
  cmdline: string | null;
  cwd: string | null;
}

export interface ForegroundJob {
  processGroupId: number;
  processes: ForegroundProcess[];
}

const MAX_COMM = 15;
const PS_TIMEOUT_MS = 10_000;
const JOB_ATTEMPTS = 3;

async function ps(args: string[]): Promise<string> {
  if (processTable) return tablePs(args, processTable);
  try {
    const { stdout } = await execFileAsync("ps", args, { maxBuffer: 16 * 1024 * 1024, timeout: PS_TIMEOUT_MS });
    return stdout;
  } catch (err) {
    return (err as { stdout?: string }).stdout ?? "";
  }
}

export function runningProcesses(table: string): Map<number, ProcessRow> {
  const rows = new Map<number, ProcessRow>();
  for (const line of table.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!match || /^Z|E/.test(match[5]!)) continue;
    rows.set(Number(match[1]), { ppid: Number(match[2]), pgid: Number(match[3]), tpgid: Number(match[4]), comm: match[6]!.trim().replace(/^\((.*)\)$/, "$1") });
  }
  return rows;
}

const PROCESS_TABLE = ["-A", "-ww", "-o", "pid=,ppid=,pgid=,tpgid=,stat=,comm="];

export async function foregroundJob(shellPid: number): Promise<ForegroundJob | null> {
  for (let attempt = 0; attempt < JOB_ATTEMPTS; attempt += 1) {
    const rows = runningProcesses(await ps(PROCESS_TABLE));
    const processGroupId = rows.get(shellPid)?.tpgid ?? 0;
    const pids = [...rows].filter(([, row]) => row.pgid === processGroupId).map(([pid, { comm }]) => ({ pid, comm }));
    if (processGroupId > 0 && pids.length > 0) return { processGroupId, processes: await describeProcesses(pids) };
  }
  return null;
}

export async function programNames(pids: number[]): Promise<Map<number, string>> {
  const names = new Map<number, string>();
  if (pids.length === 0) return names;
  for (const line of (await ps(["-o", "pid=,ucomm=", "-p", pids.join(",")])).split("\n")) {
    const match = /^\s*(\d+)\s+(.*\S)\s*$/.exec(line);
    if (match) names.set(Number(match[1]), match[2]!.slice(0, MAX_COMM));
  }
  return names;
}

export interface ProcessRow {
  ppid: number;
  pgid: number;
  tpgid: number;
  comm: string;
}

interface ProcessSnapshot {
  rows: Map<number, ProcessRow>;
  args: Map<number, string>;
}

const SHELL_NAMES = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "nu", "login", "cmd", "wsl", "pwsh", "powershell"]);

const SNAPSHOT_TTL_MS = 1_000;
let snapshotCache: { at: number; value: Promise<ProcessSnapshot> } | null = null;

function processSnapshot(): Promise<ProcessSnapshot> {
  if (snapshotCache && Date.now() - snapshotCache.at < SNAPSHOT_TTL_MS) return snapshotCache.value;
  const value = (async () => {
    const [table, argsOut] = await Promise.all([ps(PROCESS_TABLE), ps(["-A", "-ww", "-o", "pid=,args="])]);
    const rows = runningProcesses(table);
    const args = new Map<number, string>();
    for (const line of argsOut.split("\n")) {
      const match = /^\s*(\d+)\s(.*)$/.exec(line);
      if (match && !/^\(.*\)$/.test(match[2]!.trim())) args.set(Number(match[1]), match[2]!.trim());
    }
    return { rows, args };
  })();
  snapshotCache = { at: Date.now(), value };
  return value;
}

async function describeProcesses(pids: { pid: number; comm: string }[], args?: Map<number, string>): Promise<ForegroundProcess[]> {
  const commandLines = args ?? (await processSnapshot()).args;
  const cwds = await processCwds(pids.map((p) => p.pid));
  return pids
    .sort((a, b) => b.pid - a.pid)
    .map(({ pid, comm }) => {
      const cmdline = commandLines.get(pid) ?? null;
      const argv = cmdline ? cmdline.split(/\s+/) : null;
      return {
        pid,
        name: basename(comm).slice(0, MAX_COMM),
        argv0: argv ? basename(argv[0]!) : null,
        argv,
        cmdline,
        cwd: cwds.get(pid) ?? null,
      };
    });
}

export function startedFrom(rows: ReadonlyMap<number, ProcessRow>, shellPid: number): number | null {
  const group = rows.get(shellPid)?.tpgid ?? 0;
  if (group <= 0) return null;
  const working = new Map<number, ProcessRow>();
  for (const [pid, row] of rows) {
    if (row.pgid === group && pid !== shellPid && !SHELL_NAMES.has(basename(row.comm).replace(/^-/, "").toLowerCase())) working.set(pid, row);
  }
  if (working.has(group)) return group;
  for (const [pid, row] of working) if (!working.has(row.ppid)) return pid;
  return null;
}

export async function startedCommands(shellPids: number[]): Promise<Map<number, { command: string; cwd: string | null }>> {
  const { rows, args } = await processSnapshot();
  const started = new Map<number, number>();
  for (const shellPid of shellPids) {
    const pid = startedFrom(rows, shellPid);
    if (pid !== null) started.set(shellPid, pid);
  }
  const cwds = await processCwds([...started.values()]);
  return new Map([...started].map(([shellPid, pid]) => [shellPid, { command: args.get(pid) ?? basename(rows.get(pid)!.comm), cwd: cwds.get(pid) ?? null }]));
}

export async function processTree(rootPid: number): Promise<ForegroundJob | null> {
  const { rows, args } = await processSnapshot();
  const root = rows.get(rootPid);
  if (!root) return null;
  const pids = [{ pid: rootPid, comm: root.comm }];
  for (let i = 0; i < pids.length; i++) {
    for (const [pid, row] of rows) if (row.ppid === pids[i]!.pid) pids.push({ pid, comm: row.comm });
  }
  return { processGroupId: root.pgid, processes: await describeProcesses(pids, args) };
}
