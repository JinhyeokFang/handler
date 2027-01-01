import { readFileSync } from "node:fs";
import { holderPidPath } from "@handler/shared";
import type { ProcListener, ProcRow, ProcessTable } from "../os.js";
import { native } from "./native.js";

const SNAPSHOT_PROCESSES = 0x2;
const ENTRY_BYTES = 568;
const QUERY = 0x1000;
const READ = 0x10;
const BASIC_INFORMATION = 0;
const COMMAND_LINE_INFORMATION = 60;
const LENGTH_MISMATCH = 0xc000_0004 | 0;
const PEB_PARAMETERS = 0x20;
const PARAMETERS_CWD = 0x38;
const PARAMETERS_ENVIRONMENT = 0x80;
const PARAMETERS_ENVIRONMENT_BYTES = 0x3f0;
const ENVIRONMENT_MAX_BYTES = 1024 * 1024;
const EPOCH_100NS = 116_444_736_000_000_000n;
const SNAPSHOT_MS = 250;
const ADDRESS_FAMILIES = [
  { family: 2, row: 24, port: 8, pid: 20 },
  { family: 23, row: 56, port: 20, pid: 52 },
];
const LISTENERS = 3;
const TABLE_TOO_SMALL = 122;
const SHELLS = new Set(["cmd", "powershell", "pwsh", "bash", "sh", "zsh", "fish", "nu", "elvish", "xonsh", "wsl"]);
const CONSOLE_HOSTS = new Set(["conhost", "openconsole"]);

export interface Started {
  pid: number;
  ppid: number;
  name: string;
  startedAt: number;
}

export function splitCommandLine(line: string): string[] {
  const words: string[] = [];
  let word = "";
  let open = false;
  let inside = false;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at]!;
    if (char === "\\") {
      let slashes = 1;
      while (line[at + slashes] === "\\") slashes += 1;
      const quoted = line[at + slashes] === '"';
      word += "\\".repeat(quoted ? Math.floor(slashes / 2) : slashes);
      at += slashes - 1;
      if (quoted && slashes % 2 === 1) {
        word += '"';
        at += 1;
      }
      inside = true;
    } else if (char === '"') {
      if (open && line[at + 1] === '"') {
        word += '"';
        at += 1;
      } else open = !open;
      inside = true;
    } else if (!open && /\s/.test(char)) {
      if (inside) words.push(word);
      word = "";
      inside = false;
    } else {
      word += char;
      inside = true;
    }
  }
  if (inside) words.push(word);
  return words;
}

export function spokenCommand(line: string): string {
  return splitCommandLine(line).map((word) => (/\s/.test(word) && /[\\/]/.test(word) ? word.replace(/^.*\s[^\\/]*[\\/]/, "") : word)).join(" ");
}

function programName(file: string): string {
  return file.replace(/\.exe$/i, "");
}

export function arrange(started: Started[], hosts: Set<number>, now: number): Map<number, ProcRow> {
  const byPid = new Map(started.map((each) => [each.pid, each]));
  const children = new Map<number, Started[]>();
  for (const each of started) {
    const parent = byPid.get(each.ppid);
    if (!parent || each.pid === each.ppid || (each.startedAt > 0 && parent.startedAt > each.startedAt)) continue;
    children.set(each.ppid, [...(children.get(each.ppid) ?? []), each]);
  }
  const rows = new Map<number, ProcRow>();
  for (const { pid, ppid, name, startedAt } of started) {
    rows.set(pid, { pid, ppid, pgid: pid, tty: 0, tpgid: 0, state: "S", comm: programName(name), age: startedAt > 0 ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0 });
  }
  const programsOf = (pid: number) => (children.get(pid) ?? []).filter((each) => !CONSOLE_HOSTS.has(programName(each.name).toLowerCase()));
  const gather = (pid: number, group: number, foreground: number) => {
    const row = rows.get(pid)!;
    row.pgid = group;
    row.tpgid = foreground;
    for (const child of children.get(pid) ?? []) gather(child.pid, group, foreground);
  };
  for (const host of hosts) {
    for (const root of children.get(host) ?? []) {
      const name = programName(root.name).toLowerCase();
      const programs = SHELLS.has(name) ? programsOf(root.pid) : [];
      const shim = programs.length === 1 && programName(programs[0]!.name).toLowerCase() === name ? programs[0]! : null;
      const jobs = shim ? programsOf(shim.pid) : programs;
      const latest = jobs.reduce<Started | null>((last, each) => (last && last.startedAt > each.startedAt ? last : each), null);
      const foreground = latest?.pid ?? root.pid;
      gather(root.pid, root.pid, foreground);
      for (const job of jobs) gather(job.pid, job.pid, foreground);
      if (shim && !latest) rows.delete(shim.pid);
    }
  }
  return rows;
}

function whileOpen<T>(pid: number, access: number, read: (handle: number) => T): T | null {
  const api = native();
  const handle = api.openProcess(access, 0, pid);
  if (!handle) return null;
  try {
    return read(handle);
  } finally {
    api.closeHandle(handle);
  }
}

function startedAt(pid: number): number {
  return (
    whileOpen(pid, QUERY, (handle) => {
      const times = [0, 1, 2, 3].map(() => Buffer.alloc(8));
      return native().processTimes(handle, ...times) ? Number((times[0]!.readBigUInt64LE(0) - EPOCH_100NS) / 10_000n) : 0;
    }) ?? 0
  );
}

