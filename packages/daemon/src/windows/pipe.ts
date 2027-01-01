import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { Socket, type Server } from "node:net";
import { os } from "@handler/shared";
import { native } from "./native.js";

const DUPLEX = 0x3;
const OVERLAPPED = 0x4000_0000;
const FIRST_INSTANCE = 0x0008_0000;
const REJECT_REMOTE = 0x8;
const UNLIMITED = 255;
const BUFFER_BYTES = 64 * 1024;
const WAITING_INSTANCES = 4;
const INVALID = -1;
const NO_LIMIT = 0xffff_ffff;
const ONCE = 0x8;
const PENDING = 997;
const CONNECTED = 535;
const NAME_TAKEN = new Set([5, 231]);
const TOKEN_QUERY = 0x8;
const TOKEN_USER = 1;
const TOKEN_ELEVATION = 20;
const REFILL_MS = 500;
const NAME_FREE_WAIT_MS = 20_000;
const NAME_FREE_POLL_MS = 50;

interface Waiting {
  pipe: number;
  event: number;
  wait: number;
  overlapped: Buffer;
}

const peers = new WeakMap<Socket, number>();

export function pipePeer(socket: Socket): number | null {
  return peers.get(socket) ?? null;
}

function failure(step: string, code = native().lastError()): NodeJS.ErrnoException {
  return Object.assign(new Error(`${step}: Windows error ${code}`), { code: NAME_TAKEN.has(code) ? "EADDRINUSE" : `WIN${code}` });
}

function aboutMe(): { sid: string; elevated: boolean } {
  const api = native();
  const token = [0];
  if (!api.openToken(api.currentProcess(), TOKEN_QUERY, token)) throw failure("OpenProcessToken");
  try {
    const user = Buffer.alloc(256);
    const elevation = Buffer.alloc(4);
    const size = [0];
    const sid = [""];
    if (!api.tokenInformation(token[0], TOKEN_USER, user, user.length, size)) throw failure("GetTokenInformation");
    if (!api.tokenInformation(token[0], TOKEN_ELEVATION, elevation, elevation.length, size)) throw failure("GetTokenInformation");
    if (!api.sidText(user.readBigUInt64LE(0), sid)) throw failure("ConvertSidToStringSid");
    return { sid: sid[0]!, elevated: elevation.readUInt32LE(0) !== 0 };
  } finally {
    api.closeHandle(token[0]);
  }
}

export function onlyMe({ sid, elevated }: { sid: string; elevated: boolean }): string {
  return `D:P(A;;GA;;;SY)(A;;GA;;;${sid})S:(ML;;NRNW;;;${elevated ? "HI" : "ME"})`;
}

class PipeListener {
  private readonly waiting = new Map<number, Waiting>();
  private readonly security = Buffer.alloc(24);
  private readonly descriptor: number;
  private readonly callback: bigint;
  private next = 1;
  private closed = false;
  private refilling: NodeJS.Timeout | null = null;
  private alive: NodeJS.Timeout | null = null;

  constructor(
    private readonly name: string,
    private readonly connected: (socket: Socket) => void,
  ) {
    const api = native();
    const descriptor = [0];
    if (!api.securityFromText(onlyMe(aboutMe()), 1, descriptor, [0])) throw failure("ConvertStringSecurityDescriptor");
    this.descriptor = descriptor[0]!;
    this.security.writeUInt32LE(this.security.length, 0);
    this.security.writeBigUInt64LE(BigInt(this.descriptor), 8);
    this.callback = api.onWait((context) => setImmediate(() => this.accept(Number(context))));
  }

  open(): void {
    try {
      this.add(FIRST_INSTANCE);
      while (this.waiting.size < WAITING_INSTANCES) this.add(0);
    } catch (error) {
      this.close();
      throw error;
    }
    this.alive = setInterval(() => undefined, 60_000);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.alive) clearInterval(this.alive);
    if (this.refilling) clearTimeout(this.refilling);
    const api = native();
    for (const { pipe, event, wait, overlapped } of this.waiting.values()) {
      if (wait) api.stopWait(wait, 0);
      if (api.cancel(pipe, overlapped)) api.finished(pipe, overlapped, [0], 1);
      api.closeHandle(pipe);
      api.closeHandle(event);
    }
    this.waiting.clear();
    api.localFree(this.descriptor);
    setTimeout(() => api.offWait(this.callback), 1_000).unref();
  }

  private add(first: number): void {
    const api = native();
    const pipe = api.createPipe(this.name, DUPLEX | OVERLAPPED | first, REJECT_REMOTE, UNLIMITED, BUFFER_BYTES, BUFFER_BYTES, 0, this.security);
    if (pipe === INVALID) throw failure(`pipe ${this.name}`);
    const event = api.createEvent(0, 1, 0, null);
    const overlapped = Buffer.alloc(32);
    overlapped.writeBigUInt64LE(BigInt(event), 24);
    const id = this.next++;
    const entry: Waiting = { pipe, event, wait: 0, overlapped };
    this.waiting.set(id, entry);
    const code = api.connectPipe(pipe, overlapped) ? CONNECTED : api.lastError();
    if (code === CONNECTED) {
      setImmediate(() => this.accept(id));
      return;
    }
    const wait = [0];
    if (code !== PENDING || !api.waitFor(wait, event, this.callback, id, NO_LIMIT, ONCE)) {
      const error = failure(`waiting on pipe ${this.name}`, code === PENDING ? api.lastError() : code);
      this.waiting.delete(id);
      api.cancel(pipe, overlapped);
      api.closeHandle(pipe);
      api.closeHandle(event);
      throw error;
    }
    entry.wait = wait[0]!;
  }

  private refill(): void {
    if (this.closed) return;
    try {
      while (this.waiting.size < WAITING_INSTANCES) this.add(0);
    } catch (error) {
      console.error((error as Error).message);
      this.refilling ??= setTimeout(() => {
        this.refilling = null;
        this.refill();
      }, REFILL_MS);
    }
  }

  private accept(id: number): void {
    const entry = this.waiting.get(id);
    if (!entry) return;
    const api = native();
    this.waiting.delete(id);
    if (entry.wait) api.stopWait(entry.wait, 0);
    api.closeHandle(entry.event);
    this.refill();
    const pid = [0];
    const known = api.pipeClient(entry.pipe, pid);
    const fd = api.openDescriptor(entry.pipe);
    if (fd < 0) {
      api.closeHandle(entry.pipe);
      return;
    }
    const socket = new Socket({ fd, readable: true, writable: true });
    if (known) peers.set(socket, pid[0]!);
    this.connected(socket);
  }
}

function forget(path: string): void {
  try {
    if (Number(readFileSync(path, "utf8")) === process.pid) rmSync(path, { force: true });
  } catch {
    return;
  }
}

export async function listenOnPipe(server: Server, path: string): Promise<void> {
  const deadline = Date.now() + NAME_FREE_WAIT_MS;
  let listener: PipeListener;
  for (;;) {
    listener = new PipeListener(os.socketAddress(path), (socket) => server.emit("connection", socket));
    try {
      listener.open();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, NAME_FREE_POLL_MS));
    }
  }
  writeFileSync(path, `${process.pid}\n`, { mode: 0o600 });
  const close = server.close.bind(server);
  server.close = (done) => {
    listener.close();
    forget(path);
    return close(done);
  };
}
