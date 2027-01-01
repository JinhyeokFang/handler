import { tr } from "@handler/shared/i18n";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { closeSync, existsSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { daemonLogPath, dropEnv, holderSocketPath, openDaemonLog, os, socketToReach } from "@handler/shared";
import { outliving } from "../windows/hidden.js";
import { withoutHooks, type AttachedProcess, type HeldProcess, type ProcessHolder } from "../agent/runtime/held-process.js";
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
  type WelcomeMessage,
} from "./protocol.js";

const CONNECT_TIMEOUT_MS = 5_000;
const RECONNECT_TIMEOUT_MS = 15_000;
const WELCOME_TIMEOUT_MS = 10_000;
const LOSS_WINDOW_MS = 10 * 60_000;
const LOSS_LIMIT = 3;
const ORPHAN_SIGNALS = [["SIGTERM", 2_000], ["SIGKILL", 1_000]] as const;
const SIGNAL_NAMES: Record<number, NodeJS.Signals> = { 1: "SIGHUP", 2: "SIGINT", 3: "SIGQUIT", 9: "SIGKILL", 15: "SIGTERM" };

function holderEntryPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const bundled = join(here, "holder.js");
  return existsSync(bundled) ? bundled : join(here, "main.js");
}

function tryConnect(path: string): Promise<Socket | null> {
  return new Promise((resolve) => {
    const socket = connect(socketToReach(path));
    socket.once("connect", () => {
      socket.removeAllListeners("error");
      resolve(socket);
    });
    socket.once("error", () => resolve(null));
  });
}

async function connectHolder(timeoutMs: number): Promise<Socket> {
  const path = holderSocketPath();
  const live = await tryConnect(path);
  if (live) return live;
  const log = openDaemonLog();
  const env = { ...process.env };
  dropEnv(env, "HANDOFF_FROM");
  const child = outliving(() => spawn(process.execPath, [holderEntryPath()], { detached: true, stdio: ["ignore", log, log], env, cwd: homedir() }));
  closeSync(log);
  const start: { ended: string | null } = { ended: null };
  child.once("error", (err) => (start.ended = err.message));
  child.once("exit", (code, signal) => (start.ended ??= `exited with ${signal ?? code}`));
  child.unref();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const last = start.ended !== null || Date.now() >= deadline;
    await new Promise((resolve) => setTimeout(resolve, 50));
    const socket = await tryConnect(path);
    if (socket) return socket;
    if (last) throw new Error(`Handler holder did not start at ${path}: ${start.ended ?? `no answer within ${timeoutMs / 1000}s`}`);
  }
}

async function endOrphan(pid: number | null): Promise<void> {
  if (!pid || pid <= 0) return;
  for (const [signal, waitMs] of ORPHAN_SIGNALS) {
    const deadline = Date.now() + waitMs;
    try {
      process.kill(pid, signal);
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        process.kill(pid, 0);
      }
    } catch {
      return;
    }
  }
}

interface Route {
  key: string;
  kind: HeldKind;
  id: number | null;
  forgotten?: boolean;
  lost?: boolean;
  queued: (() => void)[];
  onOutput(data: Buffer): void;
  onStderr(data: Buffer): void;
  onSpawned(info: HeldTerminalInfo): void;
  onExit(code: number | null, signal: number | null): void;
  onLost(): void;
}

export class HeldPty extends EventEmitter<{ data: [string]; exit: [{ exitCode: number; signal?: number }]; failed: [string]; lost: [] }> {
  pid = 0;
  ptsName: string | undefined;
  readonly route: Route;
  private readonly decoder = new StringDecoder("utf8");
  private exited = false;
  private settle: () => void = () => undefined;
  readonly started = new Promise<void>((resolve) => (this.settle = resolve));

  constructor(
    private readonly link: HolderLink,
    key: string,
  ) {
    super();
    this.route = {
      key,
      kind: "pty",
      id: null,
      queued: [],
      onOutput: (data) => {
        const text = this.decoder.write(data);
        if (text.length > 0) this.emit("data", text);
      },
      onStderr: (reason) => {
        this.exited = true;
        this.settle();
        this.emit("failed", reason.toString("utf8").trim());
      },
      onSpawned: (info) => this.adopt(info),
      onExit: (code, signal) => {
        if (this.exited) return;
        this.exited = true;
        this.emit("exit", { exitCode: code ?? 0, signal: signal ?? (code === null ? 1 : undefined) });
      },
      onLost: () => {
        if (this.exited) return;
        this.exited = true;
        this.settle();
        this.emit("lost");
      },
    };
  }

