import { copyFileSync, linkSync, statSync, symlinkSync } from "node:fs";
import type { Socket } from "node:net";
import { dirname, resolve } from "node:path";
import { os } from "@handler/shared";
import { peerPid as linuxPeerPid, proc } from "./linux/proc.js";
import { pipePeer } from "./windows/pipe.js";
import { windowsProcesses } from "./windows/processes.js";

export interface ProcRow {
  pid: number;
  ppid: number;
  pgid: number;
  tty: number;
  tpgid: number;
  state: string;
  comm: string;
  age: number;
}

export interface ProcListener {
  pid: number;
  name: string;
  port: number;
}

export interface ProcessTable {
  pids(): number[];
  row(pid: number): ProcRow | null;
  rows(): Map<number, ProcRow>;
  commandLine(pid: number): string;
  environment(pid: number): string[];
  cwds(pids: number[]): Map<number, string>;
  listeners(): ProcListener[];
}

export const processTable: ProcessTable | null = os.name === "linux" ? proc : os.name === "windows" ? windowsProcesses : null;

export async function peerOf(socket: Socket): Promise<number | null> {
  return os.name === "windows" ? pipePeer(socket) : linuxPeerPid(socket);
}

export function linkTo(target: string, link: string): void {
  if (os.name !== "windows") return symlinkSync(target, link);
  const full = resolve(dirname(link), target);
  if (statSync(full).isDirectory()) return symlinkSync(full, link, "junction");
  for (const make of [() => symlinkSync(full, link, "file"), () => linkSync(full, link)]) {
    try {
      return make();
    } catch {
      continue;
    }
  }
  copyFileSync(full, link);
}
