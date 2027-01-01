import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEnv, setEnv, sshArgs, sshFolder, sshForwardArgs } from "@handler/shared";
import { launchApp } from "./app.js";
import { err, rawRequest, type Json } from "./common.js";
import { REMOTE_COMMAND, remoteHandlerReady } from "./machine.js";

const START_WAIT_MS = 10_000;

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

function remoteShell(target: string, command: string): { status: number; stdout: string; stderr: string } {
  const result = spawnSync("ssh", [...sshArgs(target), target, "--", "sh", "-lc", shellQuote(command)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { status: result.status ?? 255, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function remoteServerStatus(target: string, session: string): Json | null {
  const result = remoteShell(target, `${REMOTE_COMMAND} --session ${shellQuote(session)} status server --json`);
  if (result.status !== 0) return null;
  try {
    return JSON.parse(result.stdout.trim()) as Json;
  } catch {
    return null;
  }
}

async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

export async function runRemote(target: string): Promise<number> {
  const session = readEnv("SESSION") ?? "default";
  const problem = remoteHandlerReady(target, { herdr: false });
  if (problem !== null) {
    err(`error: ${problem.startsWith("matching Handler") ? `matching Handler is not ready on ${target}; run \`handler --remote ${target}\` interactively to install or update it` : problem}`);
    return 1;
  }
  let status = remoteServerStatus(target, session);
  if (status?.running !== true) {
    remoteShell(target, `nohup ${REMOTE_COMMAND} --session ${shellQuote(session)} server >/dev/null 2>&1 &`);
    const started = await waitFor(() => {
      status = remoteServerStatus(target, session);
      return status?.running === true;
    }, START_WAIT_MS);
    if (!started) {
      err(`error: the Handler server on ${target} (session ${session}) did not start`);
      return 1;
    }
  }
  const remoteApi = String(status!.socket);
  const remoteClient = remoteApi.endsWith(".sock") ? `${remoteApi.slice(0, -".sock".length)}-client.sock` : `${remoteApi}-client`;
  const dir = join(tmpdir(), `handler-remote-${process.getuid?.() ?? 0}`, String(process.pid));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const localApi = join(dir, "handler.sock");
  const localClient = join(dir, "handler-client.sock");
  const control = join(sshFolder(), `r-${process.pid}`);
  rmSync(control, { force: true });
  const tunnel = spawn("ssh", ["-N", ...sshArgs(target, { control }), target], { stdio: ["ignore", "ignore", "inherit"] });
  let forwarded = false;
  const cleanup = () => {
    tunnel.kill("SIGTERM");
    rmSync(dir, { recursive: true, force: true });
  };
  const ready = await waitFor(async () => {
    if (tunnel.exitCode !== null || !existsSync(control)) return false;
    if (!forwarded) {
      forwarded = true;
      const forwards: [string, string][] = [[localApi, remoteApi], [localClient, remoteClient]];
      spawnSync("ssh", sshForwardArgs("forward", control, forwards, target), { stdio: ["ignore", "ignore", "inherit"], timeout: START_WAIT_MS });
    }
    if (!existsSync(localApi) || !existsSync(localClient)) return false;
    try {
      const pong = await rawRequest({ id: "cli:remote:ping", method: "ping", params: {} }, localApi);
      return pong.error === undefined;
    } catch {
      return false;
    }
  }, START_WAIT_MS);
  if (!ready) {
    cleanup();
    err(`error: could not forward the Handler sockets from ${target}`);
    return 1;
  }
  const extra: Record<string, string> = {};
  setEnv(extra, "SOCKET_PATH", localApi);
  setEnv(extra, "REMOTE", target);
  const code = launchApp(extra, true);
  if (code !== 0) {
    cleanup();
    return code;
  }
  err(`attached to ${target} (session ${session}); press Ctrl+C to disconnect`);
  return new Promise((resolve) => {
    const stop = () => {
      cleanup();
      resolve(0);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    tunnel.once("exit", () => {
      rmSync(dir, { recursive: true, force: true });
      resolve(0);
    });
  });
}
