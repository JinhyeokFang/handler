import { execFile } from "node:child_process";
import { processTable } from "../os.js";
import { ps as tablePs } from "../linux/ps.js";
import { type Agent, type ForegroundJob, type ForegroundProcess, parseAgentEnvHint } from "./agents.js";

const PS_TIMEOUT_MS = 10_000;

function ps(args: string[]): Promise<string> {
  if (processTable) return Promise.resolve(tablePs(args, processTable));
  return new Promise((resolve) => {
    execFile("/bin/ps", args, { maxBuffer: 8 * 1024 * 1024, timeout: PS_TIMEOUT_MS }, (_err, stdout) => resolve(stdout ?? ""));
  });
}

export async function foregroundGroups(shellPids: number[]): Promise<Map<number, number | null>> {
  const result = new Map<number, number | null>();
  if (shellPids.length === 0) return result;
  for (const pid of shellPids) result.set(pid, null);
  const out = await ps(["-A", "-o", "pid=,tpgid="]);
  for (const line of out.split("\n")) {
    const [pid, tpgid] = line.trim().split(/\s+/).map(Number);
    if (pid && result.has(pid) && tpgid && tpgid > 0) result.set(pid, tpgid);
  }
  return result;
}

export interface ProcessRow {
  pid: number;
  pgid: number;
  stat: string;
}

async function processRows(args: string[]): Promise<Map<number, ProcessRow & { name: string }>> {
  const rows = new Map<number, ProcessRow & { name: string }>();
  const out = await ps([...args, "-o", "pid=,pgid=,stat=,ucomm="]);
  for (const line of out.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (match) rows.set(Number(match[1]), { pid: Number(match[1]), pgid: Number(match[2]), stat: match[3]!, name: match[4]!.trim() });
  }
  return rows;
}

async function processArgs(selector: string[]): Promise<Map<number, string>> {
  const args = new Map<number, string>();
  const out = await ps(["-ww", ...selector, "-o", "pid=,args="]);
  for (const line of out.split("\n")) {
    const match = /^\s*(\d+)\s(.*)$/.exec(line);
    if (match) args.set(Number(match[1]), match[2]!.trim());
  }
  return args;
}

function toProcess(pid: number, name: string, cmdline: string | null): ForegroundProcess {
  const argv = cmdline ? cmdline.split(/\s+/).filter((part) => part.length > 0) : null;
  return { pid, name, argv0: argv?.[0] ?? null, argv, cmdline };
}

export async function foregroundJob(processGroupId: number): Promise<ForegroundJob | null> {
  const rows = await processRows(["-g", String(processGroupId)]);
  const members = [...rows.values()].filter((row) => row.pgid === processGroupId);
  if (members.length === 0) return null;
  const args = await processArgs(members.length === 1 ? ["-p", String(members[0]!.pid)] : ["-A"]);
  return { processGroupId, processes: members.map((row) => toProcess(row.pid, row.name, args.get(row.pid) ?? null)) };
}

export async function groupLeaderJob(processGroupId: number): Promise<ForegroundJob | null> {
  const rows = await processRows(["-p", String(processGroupId)]);
  const leader = rows.get(processGroupId);
  if (!leader || leader.pgid !== processGroupId) return null;
  const args = await processArgs(["-p", String(processGroupId)]);
  return { processGroupId, processes: [toProcess(leader.pid, leader.name, args.get(leader.pid) ?? null)] };
}

export async function processNames(pids: number[]): Promise<Map<number, string>> {
  if (pids.length === 0) return new Map();
  const rows = await processRows(["-p", pids.join(",")]);
  return new Map([...rows.values()].map((row) => [row.pid, row.name]));
}

export async function processAgentHint(pid: number): Promise<Agent | null> {
  if (pid <= 0) return null;
  const out = await ps(["-E", "-ww", "-o", "command=", "-p", String(pid)]);
  const records = out.split(/\s+/).filter((part) => /^HANDLER?_AGENT=/.test(part));
  return parseAgentEnvHint(records);
}

export async function processInfo(pid: number): Promise<ProcessRow | null> {
  const rows = await processRows(["-p", String(pid)]);
  return rows.get(pid) ?? null;
}

const SHELL_NAMES = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "nu", "pwsh", "powershell", "elvish", "xonsh", "cmd", "wsl"]);

export function isPaneShellProcessName(name: string): boolean {
  const base = name.split("/").pop() ?? name;
  return SHELL_NAMES.has(base.replace(/^-/, "").toLowerCase());
}

export function availablePaneShell(shellPid: number, job: ForegroundJob | null): string | null {
  if (!job || job.processGroupId !== shellPid || job.processes.some((process) => process.pid !== shellPid)) return null;
  const shell = job.processes.find((process) => process.pid === shellPid);
  return shell && isPaneShellProcessName(shell.name) ? shell.name.replace(/^-/, "") : null;
}
