import { execFile } from "node:child_process";
import { processTable } from "./os.js";
import { ps as tablePs } from "./linux/ps.js";
import { processCwds } from "./persist.js";

export const WEB_TOOL = /(^|[/\s])(vite|next|webpack|rspack)(\.js)?(\s|$)/;

export interface Row {
  pid: number;
  group: number;
  foreground: number;
  age: number;
  args: string;
}

export interface Listener {
  pid: number;
  name: string;
  port: number;
}

export interface WebServer {
  port: number;
  folder: string;
  started_at: number;
}

function output(file: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { maxBuffer: 16 * 1024 * 1024, timeout: 5_000, env: { ...process.env, LC_ALL: "en_US.UTF-8" } }, (_error, stdout) => resolve(stdout ?? ""));
  });
}

export function ageSeconds(text: string): number {
  const [clock = "", days = "0"] = text.split("-").reverse();
  return clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) + Number(days) * 86_400;
}

export async function processes(): Promise<Map<number, Row>> {
  const rows = new Map<number, Row>();
  const asked = ["-A", "-ww", "-o", "pid=,pgid=,tpgid=,stat=,etime=,args="];
  for (const line of (processTable ? tablePs(asked, processTable) : await output("/bin/ps", asked)).split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!match || match[4]!.startsWith("Z")) continue;
    rows.set(Number(match[1]), { pid: Number(match[1]), group: Number(match[2]), foreground: Number(match[3]), age: ageSeconds(match[5]!), args: match[6]!.trim() });
  }
  return rows;
}

export async function listeners(): Promise<Listener[]> {
  if (processTable) return processTable.listeners();
  const found: Listener[] = [];
  let pid = 0;
  let name = "";
  for (const line of (await output("/usr/sbin/lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"])).split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("c")) name = line.slice(1);
    else if (line.startsWith("n")) {
      const port = Number(line.slice(line.lastIndexOf(":") + 1));
      if (port > 0 && !found.some((other) => other.pid === pid && other.port === port)) found.push({ pid, name, port });
    }
  }
  return found;
}

export async function webServers(): Promise<WebServer[]> {
  const [rows, open] = await Promise.all([processes(), listeners()]);
  const ports = new Map<number, number>();
  for (const { pid, port } of open) if (!ports.has(pid) && WEB_TOOL.test(rows.get(pid)?.args ?? "")) ports.set(pid, port);
  const folders = await processCwds([...ports.keys()]);
  return [...ports].flatMap(([pid, port]) => (folders.has(pid) ? [{ port, folder: folders.get(pid)!, started_at: Date.now() - rows.get(pid)!.age * 1000 }] : []));
}