  adopt(info: HeldTerminalInfo): void {
    this.pid = info.pid;
    this.ptsName = info.tty ?? undefined;
    this.settle();
  }

  onData(listener: (data: string) => void): void {
    this.on("data", listener);
  }

  onExit(listener: (event: { exitCode: number; signal?: number }) => void): void {
    this.on("exit", listener);
  }

  write(data: string | Buffer): void {
    this.link.input(this.route, typeof data === "string" ? Buffer.from(data, "utf8") : data);
  }

  resize(cols: number, rows: number, pixels?: { width: number; height: number }): void {
    this.link.control(this.route, RESIZE, { cols, rows, pixels });
  }

  kill(signal = "SIGHUP"): void {
    this.link.control(this.route, SIGNAL, { signal });
  }

  release(kill: boolean): void {
    this.link.control(this.route, RELEASE, { kill });
    this.link.forget(this.route);
  }
}

class HeldPipe extends EventEmitter implements HeldProcess {
  pid: number | null = null;
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  lost = false;
  gone: Promise<void> = Promise.resolve();
  readonly stdin: Writable;
  readonly stdout = new Readable({ read: () => undefined });
  readonly route: Route;
  private received = 0;
  private lastLineEnd = 0;
  private detached = false;
  private finished = false;
  private hooksKept = false;

  constructor(
    private readonly link: HolderLink,
    key: string,
    onStderr: (text: string) => void,
  ) {
    super();
    const stderr = new StringDecoder("utf8");
    this.stdin = new Writable({
      write: (chunk: Buffer | string, _encoding, callback) => {
        const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
        const sent = this.hooksKept ? withoutHooks(data) : data;
        if (sent !== data) this.hooksKept = false;
        if (!this.detached) this.link.input(this.route, sent);
        callback();
      },
      final: (callback) => {
        if (!this.detached) this.link.control(this.route, CLOSE_INPUT, {});
        callback();
      },
    });
    this.route = {
      key,
      kind: "pipe",
      id: null,
      queued: [],
      onOutput: (data) => this.deliver(data),
      onStderr: (data) => {
        const text = stderr.write(data);
        if (text.length > 0) onStderr(text);
      },
      onSpawned: (info) => {
        this.pid = info.pid;
      },
      onExit: (code, signal) => this.finish(code, signal),
      onLost: () => {
        if (this.finished) return;
        this.lost = true;
        this.gone = endOrphan(this.pid);
        this.finish(null, 1);
      },
    };
  }

  keepHooks(): void {
    this.hooksKept = true;
  }

  startAt(offset: number): void {
    this.received = offset;
    this.lastLineEnd = offset;
  }

  deliver(data: Buffer): void {
    if (this.detached || data.length === 0) return;
    const newline = data.lastIndexOf(10);
    if (newline >= 0) this.lastLineEnd = this.received + newline + 1;
    this.received += data.length;
    this.stdout.push(data);
  }

  mark(): void {
    if (this.detached || this.finished) return;
    this.link.control(this.route, MARK, { offset: this.lastLineEnd });
  }

  detach(): void {
    if (this.detached) return;
    this.detached = true;
    this.link.forget(this.route);
    this.stdout.push(null);
  }

  kill(signal: NodeJS.Signals): boolean {
    if (this.detached || this.finished) return false;
    this.killed = true;
    this.link.control(this.route, SIGNAL, { signal });
    return true;
  }

  private finish(code: number | null, signal: number | null): void {
    if (this.finished) return;
    this.finished = true;
    this.exitCode = code;
    this.signalCode = signal ? (SIGNAL_NAMES[signal] ?? null) : null;
    this.stdout.push(null);
    this.emit("exit", code, this.signalCode);
  }
}

