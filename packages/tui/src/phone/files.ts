import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { sessionDataDir } from "@handler/shared";
import { RpcError } from "./rpc.js";

const PUT_LIMIT = 8 * 1024 * 1024;
const DOC_LIMIT = 1024 * 1024;

export const folder = (): string => join(sessionDataDir(), "phone");

export function writeWhole(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, path);
}

const LOCK_STALE_MS = 2_000;
const LOCK_STEP_MS = 5;

export function locked<T>(run: () => T): T {
  const path = join(folder(), ".lock");
  mkdirSync(folder(), { recursive: true, mode: 0o700 });
  for (;;) {
    try {
      writeFileSync(path, String(process.pid), { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const made = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
      if (made !== undefined && Date.now() - made > LOCK_STALE_MS) rmSync(path, { force: true });
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_STEP_MS);
    }
  }
  try {
    return run();
  } finally {
    rmSync(path, { force: true });
  }
}

export function coreId(): string {
  const path = join(folder(), "id");
  return locked(() => {
    const known = existsSync(path) ? readFileSync(path, "utf8").trim() : "";
    if (known) return known;
    const made = randomUUID();
    writeWhole(path, `${made}\n`);
    return made;
  });
}

interface Doc {
  value: unknown;
  version: number;
}

export class Docs {
  private readonly path = join(folder(), "docs.json");

  private read(): Record<string, Doc> {
    return existsSync(this.path) ? (JSON.parse(readFileSync(this.path, "utf8")) as Record<string, Doc>) : {};
  }

  get(name: string): Doc {
    const docs = this.read();
    return Object.hasOwn(docs, name) ? docs[name]! : { value: null, version: 0 };
  }

  set(name: string, value: unknown, version: number): number {
    checkDocSize(value);
    return locked(() => {
      const now = this.get(name).version;
      if (version !== now) throw new RpcError("conflict", `${name} is at version ${now}`, "read it again");
      writeWhole(this.path, JSON.stringify({ ...this.read(), [name]: { value, version: now + 1 } }));
      return now + 1;
    });
  }
}

export function checkDocSize(value: unknown): void {
  if (Buffer.byteLength(JSON.stringify(value ?? null)) > DOC_LIMIT) throw new RpcError("invalid_params", "a document can be at most 1 MiB");
}

const filesOf = (address: string): string => join(folder(), "files", address);

export function putFile(address: string, name: string, data: string): { path: string; bytes: number } {
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > PUT_LIMIT) throw new RpcError("invalid_params", "a file can be at most 8 MB");
  const plain = name.replace(/[\p{Cc}/\\:]/gu, "_").slice(-120);
  if (!plain || /^\.+$/.test(plain)) throw new RpcError("invalid_params", `bad file name ${JSON.stringify(name)}`);
  const dir = filesOf(address);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const end = extname(plain);
  const start = plain.slice(0, plain.length - end.length);
  for (let count = 1; ; count += 1) {
    const path = join(dir, count === 1 ? plain : `${start}-${count}${end}`);
    try {
      writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
      return { path, bytes: bytes.length };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

export function keepFilesOf(addresses: Set<string>): void {
  const dir = join(folder(), "files");
  if (!existsSync(dir)) return;
  for (const each of readdirSync(dir)) if (!addresses.has(each)) rmSync(join(dir, each), { recursive: true, force: true });
}
