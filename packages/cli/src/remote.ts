import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HANDLER_VERSION, SshRelay, cutProblem, farQuoted as shellQuote, openSshRelay, readEnv, relayProblem, setEnv, sharesSshConnection, sshArgs, sshEnvironment, sshFolder, sshForwardArgs, sshProgram } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import { launchApp } from "./app.js";
import { err, rawRequest, type Json } from "./common.js";
import { REMOTE_COMMAND, remoteHandlerReady } from "./machine.js";

const START_WAIT_MS = 10_000;
const SIGN_IN_MS = 60_000;
const ASKED_SIGN_IN_MS = 10 * 60_000;

interface Ran {
  status: number;
  stdout: string;
}

type FarShell = (command: string) => Ran | Promise<Ran>;

function remoteShell(target: string, command: string): Ran {
  const result = spawnSync(sshProgram(), [...sshArgs(target), target, "--", "sh", "-lc", shellQuote(command)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { status: result.status ?? 255, stdout: result.stdout ?? "" };
}

async function remoteServerStatus(shell: FarShell, session: string): Promise<Json | null> {
  const result = await shell(`${REMOTE_COMMAND} --session ${shellQuote(session)} status server --json`);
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

async function runningServer(shell: FarShell, target: string, session: string): Promise<{ api: string; client: string } | null> {
  let status = await remoteServerStatus(shell, session);
  if (status?.running !== true) {
    await shell(`nohup ${REMOTE_COMMAND} --session ${shellQuote(session)} server >/dev/null 2>&1 &`);
    const started = await waitFor(async () => {
      status = await remoteServerStatus(shell, session);
      return status?.running === true;
    }, START_WAIT_MS);
    if (!started) {
      err(`error: the Handler server on ${target} (session ${session}) did not start`);
      return null;
    }
  }
  const api = String(status!.socket);
  return { api, client: api.endsWith(".sock") ? `${api.slice(0, -".sock".length)}-client.sock` : `${api}-client` };
}

function notReady(target: string): string {
  return `error: matching Handler is not ready on ${target}; run \`handler --remote ${target}\` interactively to install or update it`;
}

function socketFolder(): string {
  const dir = join(tmpdir(), `handler-remote-${process.getuid?.() ?? 0}`, String(process.pid));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function openApp(target: string, api: string): number {
  const extra: Record<string, string> = {};
  setEnv(extra, "SOCKET_PATH", api);
  setEnv(extra, "REMOTE", target);
  return launchApp(extra, true);
}

function relayShell(relay: SshRelay): FarShell {
  return (command) =>
    new Promise((resolve, reject) => {
      const child = relay.run(command);
      let stdout = "";
      child.stdout!.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      child.stderr!.resume();
      child.stdin!.end();
      child.on("error", () => undefined);
      child.on("close", (code) => (relay.cut === null ? resolve({ status: code ?? 255, stdout }) : reject(new Error(cutProblem(relay.cut)))));
    });
}

async function findFar(shell: FarShell, target: string, session: string): Promise<{ api: string; client: string } | null> {
  const version = await shell(`${REMOTE_COMMAND} --version`);
  if (version.status === 0 && version.stdout.trim().split("\n").at(-1) === `handler ${HANDLER_VERSION}`) return runningServer(shell, target, session);
  err(notReady(target));
  return null;
}

async function runRelayed(target: string, session: string): Promise<number> {
  const asks = process.stdin.isTTY === true;
  const relay = await openSshRelay({ program: sshProgram(), args: sshArgs(target, { interactive: asks }), target, env: sshEnvironment(process.env), timeout: asks ? ASKED_SIGN_IN_MS : SIGN_IN_MS, asks });
  if (!(relay instanceof SshRelay)) {
    err(`error: ${relayProblem(relay)}`);
    return 1;
  }
  const far = await findFar(relayShell(relay), target, session).catch((error: Error) => void err(`error: ${error.message}`));
  if (!far) {
    relay.close();
    return 1;
  }
  const dir = socketFolder();
  const { listenAt } = await import("@handler/daemon/listen");
  const servers: Server[] = [];
  for (const [name, path] of [["handler.sock", far.api], ["handler-client.sock", far.client]] as const) {
    const server = createServer((near) => {
      const there = relay.dial(path);
      near.pipe(there).pipe(near);
      there.on("error", () => near.destroy());
      near.on("error", () => there.destroy());
      near.on("close", () => there.destroy());
    });
    await listenAt(server, join(dir, name));
    servers.push(server);
  }
  const cleanup = () => {
    for (const server of servers) server.close();
    relay.close();
    rmSync(dir, { recursive: true, force: true });
  };
  const code = openApp(target, join(dir, "handler.sock"));
  if (code !== 0) {
    cleanup();
    return code;
  }
  err(`attached to ${target} (session ${session}); press Ctrl+C to disconnect`);
  return new Promise((resolve) => {
    let asked = false;
    const stop = () => {
      asked = true;
      cleanup();
      resolve(0);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    void relay.ended.then((said) => {
      if (asked) return;
      cleanup();
      err(`error: ${cutProblem(said)}`);
      err(tr("app.ssh_run_again", { command: `handler --remote ${target}` }));
      resolve(1);
    });
  });
}

export async function runRemote(target: string): Promise<number> {
  const session = readEnv("SESSION") ?? "default";
  if (!sharesSshConnection()) return runRelayed(target, session);
  const problem = remoteHandlerReady(target, { herdr: false });
  if (problem !== null) {
    err(problem.startsWith("matching Handler") ? notReady(target) : `error: ${problem}`);
    return 1;
  }
  const far = await runningServer((command) => remoteShell(target, command), target, session);
  if (!far) return 1;
  const { api: remoteApi, client: remoteClient } = far;
  const dir = socketFolder();
  const localApi = join(dir, "handler.sock");
  const localClient = join(dir, "handler-client.sock");
  const control = join(sshFolder(), `r-${process.pid}`);
  rmSync(control, { force: true });
  const tunnel = spawn(sshProgram(), ["-N", ...sshArgs(target, { control }), target], { stdio: ["ignore", "ignore", "inherit"] });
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
      spawnSync(sshProgram(), sshForwardArgs("forward", control, forwards, target), { stdio: ["ignore", "ignore", "inherit"], timeout: START_WAIT_MS });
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
  const code = openApp(target, localApi);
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
