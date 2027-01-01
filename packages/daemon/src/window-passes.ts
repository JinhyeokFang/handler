import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { DISPLAY_ENV, dropEnv, newNonce, os, sameProof, signPass, STARTUP_ENV, type WindowPass } from "@handler/shared";
import { sessionDisplay } from "./linux/display.js";
import { ApiFailure } from "./state.js";
import { outliving } from "./windows/hidden.js";
import { withoutDesktop } from "./windows/session.js";

const OPEN_EVERY_MS = 1_000;
const PASSES_WAIT_MS = 2_000;
const HANDOFF_ARG = /^--handoff=[\w-]{1,128}$/;
const STEERING_ENV = /^(ELECTRON_|NODE_|LD_|DYLD_|CHROME_)/i;

interface KeptPass extends WindowPass {
  pid: number;
}

export interface Proving {
  window: string;
  theirs: string;
  ours: string;
}

function running(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

function textsOf(given: unknown): NodeJS.ProcessEnv {
  return typeof given === "object" && given !== null ? Object.fromEntries(Object.entries(given).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};
}

export function launchEnvironment(own: NodeJS.ProcessEnv, given: NodeJS.ProcessEnv, display: Record<string, string> | null): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(own).filter(([name]) => !STEERING_ENV.test(name) && !DISPLAY_ENV.includes(name)));
  dropEnv(env, "HANDOFF_FROM");
  const taken = display ? STARTUP_ENV : [...DISPLAY_ENV, ...STARTUP_ENV];
  return { ...env, ...display, ...Object.fromEntries(taken.flatMap((name) => (given[name] ? [[name, given[name]]] : []))) };
}

export function appProgram(own: string, name: string = os.name, exists: (path: string) => boolean = existsSync): string {
  const [, install, inside] = /^(.*)[\\/]versions[\\/][^\\/]+([\\/].*)$/.exec(own) ?? [];
  const current = install === undefined ? own : `${install}${inside![0]}current${inside}`;
  const installed = exists(current) ? current : own;
  const starter = installed.replace(/[^\\/]+$/, "handler-start");
  return name === "linux" && exists(starter) ? starter : installed;
}

export class WindowPasses {
  private readonly passes = new Map<string, KeptPass>();
  private openedAt = -OPEN_EVERY_MS;
  private shownOn: Record<string, string> | null = os.name === "linux" ? null : {};

  constructor(private readonly program: (() => string) | null = process.versions.electron && os.name !== "macos" ? () => appProgram(process.execPath) : null) {}

  async open(params: Record<string, unknown>): Promise<{ type: string; pid: number }> {
    if (!this.program) throw new ApiFailure("window_unavailable", "this Handler daemon was installed without the app");
    if (os.name === "windows" && withoutDesktop()) throw new ApiFailure("window_unavailable", "this Handler daemon was started over SSH and cannot open windows on this desktop. Run `handler server stop` and open Handler again");
    const args = Array.isArray(params.args) ? params.args : [];
    if (!args.every((arg) => typeof arg === "string" && HANDOFF_ARG.test(arg))) throw new ApiFailure("invalid_params", "unsupported app argument");
    if (performance.now() - this.openedAt < OPEN_EVERY_MS) throw new ApiFailure("window_opening", "a Handler window is already opening");
    this.openedAt = performance.now();
    const display = (os.name === "linux" ? await sessionDisplay() : null) ?? this.shownOn;
    const env = launchEnvironment(process.env, textsOf(params.env), display);
    const pass = { window: randomUUID(), key: randomBytes(32).toString("hex") };
    const program = this.program();
    const child = outliving(() => spawn(program, args as string[], { detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"], env, cwd: homedir() }), { shown: true });
    child.on("error", (error) => console.error(`open window: ${error.message}`));
    child.once("exit", () => this.passes.delete(pass.window));
    if (!child.pid) throw new ApiFailure("window_failed", "the Handler app did not start");
    if (display) {
      this.shownOn = display;
      this.passes.set(pass.window, { ...pass, pid: child.pid });
    } else console.error("open window: the login session's display is unknown, so this window gets no pass");
    child.send({ window_pass: display ? pass : null }, (error) => error && console.error(`open window: ${error.message}`));
    child.unref();
    child.channel?.unref();
    return { type: "window_opened", pid: child.pid };
  }

  begin(params: Record<string, unknown>): { proving: Proving; answer: { type: string; nonce: string; proof: string } } | null {
    const pass = this.find(params.window);
    if (!pass || typeof params.nonce !== "string") return null;
    const proving = { window: pass.window, theirs: params.nonce, ours: newNonce() };
    return { proving, answer: { type: "window_challenge", nonce: proving.ours, proof: signPass(pass.key, "daemon", proving.theirs, proving.ours) } };
  }

  proves({ window, theirs, ours }: Proving, proof: unknown): boolean {
    const pass = this.find(window);
    return pass !== null && sameProof(proof, signPass(pass.key, "window", ours, theirs));
  }

  handOver(): KeptPass[] {
    return [...this.passes.values()].filter(({ pid }) => running(pid));
  }

  take(passes: KeptPass[]): void {
    for (const pass of passes) this.passes.set(pass.window, pass);
  }

  private find(window: unknown): KeptPass | null {
    const pass = typeof window === "string" ? this.passes.get(window) : undefined;
    if (!pass) return null;
    if (running(pass.pid)) return pass;
    this.passes.delete(pass.window);
    return null;
  }
}

export function receivePasses(): Promise<KeptPass[]> {
  if (!process.send) return Promise.resolve([]);
  return new Promise((resolve) => {
    const done = (passes: KeptPass[]) => {
      clearTimeout(timer);
      setImmediate(() => process.connected && process.disconnect());
      resolve(passes);
    };
    const timer = setTimeout(() => done([]), PASSES_WAIT_MS);
    process.once("message", (message) => done((message as { window_passes?: KeptPass[] }).window_passes ?? []));
  });
}
