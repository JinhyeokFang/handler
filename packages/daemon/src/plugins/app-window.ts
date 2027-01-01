import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import type { Socket } from "node:net";
import { promisify } from "node:util";
import { os, serverBundleDir } from "@handler/shared";

const LOOKUP = { timeout: 5_000, maxBuffer: 32 * 1024 * 1024 };
const LSOF = "/usr/sbin/lsof";
const CODESIGN = "/usr/bin/codesign";
const STEERED = /\s-{1,2}(?:inspect|remote-|js-flags|load-extension|enable-automation|[\w-]*cmd-prefix|[\w-]*launcher|browser-subprocess-path)/i;
const BORROWED = /(?:^|\s)(?:ELECTRON_RUN_AS_NODE|DYLD_INSERT_LIBRARIES)=/;
const run = promisify(execFile);

export interface Peer {
  executable: string;
  command: string;
  environment: string;
}

export function socketHolders(listed: string, pid: number, fd: number): number[] {
  const files: { pid: number; fd: string; device: string; name: string }[] = [];
  let owner = 0;
  for (const line of listed.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") owner = Number(value);
    else if (line[0] === "f") files.push({ pid: owner, fd: value, device: "", name: "" });
    else if (line[0] === "d") files.at(-1)!.device = value;
    else if (line[0] === "n") files.at(-1)!.name = value;
  }
  const own = files.find((file) => file.pid === pid && file.fd === String(fd));
  if (!own?.device) return [];
  return [...new Set(files.filter(({ name }) => name === `->${own.device}`).map((file) => file.pid))];
}

export function appKind({ executable, command, environment }: Peer, daemonExecutable: string): "app" | "replaced" | null {
  if (BORROWED.test(environment)) return null;
  const [bundle, inside] = daemonExecutable.split("/Contents/Frameworks/");
  const development = !inside || bundle!.endsWith("/Electron.app");
  if (development) return executable.endsWith("/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron") ? "app" : null;
  if (STEERED.test(command)) return null;
  const name = bundle!.slice(bundle!.lastIndexOf("/") + 1, -".app".length);
  if (executable === `${bundle}/Contents/MacOS/${name}`) return "app";
  const [, stamp] = executable.split(`${bundle}.prev-`);
  return stamp && new RegExp(`^[\\w-]+/Contents/MacOS/${name}$`).test(stamp) && executable.startsWith(`${bundle}.prev-`) ? "replaced" : null;
}

async function signedAlike(replaced: string, bundle: string): Promise<boolean> {
  const { stdout } = await run(CODESIGN, ["-d", "-r-", bundle], LOOKUP);
  const requirement = /^(?:designated => )(.+)$/m.exec(stdout)?.[1];
  if (!requirement?.includes("certificate")) return false;
  return run(CODESIGN, ["--verify", `-R=${requirement}`, replaced], LOOKUP).then(
    () => true,
    () => false,
  );
}

async function peer(pid: number): Promise<Peer> {
  const ps = async (...options: string[]) => (await run("/bin/ps", ["-ww", ...options, "-o", "command=", "-p", String(pid)], LOOKUP)).stdout;
  const [{ stdout }, command, environment] = await Promise.all([run(LSOF, ["-nP", "-a", "-p", String(pid), "-d", "txt", "-F", "n"], LOOKUP), ps(), ps("-E")]);
  return { executable: /^n(.+)$/m.exec(stdout)?.[1] ?? "", command, environment };
}

export async function isAppWindow(socket: Socket): Promise<boolean> {
  if (os.name !== "macos" || serverBundleDir() !== null) return false;
  const fd = (socket as Socket & { _handle?: { fd: number } | null })._handle?.fd;
  if (fd === undefined) return false;
  const { stdout } = await run(LSOF, ["-nP", "-U", "-F", "pfdn"], LOOKUP);
  const holders = socketHolders(stdout, process.pid, fd);
  const peers = await Promise.all(holders.map(peer));
  const own = realpathSync(process.execPath);
  const checked = peers.map(async (each) => {
    const kind = appKind(each, own);
    return kind === "app" || (kind === "replaced" && (await signedAlike(each.executable.split("/Contents/MacOS/")[0]!, own.split("/Contents/Frameworks/")[0]!)));
  });
  return holders.length > 0 && (await Promise.all(checked)).every(Boolean);
}
