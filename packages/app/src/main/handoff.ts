import { tr } from "@handler/shared/i18n";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync, statSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { appSocketPath, envName, os, readLines, requestOnce, socketToReach, windowEnvironment } from "@handler/shared";
import { listenAt } from "@handler/daemon/listen";
import { appFile } from "./place.js";

const LAUNCH_TIMEOUT_MS = 60_000;
const DRAW_TIMEOUT_MS = 90_000;
const SHOW_TIMEOUT_MS = 15_000;
const QUIET_MS = 800;
const QUIET_WAIT_MS = 30_000;
const TOKEN_FLAG = "--handoff=";
const FORWARDED_FLAGS = ["--user-data-dir", "--remote-debugging-port", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"];

export interface WindowShape {
  key: number;
  seat?: string;
  bounds: { x: number; y: number; width: number; height: number };
  source: string | null;
  minimized: boolean;
  fullscreen: boolean;
  state: unknown;
}

export interface AppShape {
  windows: WindowShape[];
  lead?: string;
  front: number | null;
  active: boolean;
}

export interface HandoffSource {
  build: string | null;
  bundle: string | null;
  inUse(): string | null;
  shape(): Promise<AppShape>;
  lastInputAt(): Promise<number>;
  handing(on: boolean): void;
  finish(): void;
}

export interface HandoffTarget {
  draw(shape: AppShape): Promise<void>;
  show(): Promise<void>;
  settled(): void;
  refused(): void;
}

type Message = { type: string } & Record<string, unknown>;

class Channel {
  private readonly inbox: Message[] = [];
  private waiting: { type: string; resolve: (message: Message) => void; reject: (error: Error) => void } | null = null;
  private closed = false;

  constructor(private readonly socket: Socket) {
    socket.on("close", () => {
      this.closed = true;
      this.waiting?.reject(new Error(tr("app.the_new_version_quit_partway_through")));
      this.waiting = null;
    });
  }

  receive(message: Message): void {
    if (this.waiting?.type === message.type) {
      const { resolve } = this.waiting;
      this.waiting = null;
      resolve(message);
    } else this.inbox.push(message);
  }

  send(message: Message): void {
    this.socket.write(`${JSON.stringify(message)}\n`);
  }

  next(type: string, timeoutMs: number): Promise<Message> {
    const index = this.inbox.findIndex((message) => message.type === type);
    if (index >= 0) return Promise.resolve(this.inbox.splice(index, 1)[0]!);
    if (this.closed) return Promise.reject(new Error(tr("app.the_new_version_quit_partway_through")));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = null;
        reject(new Error(tr("app.the_new_version_didnt_respond_in")));
      }, timeoutMs);
      this.waiting = {
        type,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });
  }

  close(): void {
    this.socket.end();
  }
}

export function handoffToken(argv: string[]): string | null {
  return argv.find((arg) => arg.startsWith(TOKEN_FLAG))?.slice(TOKEN_FLAG.length) || null;
}

const inBundle = os.name === "macos" ? { resources: join("Contents", "Resources"), program: join("Contents", "MacOS", "Handler") } : { resources: "resources", program: os.name === "linux" ? "handler-start" : appFile };

export function bundleBuild(bundle: string): string | null {
  try {
    const info = statSync(join(bundle, inBundle.resources, "app", "dist", "main.js"));
    return `${info.ino}:${info.size}:${Math.floor(info.mtimeMs)}`;
  } catch {
    return null;
  }
}

function carriedEnvironment(): string[] {
  const kept = Object.entries(process.env).filter(([key]) => envName(key) !== null || key === "ZDOTDIR");
  if (process.env.HOME && process.env.HOME !== userInfo().homedir) kept.push(["HOME", process.env.HOME]);
  return kept.flatMap(([key, value]) => ["--env", `${key}=${value ?? ""}`]);
}

