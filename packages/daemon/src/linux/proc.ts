import { spawn } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import type { Socket } from "node:net";
import { basename, join } from "node:path";
import type { ProcessTable, ProcListener, ProcRow } from "../os.js";

const TICKS_PER_SECOND = 100;
const LISTENING = "0A";
const NODE_MAIN_THREAD = "MainThread";
const PEER_LOOKUP_MS = 2_000;
const PEER_READERS: [string, string[]][] = [
  ["perl", ["-e", "my $peer = getsockopt(STDIN, 1, 17); print unpack('i', $peer) if defined $peer"]],
  ["python3", ["-I", "-c", "import socket, struct\nprint(struct.unpack('3i', socket.socket(fileno=0).getsockopt(1, 17, 12))[0])"]],
];

export class Proc implements ProcessTable {
  constructor(private readonly root = "/proc") {}

  pids(): number[] {
    return readdirSync(this.root).filter((name) => /^\d+$/.test(name)).map(Number);
  }

  row(pid: number, uptime = this.uptime()): ProcRow | null {
    const stat = this.text(pid, "stat");
    const nameEnd = stat.lastIndexOf(")");
    if (nameEnd < 0) return null;
    const fields = stat.slice(nameEnd + 2).split(" ");
    const [ppid, pgid, , tty, tpgid] = fields.slice(1, 6).map(Number);
    return {
      pid,
      ppid: ppid!,
      pgid: pgid!,
      tty: tty!,
      tpgid: tpgid!,
      state: fields[0]!,
      comm: this.programName(pid, stat.slice(stat.indexOf("(") + 1, nameEnd)),
      age: Math.max(0, Math.floor(uptime - Number(fields[19]) / TICKS_PER_SECOND)),
    };
  }

  rows(): Map<number, ProcRow> {
    const uptime = this.uptime();
    const rows = new Map<number, ProcRow>();
    for (const pid of this.pids()) {
      const row = this.row(pid, uptime);
      if (row && !/^[ZX]/.test(row.state)) rows.set(pid, row);
    }
    return rows;
  }

  commandLine(pid: number): string {
    return this.words(pid, "cmdline").join(" ").trim();
  }

  environment(pid: number): string[] {
    return this.words(pid, "environ");
  }

  cwd(pid: number): string | null {
    return this.link(pid, "cwd");
  }

  cwds(pids: number[]): Map<number, string> {
    return new Map(pids.flatMap((pid) => {
      const cwd = this.cwd(pid);
      return cwd === null ? [] : [[pid, cwd] as const];
    }));
  }

  listeners(): ProcListener[] {
    const ports = new Map<string, number>();
    for (const table of ["tcp", "tcp6"]) {
      for (const line of this.read(join(this.root, "net", table)).split("\n").slice(1)) {
        const fields = line.trim().split(/\s+/);
        if (fields[3] === LISTENING) ports.set(`socket:[${fields[9]}]`, parseInt(fields[1]!.slice(fields[1]!.lastIndexOf(":") + 1), 16));
      }
    }
    if (ports.size === 0) return [];
    return this.pids().flatMap((pid) => {
      const open = new Set(this.openFiles(pid).flatMap((target) => ports.get(target) ?? []));
      return [...open].map((port) => ({ pid, name: this.programName(pid, this.text(pid, "comm").trim()), port }));
    });
  }

  private programName(pid: number, thread: string): string {
    if (thread !== NODE_MAIN_THREAD) return thread;
    return basename(this.link(pid, "exe") ?? this.words(pid, "cmdline")[0] ?? thread);
  }

  private openFiles(pid: number): string[] {
    let names: string[];
    try {
      names = readdirSync(join(this.root, String(pid), "fd"));
    } catch {
      return [];
    }
    return names.flatMap((name) => this.link(pid, join("fd", name)) ?? []);
  }

  private uptime(): number {
    return Number(this.read(join(this.root, "uptime")).split(" ")[0]);
  }

  private words(pid: number, name: string): string[] {
    return this.text(pid, name).split("\0").filter((word) => word !== "");
  }

  private link(pid: number, name: string): string | null {
    try {
      return readlinkSync(join(this.root, String(pid), name)).replace(/ \(deleted\)$/, "");
    } catch {
      return null;
    }
  }

  private text(pid: number, name: string): string {
    return this.read(join(this.root, String(pid), name));
  }

  private read(path: string): string {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return "";
    }
  }
}

export const proc = new Proc();

function askPeer(socket: Socket, file: string, args: string[]): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: [socket, "pipe", "ignore"], timeout: PEER_LOOKUP_MS });
    let out = "";
    child.stdout!.on("data", (chunk) => (out += chunk));
    child.on("error", () => resolve(null));
    child.on("close", () => resolve(Number(out) || null));
  });
}

export async function peerPid(socket: Socket): Promise<number | null> {
  for (const [file, args] of PEER_READERS) {
    const pid = await askPeer(socket, file, args);
    if (pid !== null) return pid;
  }
  return null;
}
