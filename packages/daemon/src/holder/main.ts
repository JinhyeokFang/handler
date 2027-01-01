import "../windows/hidden.js";
import { spawn as spawnChild, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect, type Socket } from "node:net";
import { homedir } from "node:os";
import type * as pty from "node-pty";
import { holderPidPath, holderSocketPath, os, socketToReach } from "@handler/shared";
import { listenAt } from "../listen.js";
import { openPty, ptyStarted } from "../pty.js";
import {
  BYE,
  CHUNK_BYTES,
  CLOSE_INPUT,
  encodeFrame,
  ERROR_OUTPUT,
  EXITED,
  FrameReader,
  GOODBYE,
  HELLO,
  HOLDER_VERSION,
  INPUT,
  MARK,
  OUTPUT,
  parseJson,
  RELEASE,
  RESIZE,
  SIGNAL,
  SPAWN,
  SPAWN_FAILED,
  SPAWNED,
  TAIL,
  TAIL_END,
  WELCOME,
  type HeldKind,
  type HeldTerminalInfo,
  type HelloMessage,
  type SpawnMessage,
} from "./protocol.js";

const PTY_TAIL_BYTES = 2 * 1024 * 1024;
const PIPE_TAIL_BYTES = 256 * 1024 * 1024;
const BLOCK_BYTES = 64 * 1024;
const IDLE_EXIT_MS = 10_000;
const LEAVE_MS = 2_000;

interface Held {
  id: number;
  key: string;
  kind: HeldKind;
  pid: number;
  tty: string | null;
  cols: number;
  rows: number;
  exited: boolean;
  exitCode: number | null;
  signal: number | null;
  start: number;
  end: number;
  chunks: Buffer[];
  loose: number;
  pendingInput: Buffer;
  inputClosed: boolean;
  term: pty.IPty | null;
  child: ChildProcessWithoutNullStreams | null;
}

const held = new Map<number, Held>();
let nextId = 1;
let owner: Socket | null = null;
let ownerlessSince = Date.now();

function send(kind: number, id: number, payload?: Buffer | string | object): void {
  if (owner && !owner.destroyed) owner.write(encodeFrame(kind, id, payload));
}

function info(entry: Held): HeldTerminalInfo {
  return { id: entry.id, key: entry.key, kind: entry.kind, pid: entry.pid, tty: entry.tty, cols: entry.cols, rows: entry.rows, exited: entry.exited, exit_code: entry.exitCode, signal: entry.signal, start: entry.start, offset: entry.end };
}

function append(entry: Held, data: Buffer): void {
  entry.chunks.push(data);
  entry.end += data.length;
  entry.loose += data.length;
  if (entry.loose >= BLOCK_BYTES) {
    let bytes = 0;
    let from = entry.chunks.length;
    while (bytes < entry.loose) bytes += entry.chunks[--from]!.length;
    if (entry.chunks.length - from > 1) entry.chunks.push(Buffer.concat(entry.chunks.splice(from)));
    entry.loose = 0;
  }
  const limit = entry.kind === "pty" ? PTY_TAIL_BYTES : PIPE_TAIL_BYTES;
  while (entry.chunks.length > 1 && entry.end - entry.start - entry.chunks[0]!.length >= limit) {
    const dropped = entry.chunks.shift()!;
    entry.start += dropped.length;
  }
  send(OUTPUT, entry.id, data);
}

function buffered(entry: Held): Buffer {
  return Buffer.concat(entry.chunks);
}

function discardBefore(entry: Held, offset: number): void {
  if (offset <= entry.start) return;
  const all = buffered(entry);
  const keep = all.subarray(Math.min(all.length, offset - entry.start));
  entry.chunks = keep.length > 0 ? [Buffer.from(keep)] : [];
  entry.start = Math.min(offset, entry.end);
  entry.loose = 0;
}

function finish(entry: Held, exitCode: number | null, signal: number | null): void {
  if (entry.exited) return;
  entry.exited = true;
  entry.exitCode = exitCode;
  entry.signal = signal;
  entry.term = null;
  entry.child = null;
  if (owner) {
    send(EXITED, entry.id, { exit_code: exitCode, signal });
    held.delete(entry.id);
  }
}

