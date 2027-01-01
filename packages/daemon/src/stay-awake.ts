import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { os, stayAwakePath } from "@handler/shared";
import type { Daemon } from "./daemon.js";
import { ApiFailure } from "./state.js";
import { keepWindowsAwake } from "./windows/awake.js";

const CAFFEINATE = "/usr/bin/caffeinate";

const REFUSED_MS = 500;
const WHILE_RUNNING = 'while kill -0 "$1" 2>/dev/null; do sleep 5; done';

function keeper(): { file: string; args: string[] } | null {
  if (existsSync(CAFFEINATE)) return { file: CAFFEINATE, args: ["-i", "-m", "-s", "-w", String(process.pid)] };
  const inhibit = os.name === "linux" && existsSync("/run/systemd/seats") ? os.findProgram("systemd-inhibit") : null;
  return inhibit ? { file: inhibit, args: ["--what=idle:sleep", "--who=Handler", "--why=Stay awake is on in Handler", "--mode=block", "sh", "-c", WHILE_RUNNING, "sh", String(process.pid)] } : null;
}

export function canStayAwake(): boolean {
  return os.name === "windows" || keeper() !== null;
}

function readSaved(path: string): boolean {
  try {
    return (JSON.parse(readFileSync(path, "utf8")) as { on?: unknown }).on === true;
  } catch {
    return false;
  }
}

function save(path: string, on: boolean): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ on }), { mode: 0o600 });
  renameSync(temp, path);
}

export class StayAwake {
  private child: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  private held = false;

  constructor(
    private readonly path: string,
    private readonly changed: (on: boolean) => void,
  ) {}

  get on(): boolean {
    return this.held || (this.child !== null && this.starting === null);
  }

  async restore(): Promise<void> {
    if (canStayAwake() && readSaved(this.path)) await this.set(true);
  }

  async set(on: boolean): Promise<void> {
    if (!on) {
      save(this.path, false);
      if (this.release()) this.changed(false);
      return;
    }
    if (os.name === "windows") {
      keepWindowsAwake(true);
      const changed = !this.held;
      this.held = true;
      save(this.path, true);
      if (changed) this.changed(true);
      return;
    }
    if (!this.child) this.starting = this.start();
    await this.starting;
  }

  release(): boolean {
    if (this.held) {
      this.held = false;
      keepWindowsAwake(false);
      return true;
    }
    const child = this.child;
    this.child = null;
    this.starting = null;
    if (child?.pid && os.name === "linux") os.stopTree(child.pid);
    else child?.kill("SIGTERM");
    return child !== null;
  }

  private start(): Promise<void> {
    const { file, args } = keeper()!;
    const child = spawn(file, args, { stdio: "ignore", detached: os.name === "linux" });
    this.child = child;
    child.once("exit", (code, signal) => {
      if (this.child !== child) return;
      console.error(`${basename(file)} ended: ${signal ?? code}`);
      this.child = null;
      save(this.path, false);
      this.changed(false);
    });
    return new Promise((resolve, reject) => {
      const started = () => {
        if (this.child === child) {
          this.starting = null;
          save(this.path, true);
          this.changed(true);
        } else if (child.exitCode !== null) return reject(new Error(`${basename(file)} ended with ${child.exitCode}`));
        resolve();
      };
      child.once("spawn", () => (os.name === "linux" ? setTimeout(started, REFUSED_MS) : started()));
      child.once("error", (error) => {
        if (this.child === child) {
          this.child = null;
          this.starting = null;
          save(this.path, false);
          this.changed(false);
        }
        reject(error);
      });
    });
  }
}

export function startStayAwake(daemon: Daemon): StayAwake {
  const stayAwake = new StayAwake(stayAwakePath(), (on) => daemon.publish("stay_awake_changed", { on }));
  daemon.registerMethods({
    "stay_awake.get": () => ({ type: "stay_awake", on: stayAwake.on, supported: canStayAwake() }),
    "stay_awake.set": async (params) => {
      if (typeof params.on !== "boolean") throw new ApiFailure("invalid_request", "invalid request: missing field `on`");
      if (params.on && !canStayAwake()) throw new ApiFailure("stay_awake_unsupported", "this computer has no way to be kept awake");
      try {
        await stayAwake.set(params.on);
      } catch (error) {
        throw new ApiFailure("stay_awake_failed", (error as Error).message);
      }
      return { type: "stay_awake", on: stayAwake.on };
    },
  });
  void stayAwake.restore().catch((error: Error) => console.error(`stay awake: ${error.message}`));
  return stayAwake;
}
