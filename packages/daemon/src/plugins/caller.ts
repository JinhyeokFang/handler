import { execFile, spawn } from "node:child_process";
import type { Socket } from "node:net";
import { promisify } from "node:util";
import { HERDR_ENV_PREFIX } from "@handler/shared";
import { peerOf, processTable } from "../os.js";

const LOOKUP_TIMEOUT_MS = 2_000;
const PROCESS_MAX_BYTES = 4 * 1024 * 1024;
const PEER_PID = "my $pid = getsockopt(STDIN, 0, 2); print unpack('i', $pid) if defined $pid";
const PLUGIN_ID = new RegExp(`(?:^|\\s)${HERDR_ENV_PREFIX}PLUGIN_ID=(\\S+)`);
const run = promisify(execFile);

export const OPENS_PANES = new Set(["agent.start", "layout.apply", "pane.split", "tab.create", "workspace.create", "worktree.create", "worktree.open"]);

function peerPid(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/perl", ["-e", PEER_PID], { stdio: [socket, "pipe", "ignore"], timeout: LOOKUP_TIMEOUT_MS });
    let out = "";
    child.stdout!.on("data", (chunk) => (out += chunk));
    child.on("error", reject);
    child.on("close", () => resolve(out));
  });
}

export async function callingPlugin(socket: Socket): Promise<string | null> {
  if (socket.destroyed) return null;
  socket.pause();
  try {
    if (processTable) {
      const pid = await peerOf(socket);
      return pid === null ? null : (PLUGIN_ID.exec(processTable.environment(pid).join(" "))?.[1] ?? null);
    }
    const pid = await peerPid(socket);
    if (!pid) return null;
    const { stdout } = await run("/bin/ps", ["-ww", "-E", "-o", "command=", "-p", pid], { maxBuffer: PROCESS_MAX_BYTES, timeout: LOOKUP_TIMEOUT_MS });
    return PLUGIN_ID.exec(stdout)?.[1] ?? null;
  } catch (err) {
    console.error(`plugin that sent a request: ${(err as Error).message}`);
    return null;
  }
}