function spawnHeld(message: SpawnMessage): void {
  const id = nextId++;
  const cwd = existsSync(message.cwd) ? message.cwd : homedir();
  const entry: Held = { id, key: message.key, kind: message.kind, pid: 0, tty: null, cols: message.cols, rows: message.rows, exited: false, exitCode: null, signal: null, start: 0, end: 0, chunks: [], loose: 0, pendingInput: Buffer.alloc(0), inputClosed: false, term: null, child: null };
  try {
    if (message.kind === "pty") {
      const term = openPty(message.file, message.verbatim ? message.args.join(" ") : message.args, { cols: message.cols, rows: message.rows, cwd, env: message.env });
      entry.term = term;
      entry.pid = term.pid;
      entry.tty = (term as pty.IPty & { ptsName?: string }).ptsName ?? null;
      held.set(id, entry);
      const waiting: (() => void)[] | null = entry.pid > 0 ? null : [];
      const inOrder = (event: () => void) => (waiting && entry.pid === 0 ? waiting.push(event) : event());
      term.onData((data) => inOrder(() => append(entry, Buffer.from(data, "utf8"))));
      term.onExit(({ exitCode, signal }) => inOrder(() => finish(entry, exitCode, signal ?? null)));
      if (waiting) {
        void ptyStarted(term).then((pid) => {
          if (pid > 0) {
            entry.pid = pid;
            send(SPAWNED, id, info(entry));
          } else {
            held.delete(id);
            send(SPAWN_FAILED, 0, { key: message.key, kind: message.kind, error: `could not start ${message.file}` });
            return;
          }
          for (const event of waiting) event();
        });
        return;
      }
    } else {
      const child = spawnChild(message.file, message.args, { cwd, env: message.env, stdio: ["pipe", "pipe", "pipe"], windowsVerbatimArguments: message.verbatim });
      entry.child = child;
      entry.pid = child.pid ?? 0;
      held.set(id, entry);
      child.stdout.on("data", (data: Buffer) => append(entry, data));
      child.stderr.on("data", (data: Buffer) => send(ERROR_OUTPUT, entry.id, data));
      child.stdin.on("error", () => undefined);
      child.on("error", (err) => {
        if (entry.pid === 0) {
          held.delete(id);
          send(SPAWN_FAILED, 0, { key: message.key, kind: message.kind, error: err.message });
        }
      });
      let stdoutEnded = false;
      child.stdout.on("end", () => {
        stdoutEnded = true;
      });
      child.on("exit", (code, signal) => {
        const done = () => finish(entry, code, signal ? signalNumber(signal) : null);
        if (stdoutEnded) {
          done();
          return;
        }
        const timer = setTimeout(done, 500);
        child.stdout.once("end", () => {
          clearTimeout(timer);
          done();
        });
      });
      if (!child.pid) return;
    }
    send(SPAWNED, id, info(entry));
  } catch (err) {
    held.delete(id);
    send(SPAWN_FAILED, 0, { key: message.key, kind: message.kind, error: (err as Error).message });
  }
}

function signalNumber(name: NodeJS.Signals): number {
  const table: Record<string, number> = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGTERM: 15 };
  return table[name] ?? 0;
}

function writeInput(entry: Held, data: Buffer): void {
  if (entry.exited) return;
  if (entry.term) {
    entry.term.write(data);
    return;
  }
  if (!entry.child) return;
  const all = entry.pendingInput.length > 0 ? Buffer.concat([entry.pendingInput, data]) : data;
  const cut = all.lastIndexOf(10);
  if (cut < 0) {
    entry.pendingInput = Buffer.from(all);
    return;
  }
  entry.child.stdin.write(all.subarray(0, cut + 1));
  entry.pendingInput = Buffer.from(all.subarray(cut + 1));
}

function signalHeld(entry: Held, signal: string): void {
  if (entry.exited || entry.pid <= 0) return;
  if (os.name === "windows") {
    if (signal === "SIGKILL") os.stopTree(entry.pid, "SIGKILL");
    else if (entry.term) entry.term.kill();
    else {
      entry.child?.stdin.end();
      setTimeout(() => entry.exited || os.stopTree(entry.pid, "SIGKILL"), LEAVE_MS).unref();
    }
    return;
  }
  try {
    process.kill(entry.pid, signal as NodeJS.Signals);
  } catch {
    return;
  }
}

function releaseHeld(entry: Held, kill: boolean): void {
  held.delete(entry.id);
  if (!kill || entry.exited) return;
  signalHeld(entry, "SIGHUP");
  setTimeout(() => signalHeld(entry, "SIGKILL"), 1000).unref();
}