export class HolderLink extends EventEmitter<{ replaced: []; lost: []; restored: []; unavailable: [string] }> implements ProcessHolder {
  private readonly byId = new Map<number, Route>();
  private pending: Route[] = [];
  private readonly held = new Map<string, { info: HeldTerminalInfo; tail: Buffer[]; extra: Buffer[]; claimed: boolean }>();
  private socket: Socket | null = null;
  private greeted = false;
  private greeting: { welcomed(welcome: WelcomeMessage): void; tailEnded(): void; refused(err: Error): void } | null = null;
  private closed = false;
  private connecting: Promise<void> | null = null;
  private paused: { until: Promise<void>; end: () => void } | null = null;
  private losses: number[] = [];
  private failure: string | null = null;

  private constructor(socket: Socket) {
    super();
    this.use(socket);
  }

  static async open(): Promise<HolderLink> {
    return new HolderLink(await connectHolder(CONNECT_TIMEOUT_MS));
  }

  get connected(): boolean {
    return this.socket !== null && this.greeted;
  }

  get unavailable(): string | null {
    return this.connected || this.connecting ? null : this.failure;
  }

  ready(asked = false): Promise<void> {
    if (this.connected) return Promise.resolve();
    if (this.closed) return Promise.reject(new Error(tr("link.the_handler_daemon_is_shutting_down")));
    if (this.connecting) return this.connecting;
    if (this.failure && !asked) return Promise.reject(new Error(this.failure));
    this.connecting = this.reconnect().finally(() => (this.connecting = null));
    return this.connecting;
  }

  get handingOver(): boolean {
    return this.paused !== null;
  }

  pause(): void {
    if (this.paused) return;
    let end = (): void => undefined;
    const until = new Promise<void>((resolve) => (end = resolve));
    this.paused = { until, end };
  }

  resume(): void {
    this.paused?.end();
    this.paused = null;
  }

  async reachable(): Promise<boolean> {
    const probe = await tryConnect(holderSocketPath());
    probe?.destroy();
    return probe !== null;
  }

  hello(since: Record<string, number> = {}, timeoutMs: number | null = null): Promise<WelcomeMessage> {
    return new Promise((resolve, reject) => {
      let tailsLeft = 0;
      let answer: WelcomeMessage | null = null;
      const timer = timeoutMs === null ? null : setTimeout(() => this.greeting?.refused(new Error(`Handler holder did not answer within ${timeoutMs / 1000}s`)), timeoutMs);
      const settle = () => {
        if (timer) clearTimeout(timer);
        this.greeting = null;
      };
      const done = () => {
        if (!answer || tailsLeft > 0) return;
        settle();
        this.greeted = true;
        resolve(answer);
      };
      this.greeting = {
        welcomed: (welcome) => {
          if (timer) clearTimeout(timer);
          answer = welcome;
          tailsLeft = welcome.terminals.length;
          done();
        },
        tailEnded: () => {
          tailsLeft -= 1;
          done();
        },
        refused: (err) => {
          settle();
          reject(err);
        },
      };
      this.write(encodeFrame(HELLO, 0, { version: HOLDER_VERSION, owner_pid: process.pid, since }));
    });
  }

  private use(socket: Socket): void {
    this.socket = socket;
    this.greeted = false;
    const reader = new FrameReader((kind, id, payload) => {
      if (this.socket === socket) this.handle(kind, id, payload);
    });
    socket.on("data", (chunk: Buffer) => reader.push(chunk));
    socket.on("error", () => undefined);
    socket.on("close", () => {
      if (this.socket === socket) this.disconnected();
    });
  }

  private disconnected(): void {
    const greeted = this.greeted;
    const routes = [...this.byId.values(), ...this.pending.filter((route) => !route.forgotten)];
    this.socket = null;
    this.greeted = false;
    this.byId.clear();
    this.pending = [];
    this.held.clear();
    this.greeting?.refused(new Error("Handler holder closed the connection"));
    if (this.closed) return;
    if (greeted) this.recover();
    for (const route of routes) this.lose(route);
    if (greeted) this.emit("lost");
  }

  private recover(): void {
    const now = Date.now();
    this.losses = [...this.losses.filter((at) => now - at < LOSS_WINDOW_MS), now];
    if (this.losses.length > LOSS_LIMIT) {
      this.failure = tr("link.the_program_that_runs_terminals_and", { count: this.losses.length });
      return;
    }
    this.failure = null;
    void this.ready().catch(() => undefined);
  }