function openBundle(bundle: string, token: string): { ended: Promise<never>; release: () => void } {
  const flags = process.argv.slice(1).filter((arg) => FORWARDED_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`)));
  if (os.name !== "macos" && flags.length === 0) {
    const asked = requestOnce("app.open_window", { env: windowEnvironment(process.env), args: [`${TOKEN_FLAG}${token}`] });
    return { ended: asked.then(() => new Promise<never>(() => undefined)), release: () => undefined };
  }
  const given = [`${TOKEN_FLAG}${token}`, ...flags];
  const opener = os.name === "macos" ? spawn("/usr/bin/open", ["-n", "-g", "-W", ...carriedEnvironment(), bundle, "--args", ...given], { stdio: ["ignore", "ignore", "pipe"] }) : spawn(join(bundle, inBundle.program), given, { detached: true, stdio: ["ignore", "ignore", "pipe"] });
  let complaint = "";
  opener.stderr.on("data", (chunk: Buffer) => (complaint += chunk.toString()));
  const ended = new Promise<never>((_resolve, reject) => {
    opener.once("error", reject);
    opener.once("exit", () => reject(new Error(complaint.trim() || tr("app.the_new_version_quit_right_after"))));
  });
  ended.catch(() => undefined);
  const release = () => {
    if (os.name === "macos") return void opener.kill();
    opener.stderr.destroy();
    opener.unref();
  };
  return { ended, release };
}

let expected: { token: string; arrive: (channel: Channel) => void } | null = null;
let server: Server | null = null;

export async function giveOver(source: HandoffSource, bundle: string | null): Promise<"done" | "same"> {
  if (expected) throw new Error(tr("app.an_update_is_already_in_progress"));
  const target = bundle ?? source.bundle;
  if (!target || !source.bundle) return "same";
  const build = bundleBuild(target);
  if (!build || !existsSync(join(target, inBundle.program))) throw new Error(tr("app.doesnt_contain_the_handler_app", { target }));
  if (build === source.build) return "same";
  const inUse = source.inUse();
  if (inUse) throw new Error(tr("app.a_browser_is_in_use_close", { inUse }));
  const token = randomUUID();
  let channel: Channel | null = null;
  try {
    const arrived = new Promise<Channel>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(tr("app.the_new_version_didnt_open"))), LAUNCH_TIMEOUT_MS);
      expected = {
        token,
        arrive: (opened) => {
          clearTimeout(timer);
          resolve(opened);
        },
      };
    });
    arrived.catch(() => undefined);
    const opened = openBundle(target, token);
    channel = await Promise.race([arrived, opened.ended]).finally(opened.release);
    channel.send({ type: "windows", shape: await source.shape() });
    await channel.next("drawn", DRAW_TIMEOUT_MS);
    const deadline = Date.now() + QUIET_WAIT_MS;
    for (;;) {
      while (Date.now() - (await source.lastInputAt()) < QUIET_MS && Date.now() < deadline) await sleep(100);
      const sentAt = Date.now();
      channel.send({ type: "windows", shape: await source.shape() });
      await channel.next("drawn", DRAW_TIMEOUT_MS);
      if ((await source.lastInputAt()) < sentAt || Date.now() >= deadline) break;
    }
    source.handing(true);
    channel.send({ type: "swap" });
    await channel.next("shown", SHOW_TIMEOUT_MS);
  } catch (error) {
    source.handing(false);
    channel?.close();
    throw error;
  } finally {
    expected = null;
  }
  return "done";
}

function serve(source: HandoffSource, socket: Socket): void {
  let channel: Channel | null = null;
  const reply = (message: Message) => {
    if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
  };
  readLines(socket, "app connection", (line) => {
    const message = JSON.parse(line) as Message;
    if (channel) channel.receive(message);
    else if (message.type === "take" && expected && message.token === expected.token) {
      channel = new Channel(socket);
      expected.arrive(channel);
    } else if (message.type === "update") {
      void giveOver(source, typeof message.bundle === "string" ? message.bundle : null).then(
        (result) => {
          reply({ type: result });
          if (result === "done") finish(source);
        },
        (error: Error) => reply({ type: "error", message: error.message }),
      );
    } else socket.end();
  });
  socket.on("error", () => undefined);
}

export function finish(source: HandoffSource): void {
  if (server) rmSync(appSocketPath(), { force: true });
  setTimeout(() => source.finish(), 50);
}

function answers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

export function updating(): boolean {
  return expected !== null;
}

export async function openSocket(path: string, connected: (socket: Socket) => void): Promise<Server | null> {
  if (await answers(socketToReach(path))) return null;
  const listening = createServer(connected);
  await listenAt(listening, path);
  return listening;
}

export async function acceptUpdates(source: HandoffSource): Promise<void> {
  const path = appSocketPath();
  const listening = await openSocket(path, (socket) => serve(source, socket));
  if (!listening) return;
  server = listening;
}

export function stopAccepting(): void {
  if (!server) return;
  server = null;
  rmSync(appSocketPath(), { force: true });
}

export function takeOver(token: string, target: HandoffTarget): void {
  const socket = connect(socketToReach(appSocketPath()));
  let shown = false;
  const send = (message: Message) => socket.write(`${JSON.stringify(message)}\n`);
  let work = Promise.resolve();
  readLines(socket, "app handoff", (line) => {
    const message = JSON.parse(line) as Message;
    work = work
      .then(async () => {
        if (message.type === "windows") {
          await target.draw(message.shape as AppShape);
          send({ type: "drawn" });
        } else if (message.type === "swap") {
          await target.show();
          shown = true;
          send({ type: "shown" });
        }
      })
      .catch((error: Error) => {
        console.error(`Handler: handoff failed: ${error.message}`);
        socket.destroy();
      });
  });
  socket.on("connect", () => send({ type: "take", token }));
  socket.on("error", () => undefined);
  socket.on("close", () => (shown ? target.settled() : target.refused()));
}
