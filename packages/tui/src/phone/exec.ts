import { spawn } from "node:child_process";
import { constants, homedir } from "node:os";
import { os } from "@handler/shared";
import { maybeText, RpcError, textMap, texts } from "./rpc.js";

const STDOUT_LIMIT = 8 * 1024 * 1024;
const STDERR_LIMIT = 1024 * 1024;
const MOST_SECONDS = 600;

class Kept {
  private readonly parts: Buffer[] = [];
  private length = 0;
  cut = false;

  constructor(private readonly limit: number) {}

  take(chunk: Buffer): void {
    const room = this.limit - this.length;
    if (chunk.length > room) this.cut = true;
    if (room <= 0) return;
    this.parts.push(chunk.subarray(0, room));
    this.length += Math.min(room, chunk.length);
  }

  get base64(): string {
    return Buffer.concat(this.parts).toString("base64");
  }
}

export function execHere(params: Record<string, unknown>, ending: Set<() => void>): Promise<object> {
  const argv = texts(params, "argv");
  const line = maybeText(params, "line");
  if ((argv.length > 0) === (line !== null)) throw new RpcError("invalid_params", "give argv or line");
  const given = params.timeout ?? 60;
  if (typeof given !== "number" || !(given > 0) || given > MOST_SECONDS) throw new RpcError("invalid_params", `\`timeout\` must be from 0 to ${MOST_SECONDS} seconds`);
  const windows = os.name === "windows";
  const [file, ...args] = line === null ? argv : windows ? [process.env.COMSPEC ?? "cmd.exe", "/d", "/s", "/c", `"${line}"`] : ["/bin/sh", "-c", line];
  const input = maybeText(params, "input");
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const child = spawn(file!, args, { cwd: maybeText(params, "cwd") ?? homedir(), env: { ...process.env, ...textMap(params, "env") }, detached: !windows, windowsHide: true, windowsVerbatimArguments: windows && line !== null, stdio: ["pipe", "pipe", "pipe"] });
    const [stdout, stderr] = [new Kept(STDOUT_LIMIT), new Kept(STDERR_LIMIT)];
    let timedOut = false;
    const end = () => {
      if (!child.pid) return;
      try {
        if (windows) child.kill("SIGKILL");
        else process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      end();
    }, given * 1000);
    ending.add(end);
    const done = () => {
      clearTimeout(timer);
      ending.delete(end);
    };
    child.stdout.on("data", (chunk: Buffer) => stdout.take(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.take(chunk));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input === null ? undefined : Buffer.from(input, "base64"));
    child.once("error", (error) => {
      done();
      reject(new RpcError("spawn_failed", error.message));
    });
    child.once("exit", end);
    child.once("close", (code, signal) => {
      done();
      resolve({ stdout: stdout.base64, stderr: stderr.base64, truncated: stdout.cut || stderr.cut, timed_out: timedOut, ms: Math.round(performance.now() - started), code: timedOut ? null : code, signal: signal ? constants.signals[signal] : null });
    });
  });
}