function memory(handle: number, address: bigint, bytes: number): Buffer | null {
  const into = Buffer.alloc(bytes);
  return native().readMemory(handle, address, into, bytes, null) ? into : null;
}

function parameters(handle: number): bigint | null {
  const basic = Buffer.alloc(48);
  if (native().queryProcess(handle, BASIC_INFORMATION, basic, basic.length, [0]) !== 0) return null;
  return memory(handle, basic.readBigUInt64LE(8) + BigInt(PEB_PARAMETERS), 8)?.readBigUInt64LE(0) ?? null;
}

function commandLine(pid: number): string {
  return (
    whileOpen(pid, QUERY, (handle) => {
      const size = [0];
      if (native().queryProcess(handle, COMMAND_LINE_INFORMATION, null, 0, size) !== LENGTH_MISMATCH || !size[0]) return "";
      const text = Buffer.alloc(size[0]);
      if (native().queryProcess(handle, COMMAND_LINE_INFORMATION, text, text.length, size) !== 0) return "";
      return text.toString("utf16le", 16, 16 + text.readUInt16LE(0));
    }) ?? ""
  );
}

export function environmentWords(block: Buffer): string[] {
  const text = block.toString("utf16le");
  const end = text.indexOf("\0\0");
  return (end < 0 ? text : text.slice(0, end)).split("\0").filter((entry) => entry !== "" && !entry.startsWith("="));
}

class WindowsProcesses implements ProcessTable {
  private taken: { at: number; rows: Map<number, ProcRow> } | null = null;

  pids(): number[] {
    return [...this.rows().keys()];
  }

  row(pid: number): ProcRow | null {
    return this.rows().get(pid) ?? null;
  }

  rows(): Map<number, ProcRow> {
    if (this.taken && Date.now() - this.taken.at < SNAPSHOT_MS) return this.taken.rows;
    const rows = arrange(this.started(), this.hosts(), Date.now());
    this.taken = { at: Date.now(), rows };
    return rows;
  }

  commandLine(pid: number): string {
    return spokenCommand(commandLine(pid));
  }

  environment(pid: number): string[] {
    const words = whileOpen(pid, QUERY | READ, (handle) => {
      const at = parameters(handle);
      const block = at === null ? null : memory(handle, at + BigInt(PARAMETERS_ENVIRONMENT), 8);
      const size = at === null ? null : memory(handle, at + BigInt(PARAMETERS_ENVIRONMENT_BYTES), 8);
      if (!block || !size) return null;
      const bytes = Number(size.readBigUInt64LE(0));
      const read = bytes > 0 && bytes <= ENVIRONMENT_MAX_BYTES ? memory(handle, block.readBigUInt64LE(0), bytes) : null;
      return read && environmentWords(read);
    });
    return words ?? [];
  }

  cwd(pid: number): string | null {
    return whileOpen(pid, QUERY | READ, (handle) => {
      const at = parameters(handle);
      const text = at === null ? null : memory(handle, at + BigInt(PARAMETERS_CWD), 16);
      const bytes = text?.readUInt16LE(0) ?? 0;
      const path = text && bytes > 0 ? memory(handle, text.readBigUInt64LE(8), bytes)?.toString("utf16le") : null;
      return path ? path.replace(/(?<!^[A-Za-z]:)\\$/, "") : null;
    });
  }

  cwds(pids: number[]): Map<number, string> {
    return new Map(pids.flatMap((pid) => {
      const cwd = this.cwd(pid);
      return cwd === null ? [] : [[pid, cwd] as const];
    }));
  }

  listeners(): ProcListener[] {
    const rows = this.rows();
    const found = new Map<string, ProcListener>();
    for (const { family, row, port, pid } of ADDRESS_FAMILIES) {
      const size = [0];
      let table = Buffer.alloc(0);
      let answer = native().tcpTable(null, size, 0, family, LISTENERS, 0);
      while (answer === TABLE_TOO_SMALL) {
        table = Buffer.alloc(size[0]! + 1024);
        size[0] = table.length;
        answer = native().tcpTable(table, size, 0, family, LISTENERS, 0);
      }
      if (answer !== 0 || table.length === 0) continue;
      for (let index = 0; index < table.readUInt32LE(0); index += 1) {
        const at = 4 + index * row;
        const owner = table.readUInt32LE(at + pid);
        const number = table.readUInt16BE(at + port);
        found.set(`${owner}:${number}`, { pid: owner, name: rows.get(owner)?.comm ?? "", port: number });
      }
    }
    return [...found.values()];
  }

  private hosts(): Set<number> {
    try {
      return new Set([process.pid, Number(readFileSync(holderPidPath(), "utf8"))]);
    } catch {
      return new Set([process.pid]);
    }
  }

  private started(): Started[] {
    const api = native();
    const taken = api.snapshot(SNAPSHOT_PROCESSES, 0);
    if (taken === -1) return [];
    const found: Started[] = [];
    const entry = Buffer.alloc(ENTRY_BYTES);
    entry.writeUInt32LE(ENTRY_BYTES, 0);
    for (let more = api.firstProcess(taken, entry); more; more = api.nextProcess(taken, entry)) {
      const name = entry.toString("utf16le", 44, 564);
      const pid = entry.readUInt32LE(8);
      if (pid > 0) found.push({ pid, ppid: entry.readUInt32LE(32), name: name.slice(0, name.indexOf("\0")), startedAt: startedAt(pid) });
    }
    api.closeHandle(taken);
    return found;
  }
}

export const windowsProcesses = new WindowsProcesses();
