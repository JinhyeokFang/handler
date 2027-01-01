import * as pty from "node-pty";

const START_WAIT_MS = 15_000;
const START_POLL_MS = 5;

export interface PtyOptions {
  cols: number;
  rows: number;
  cwd: string;
  env: Record<string, string>;
}

export function openPty(file: string, args: string[] | string, options: PtyOptions): pty.IPty {
  return pty.spawn(file, args, { name: "xterm-256color", ...options, useConptyDll: true });
}

export async function ptyStarted(term: pty.IPty): Promise<number> {
  let ended = false;
  term.onExit(() => (ended = true));
  const deadline = Date.now() + START_WAIT_MS;
  while (term.pid === 0 && !ended && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, START_POLL_MS));
  return term.pid;
}