  private async reconnect(): Promise<void> {
    try {
      await this.paused?.until;
      const socket = await connectHolder(RECONNECT_TIMEOUT_MS);
      if (this.closed) {
        socket.destroy();
        throw new Error("Handler daemon is stopping");
      }
      this.use(socket);
      await this.hello({}, WELCOME_TIMEOUT_MS);
    } catch (err) {
      const socket = this.socket;
      this.socket = null;
      socket?.destroy();
      console.error(`Handler holder reconnect failed: ${(err as Error).message}`);
      this.failure = tr("link.couldnt_start_the_program_that_runs", { path: daemonLogPath() });
      if (!this.closed) this.emit("unavailable", this.failure);
      throw new Error(this.failure);
    }
    this.failure = null;
    this.emit("restored");
  }

  private lose(route: Route): void {
    route.lost = true;
    route.id = null;
    route.queued = [];
    route.onLost();
  }

  private request(route: Route, message: object): void {
    if (!this.connected) {
      setImmediate(() => this.lose(route));
      return;
    }
    this.pending.push(route);
    this.write(encodeFrame(SPAWN, 0, message));
  }

  private write(frame: Buffer): void {
    this.socket?.write(frame);
  }

  spawnPty(key: string, file: string, args: string[], env: Record<string, string>, cwd: string, cols: number, rows: number, verbatim?: boolean): HeldPty {
    const pty = new HeldPty(this, key);
    this.request(pty.route, { key, kind: "pty", file, args, verbatim, env, cwd, cols, rows });
    return pty;
  }

  takePty(key: string): { pty: HeldPty; info: HeldTerminalInfo; tail: Buffer } | null {
    const entry = this.held.get(key);
    if (!entry || entry.claimed || entry.info.kind !== "pty") return null;
    entry.claimed = true;
    const pty = new HeldPty(this, key);
    pty.adopt(entry.info);
    pty.route.id = entry.info.id;
    this.byId.set(entry.info.id, pty.route);
    const tail = Buffer.concat(entry.tail);
    const extra = entry.extra;
    entry.tail = [];
    entry.extra = [];
    queueMicrotask(() => {
      for (const data of extra) pty.route.onOutput(data);
      if (entry.info.exited) pty.route.onExit(entry.info.exit_code, entry.info.signal);
    });
    return { pty, info: entry.info, tail };
  }

  has(key: string): boolean {
    const entry = this.held.get(key);
    return !!entry && !entry.claimed && entry.info.kind === "pipe" && !entry.info.exited;
  }

