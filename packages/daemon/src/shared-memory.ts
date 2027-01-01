import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

const NAME = /^\/?[^/\0\n]{1,250}$/;
const FIRST_MS = 2_000;
const NEXT_MS = 500;
const REST_MS = 5 * 60_000;
const IDLE_MS = 60_000;

const READER = `
ObjC.import("Foundation");
ObjC.bindFunction("shm_open", ["int", ["char *", "int"]]);
ObjC.bindFunction("shm_unlink", ["int", ["char *"]]);
ObjC.bindFunction("mmap", ["void *", ["void *", "unsigned long", "int", "int", "int", "long long"]]);
ObjC.bindFunction("munmap", ["int", ["void *", "unsigned long"]]);
ObjC.bindFunction("fstat", ["int", ["int", "void *"]]);
ObjC.bindFunction("close", ["int", ["int"]]);
function sizeOf(file) {
  const info = $.NSMutableData.dataWithLength(256);
  if ($.fstat(file, info.mutableBytes) !== 0) return 0;
  const hex = ObjC.unwrap(info.subdataWithRange($.NSMakeRange(96, 8)).description).match(/0x([0-9a-f]{16})/)[1];
  return hex.match(/../g).reverse().reduce((sum, byte) => sum * 256 + parseInt(byte, 16), 0);
}
function read(name, offset, asked, most, out) {
  const file = $.shm_open(name, 0);
  if (file < 0) return "missing";
  const whole = sizeOf(file);
  const size = Math.min(asked || whole - offset, whole - offset);
  let said = "size";
  if (size > 0 && size <= most) {
    const at = $.mmap($(), whole, 1, 1, file, 0);
    const data = $.NSData.dataWithBytesNoCopyLengthFreeWhenDone(at, whole, false);
    said = data.subdataWithRange($.NSMakeRange(offset, size)).writeToFileAtomically(out, false) ? "ok" : "write";
    $.munmap(at, whole);
  }
  $.close(file);
  $.shm_unlink(name);
  return said;
}
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput;
  const output = $.NSFileHandle.fileHandleWithStandardOutput;
  let held = "";
  for (;;) {
    const data = input.availableData;
    if (data.length === 0 || data.length == 0) return;
    held += ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, 4));
    for (let end = held.indexOf("\\n"); end >= 0; end = held.indexOf("\\n")) {
      const line = held.slice(0, end);
      held = held.slice(end + 1);
      let said;
      try { said = read.apply(null, JSON.parse(line)); } catch (error) { said = String(error); }
      output.writeData($(said + "\\n").dataUsingEncoding(4));
    }
  }
}
`;

const RELAY = `
const { spawn } = require("node:child_process");
const { parentPort, workerData } = require("node:worker_threads");
const { state, words, reader } = workerData;
const child = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", reader], { stdio: ["pipe", "pipe", "ignore"] });
let held = "";
const done = (said) => {
  words.fill(0);
  Buffer.from(said).copy(Buffer.from(words.buffer), 0, 0, words.length);
  Atomics.store(state, 0, 2);
  Atomics.notify(state, 0);
};
child.on("error", () => done("gone"));
child.on("exit", () => { done("gone"); process.exit(); });
child.stdin.on("error", () => undefined);
child.stdout.on("data", (chunk) => {
  held += chunk;
  const end = held.indexOf("\\n");
  if (end < 0) return;
  const line = held.slice(0, end);
  held = held.slice(end + 1);
  done(line);
});
parentPort.on("message", (line) => (line === null ? child.kill() : child.stdin.write(line + "\\n")));
`;

interface Helper {
  worker: Worker;
  state: Int32Array;
  words: Uint8Array;
  used: boolean;
  idle: NodeJS.Timeout;
}

let helper: Helper | null = null;
let restUntil = 0;

function drop(which: Helper): void {
  clearTimeout(which.idle);
  which.worker.postMessage(null);
  if (helper === which) helper = null;
}

function startHelper(): Helper {
  const state = new Int32Array(new SharedArrayBuffer(4));
  const words = new Uint8Array(new SharedArrayBuffer(256));
  const worker = new Worker(RELAY, { eval: true, workerData: { state, words, reader: READER }, env: { PATH: "/usr/bin:/bin" } });
  const started: Helper = { worker, state, words, used: false, idle: setTimeout(() => undefined, 0) };
  worker.unref();
  worker.on("error", () => drop(started));
  worker.on("exit", () => {
    if (helper === started) helper = null;
  });
  return started;
}

function askHelper(request: unknown[]): string {
  helper ??= startHelper();
  const { worker, state, words, used } = helper;
  Atomics.store(state, 0, 1);
  worker.postMessage(JSON.stringify(request));
  const answered = Atomics.wait(state, 0, 1, used ? NEXT_MS : FIRST_MS) !== "timed-out";
  const current = helper;
  current.used = true;
  clearTimeout(current.idle);
  if (!answered) {
    restUntil = Date.now() + REST_MS;
    drop(current);
    return "late";
  }
  current.idle = setTimeout(() => drop(current), IDLE_MS);
  current.idle.unref();
  return Buffer.from(words).toString("utf8").replace(/\0+$/, "");
}

function readLinux(name: string, offset: number, asked: number, most: number): Buffer | null {
  const path = join("/dev/shm", name.replace(/^\//, ""));
  let file: number;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(file);
    const size = Math.min(asked || stat.size - offset, stat.size - offset);
    if (!stat.isFile() || size <= 0 || size > most) return null;
    const data = Buffer.alloc(size);
    readSync(file, data, 0, size, offset);
    return data;
  } finally {
    closeSync(file);
    unlinkSync(path);
  }
}

export function readSharedMemory(name: string, offset: number, asked: number, most: number): Buffer | null {
  if (!NAME.test(name) || name === "/." || name === "/.." || name === "." || name === "..") return null;
  if (process.platform === "linux") return readLinux(name, offset, asked, most);
  if (process.platform !== "darwin" || Date.now() < restUntil) return null;
  const out = join(tmpdir(), `handler-shm-${process.pid}`);
  try {
    return askHelper([name, offset, asked, most, out]) === "ok" ? readFileSync(out) : null;
  } finally {
    rmSync(out, { force: true });
  }
}

export function stopSharedMemory(): void {
  if (helper) drop(helper);
}