function welcome(socket: Socket, hello: HelloMessage): void {
  if (owner && owner !== socket && !owner.destroyed) owner.write(encodeFrame(BYE, 0, { replaced_by: hello.owner_pid }));
  owner = socket;
  for (const entry of [...held.values()]) if (entry.kind === "pipe" && entry.inputClosed) releaseHeld(entry, true);
  for (const entry of held.values()) {
    entry.pendingInput = Buffer.alloc(0);
    const since = hello.since[entry.key];
    if (entry.kind === "pipe" && since !== undefined) discardBefore(entry, since);
  }
  socket.write(encodeFrame(WELCOME, 0, { version: HOLDER_VERSION, holder_pid: process.pid, terminals: [...held.values()].map(info) }));
  for (const entry of [...held.values()]) {
    const all = buffered(entry);
    const cut = entry.kind === "pipe" ? all.lastIndexOf(10) + 1 : all.length;
    for (let at = 0; at < cut; at += CHUNK_BYTES) socket.write(encodeFrame(TAIL, entry.id, all.subarray(at, Math.min(cut, at + CHUNK_BYTES))));
    socket.write(encodeFrame(TAIL_END, entry.id));
    if (cut < all.length) socket.write(encodeFrame(OUTPUT, entry.id, all.subarray(cut)));
    if (entry.exited) {
      socket.write(encodeFrame(EXITED, entry.id, { exit_code: entry.exitCode, signal: entry.signal }));
      held.delete(entry.id);
    }
  }
}

function handle(socket: Socket, kind: number, id: number, payload: Buffer): void {
  if (kind === HELLO) {
    const hello = parseJson<HelloMessage>(payload);
    if (!hello.since) throw new Error("hello without since");
    if (hello.version !== HOLDER_VERSION) {
      socket.end(encodeFrame(BYE, 0, { error: `holder version ${HOLDER_VERSION}, daemon ${hello.version}` }));
      return;
    }
    welcome(socket, hello);
    return;
  }
  if (socket !== owner) return;
  if (kind === SPAWN) {
    spawnHeld(parseJson<SpawnMessage>(payload));
    return;
  }
  if (kind === GOODBYE) {
    owner = null;
    ownerlessSince = Date.now();
    return;
  }
  const entry = held.get(id);
  if (!entry) return;
  if (kind === INPUT) writeInput(entry, payload);
  else if (kind === RESIZE) {
    const size = parseJson<{ cols: number; rows: number; pixels?: { width: number; height: number } }>(payload);
    entry.cols = size.cols;
    entry.rows = size.rows;
    if (entry.term && !entry.exited) entry.term.resize(size.cols, size.rows, size.pixels);
  } else if (kind === SIGNAL) signalHeld(entry, parseJson<{ signal: string }>(payload).signal);
  else if (kind === CLOSE_INPUT) {
    if (entry.child && !entry.exited) {
      entry.pendingInput = Buffer.alloc(0);
      entry.inputClosed = true;
      entry.child.stdin.end();
    }
  } else if (kind === MARK) discardBefore(entry, parseJson<{ offset: number }>(payload).offset);
  else if (kind === RELEASE) releaseHeld(entry, parseJson<{ kill: boolean }>(payload).kill);
}

async function socketLive(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = connect(path);
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", (err: NodeJS.ErrnoException) => resolve(err.code !== "ECONNREFUSED" && err.code !== "ENOENT"));
  });
}

function note(text: string): void {
  console.error(`${new Date().toISOString()} holder: ${text}`);
}

async function main(): Promise<void> {
  const path = holderSocketPath();
  if (await socketLive(socketToReach(path))) process.exit(0);
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    const reader = new FrameReader((kind, id, payload) => {
      try {
        handle(socket, kind, id, payload);
      } catch (err) {
        note(`message ${kind} for ${id}: ${(err as Error).message}`);
        if (socket !== owner) socket.destroy();
      }
    });
    socket.on("data", (chunk: Buffer) => {
      try {
        reader.push(chunk);
      } catch (err) {
        note((err as Error).message);
        socket.destroy();
      }
    });
    socket.on("close", () => {
      if (socket !== owner) return;
      owner = null;
      ownerlessSince = Date.now();
      for (const entry of held.values()) entry.pendingInput = Buffer.alloc(0);
    });
  });
  await listenAt(server, path);
  writeFileSync(holderPidPath(), `${process.pid}\n`);
  const timer = setInterval(() => {
    if (owner || held.size > 0 || Date.now() - ownerlessSince < IDLE_EXIT_MS) return;
    clearInterval(timer);
    server.close();
    rmSync(holderPidPath(), { force: true });
    process.exit(0);
  }, 1000);
  note(`started, pid ${process.pid}`);
  for (const signal of ["SIGHUP", "SIGINT"] as const) process.on(signal, () => note(`ignored ${signal}`));
  process.on("SIGTERM", () => {
    const live = [...held.values()].filter((entry) => !entry.exited).length;
    if (live > 0) {
      note(`ignored SIGTERM, ${live} programs running`);
      return;
    }
    note("stopped by SIGTERM");
    process.exit(0);
  });
  process.on("uncaughtException", (err) => note(`uncaught ${err.stack ?? err.message}`));
  process.on("unhandledRejection", (reason) => note(`unhandled ${String(reason)}`));
}

main().catch((err) => {
  note((err as Error).message);
  process.exit(1);
});