  spawn(key: string, options: SpawnOptions, onStderr: (text: string) => void): HeldProcess {
    const pipe = new HeldPipe(this, key, onStderr);
    pipe.startAt(0);
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(options.env)) if (value !== undefined) env[name] = value;
    const program = os.program(options.command, options.args, env);
    this.request(pipe.route, { key, kind: "pipe", file: program.file, args: program.args, verbatim: program.options.windowsVerbatimArguments, env, cwd: options.cwd ?? homedir(), cols: 0, rows: 0 });
    options.signal?.addEventListener("abort", () => pipe.kill("SIGTERM"), { once: true });
    return pipe;
  }

  async attach(key: string, onStderr: (text: string) => void): Promise<AttachedProcess | null> {
    const entry = this.held.get(key);
    if (!entry || entry.claimed || entry.info.kind !== "pipe" || entry.info.exited) return null;
    entry.claimed = true;
    const pipe = new HeldPipe(this, key, onStderr);
    pipe.route.onSpawned(entry.info);
    pipe.route.id = entry.info.id;
    const replay = Buffer.concat(entry.tail);
    pipe.startAt(entry.info.start + replay.length);
    this.byId.set(entry.info.id, pipe.route);
    for (const data of entry.extra) pipe.route.onOutput(data);
    entry.tail = [];
    entry.extra = [];
    return { process: pipe, replay };
  }

  releaseUnclaimed(keep: Set<string>): string[] {
    const released: string[] = [];
    for (const [key, entry] of this.held) {
      if (entry.claimed || keep.has(key)) continue;
      if (!entry.info.exited) this.write(encodeFrame(RELEASE, entry.info.id, { kill: true }));
      released.push(key);
    }
    for (const key of released) this.held.delete(key);
    return released;
  }

  goodbye(): void {
    if (this.closed) return;
    this.closed = true;
    this.socket?.end(encodeFrame(GOODBYE, 0));
  }

  input(route: Route, data: Buffer): void {
    if (route.lost) return;
    if (route.id === null) {
      route.queued.push(() => this.input(route, data));
      return;
    }
    for (let at = 0; at < data.length; at += CHUNK_BYTES) this.write(encodeFrame(INPUT, route.id, data.subarray(at, Math.min(data.length, at + CHUNK_BYTES))));
  }

  control(route: Route, kind: number, payload: object): void {
    if (route.lost) return;
    if (route.id === null) {
      if (kind !== RELEASE) route.queued.push(() => this.control(route, kind, payload));
      return;
    }
    this.write(encodeFrame(kind, route.id, payload));
  }

  forget(route: Route): void {
    if (route.id !== null) this.byId.delete(route.id);
    else route.forgotten = true;
  }

  private takePending(key: string, kind: HeldKind | undefined): Route | null {
    const at = this.pending.findIndex((route) => route.key === key && (kind === undefined || route.kind === kind));
    if (at < 0) return null;
    const [route] = this.pending.splice(at, 1);
    return route && !route.forgotten ? route : null;
  }

  private handle(kind: number, id: number, payload: Buffer): void {
    if (kind === WELCOME) {
      const welcome = parseJson<WelcomeMessage>(payload);
      for (const info of welcome.terminals) {
        const previous = this.held.get(info.key);
        if (previous && !previous.info.exited) this.write(encodeFrame(RELEASE, previous.info.id, { kill: true }));
        this.held.set(info.key, { info, tail: [], extra: [], claimed: false });
      }
      this.greeting?.welcomed(welcome);
      return;
    }
    if (kind === BYE && this.greeting) {
      this.greeting.refused(new Error(parseJson<{ error?: string }>(payload).error ?? "Handler holder refused the connection"));
      return;
    }
    if (kind === BYE) {
      this.closed = true;
      this.emit("replaced");
      return;
    }
    if (kind === SPAWNED) {
      const info = parseJson<HeldTerminalInfo>(payload);
      const route = this.takePending(info.key, info.kind);
      if (!route) {
        this.write(encodeFrame(RELEASE, info.id, { kill: true }));
        return;
      }
      route.id = info.id;
      this.byId.set(info.id, route);
      route.onSpawned(info);
      const queued = route.queued;
      route.queued = [];
      for (const send of queued) send();
      return;
    }
    if (kind === SPAWN_FAILED) {
      const failed = parseJson<{ key: string; kind?: HeldKind; error: string }>(payload);
      const route = this.takePending(failed.key, failed.kind);
      if (route) {
        route.onStderr(Buffer.from(`${failed.error}\n`, "utf8"));
        route.onExit(127, null);
      }
      return;
    }
    const route = this.byId.get(id);
    const unclaimed = route ? null : [...this.held.values()].find((entry) => entry.info.id === id && !entry.claimed);
    if (kind === TAIL) {
      if (unclaimed) unclaimed.tail.push(Buffer.from(payload));
      return;
    }
    if (kind === TAIL_END) {
      this.greeting?.tailEnded();
      return;
    }
    if (kind === OUTPUT) {
      if (route) route.onOutput(Buffer.from(payload));
      else if (unclaimed) unclaimed.extra.push(Buffer.from(payload));
      return;
    }
    if (kind === ERROR_OUTPUT) {
      route?.onStderr(Buffer.from(payload));
      return;
    }
    if (kind === EXITED) {
      const exit = parseJson<{ exit_code: number | null; signal: number | null }>(payload);
      if (route) {
        this.byId.delete(id);
        route.onExit(exit.exit_code, exit.signal);
      } else if (unclaimed) {
        unclaimed.info.exited = true;
        unclaimed.info.exit_code = exit.exit_code;
        unclaimed.info.signal = exit.signal;
      }
    }
  }
}
