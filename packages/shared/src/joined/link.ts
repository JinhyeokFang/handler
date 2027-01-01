import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { ClientConnection, PROTOCOL_VERSION, REMOTE_PATH, SshRelay, cutProblem, farQuoted as quoted, openSshRelay, relayProblem, spokenBySsh, sshEnvironment, sshFolder, sshForwardArgs, type FarProcess, type SavedMachine, type SshTools } from "../index.js";
import { HerdrPeer } from "./herdr.js";
import { placeId, placeName } from "./names.js";
import type { FarPlace, FarPlaces, FarPlacesEvents, Peer } from "./peer.js";
import type { PlaceInfo, PlaceStatus } from "./state.js";

const RETRY_SECONDS = [1, 2, 5, 10, 30, 60, 120];
const ATTENTION_SECONDS = 30;
const HEALTHY_MS = 60_000;
const START_MS = 10_000;
const PROBE_MS = 60_000;
const MOST_ANSWER = 16 * 1024 * 1024;
const REFUSED = /permission denied|host key verification failed|too many authentication failures|no supported authentication|identification has changed/i;

export { farQuoted as quoted, sshEnvironment, type SshTools } from "../index.js";

export interface LinkWords {
  missing(): string;
  outdated(program: string): string;
  stopped(program: string): string;
  notStarted(): string;
  noAnswer(): string;
}

export interface RanFar {
  code: number;
  out: string;
  said: string;
}

interface Found {
  program: "handler" | "herdr";
  command: string;
  socket: string;
}

type Forwards = [here: string, there: string][];
type Dug = { ended: Promise<string> } | { said: string };

class NeedsAttention extends Error {}

export function lookCommand(session: string): string {
  const own = quoted(session);
  return [
    `PATH="${REMOTE_PATH}"`,
    `for name in handler herdr; do p="$(command -v $name)" && [ -n "$p" ] && break; done`,
    `if [ -z "$p" ]; then echo "@missing"; exit 0; fi`,
    `printf '@home %s\\n' "$HOME"`,
    `printf '@found %s %s\\n' "$name" "$p"`,
    `"$p" --session ${own} status server --json`,
  ].join("\n");
}

export function readLook(answer: string): { program: "handler" | "herdr"; command: string; running: boolean; protocol: number | null; socket: string; home: string | null } | null {
  const lines = answer.split("\n");
  const at = lines.findIndex((line) => line.startsWith("@found "));
  if (at < 0) return null;
  const [, name, command] = /^@found (\S+) (.+)$/.exec(lines[at]!)!;
  const json = lines.slice(at + 1).find((line) => line.startsWith("{"));
  if (!json) return null;
  const status = JSON.parse(json) as { running: boolean; protocol: number | null; socket: string };
  return { program: name === "herdr" ? "herdr" : "handler", command: command!, running: status.running, protocol: status.protocol, socket: status.socket, home: lines.find((line) => line.startsWith("@home /"))?.slice(6) ?? null };
}

export function isPlainSocketPath(path: string): boolean {
  return /^\/[\p{L}\p{M}\p{N}/._@+=, -]+$/u.test(path);
}

export function clientSocketOf(path: string): string {
  return path.endsWith(".sock") ? `${path.slice(0, -".sock".length)}-client.sock` : `${path}-client`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

interface RunOptions {
  input?: string | Buffer;
  timeout?: number;
  most?: number;
}

function finished(child: FarProcess, options: RunOptions): Promise<RanFar> {
  return new Promise((resolve) => {
    let out = "";
    let said = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeout ?? PROBE_MS);
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      out += chunk;
      if (out.length > (options.most ?? MOST_ANSWER)) child.kill("SIGKILL");
    });
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (said = `${said}${chunk}`.slice(-4096)));
    child.stdin!.on("error", () => undefined);
    child.stdin!.end(options.input ?? "");
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 255, out, said: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 255, out, said: spokenBySsh(said) });
    });
  });
}

export class MachineLink extends EventEmitter<{ changed: [] }> implements FarPlace {
  info: PlaceInfo;
  private found: Found | null = null;
  private tunnel: ChildProcess | null = null;
  private relay: SshRelay | null = null;
  private cancel: (() => void) | null = null;
  private folder: string | null = null;
  private stopped = false;
  private failures = 0;
  private wake: (() => void) | null = null;

  constructor(
    public machine: SavedMachine,
    name: string,
    private readonly ssh: SshTools,
    private readonly words: LinkWords,
  ) {
    super();
    this.info = { id: placeId(machine.id), name, profile: machine.id, label: machine.label, target: machine.target, home: null, program: null, status: "connecting", error: null };
  }

  start(): void {
    void this.keep();
  }

  stop(): void {
    this.stopped = true;
    this.wake?.();
    this.drop();
  }

  hurry(): void {
    this.failures = 0;
    this.wake?.();
  }

  rename(label: string, name: string): void {
    if (label === this.info.label && name === this.info.name) return;
    this.machine = { ...this.machine, label };
    this.info = { ...this.info, label, name };
  }

  async open(): Promise<Peer> {
    const { found, folder, relay } = this;
    if (!found || !(folder || relay)) throw new Error(this.words.noAnswer());
    const dial = relay ? (path: string) => relay.dial(path) : undefined;
    if (found.program === "handler") return ClientConnection.open(folder ? join(folder, "c.sock") : clientSocketOf(found.socket), dial);
    const openScreen = async (pane: string, cols: number, rows: number, takeover: boolean) =>
      this.launch(`exec ${quoted(found.command)} --session ${quoted(this.machine.session)} terminal session control ${quoted(pane)}${takeover ? " --takeover" : ""} --cols ${cols} --rows ${rows}`, await this.ssh.env());
    return HerdrPeer.open(folder ? join(folder, "a.sock") : found.socket, openScreen, dial);
  }

  async run(command: string, options: RunOptions = {}): Promise<RanFar> {
    if (this.ssh.alone && !this.relay) return { code: 255, out: "", said: this.words.noAnswer() };
    return finished(this.launch(command, await this.ssh.env()), options);
  }

  private async ask(args: string[]): Promise<RanFar> {
    return finished(spawn(this.ssh.program, args, { env: sshEnvironment(await this.ssh.env()), stdio: ["pipe", "pipe", "pipe"] }), { timeout: START_MS });
  }

  private launch(command: string, env: Record<string, string>): FarProcess {
    if (this.relay) return this.relay.run(command);
    const { target } = this.machine;
    return spawn(this.ssh.program, [...this.ssh.args(target, {}), "-T", target, "--", "sh", "-lc", quoted(command)], { env: sshEnvironment(env), stdio: ["pipe", "pipe", "pipe"] });
  }

  private set(status: PlaceStatus, error: string | null = null): void {
    if (this.stopped || (status === this.info.status && error === this.info.error)) return;
    this.info = { ...this.info, status, error, program: this.found?.program ?? this.info.program };
    this.emit("changed");
  }

  private async keep(): Promise<void> {
    while (!this.stopped) {
      let wait: number;
      const began = Date.now();
      let online = 0;
      try {
        const { ended } = await this.reach();
        online = Date.now();
        this.set("online");
        const said = await ended;
        this.set("reconnecting", said || null);
        if (Date.now() - online > HEALTHY_MS) this.failures = 0;
        wait = RETRY_SECONDS[Math.min(this.failures, RETRY_SECONDS.length - 1)]!;
      } catch (error) {
        const attention = error instanceof NeedsAttention;
        this.set(attention ? "attention" : "reconnecting", (error as Error).message);
        wait = attention ? ATTENTION_SECONDS : RETRY_SECONDS[Math.min(this.failures, RETRY_SECONDS.length - 1)]!;
      }
      this.failures += 1;
      this.drop();
      if (this.stopped) return;
      await this.pause(Math.max(0, wait * 1000 - (online ? 0 : Math.min(Date.now() - began, wait * 500))));
    }
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  private async look(): Promise<NonNullable<ReturnType<typeof readLook>>> {
    const ran = await this.run(lookCommand(this.machine.session));
    if (ran.code === 255) throw REFUSED.test(ran.said) ? new NeedsAttention(ran.said) : new Error(ran.said || this.words.noAnswer());
    if (ran.out.split("\n").includes("@missing")) throw new NeedsAttention(this.words.missing());
    const look = readLook(ran.out);
    if (!look) throw new NeedsAttention(ran.said || this.words.noAnswer());
    return look;
  }

  private async relayed(): Promise<void> {
    const { target } = this.machine;
    const opened = await openSshRelay({ program: this.ssh.program, args: this.ssh.args(target, {}), target, env: sshEnvironment(await this.ssh.env()), timeout: PROBE_MS });
    if (!(opened instanceof SshRelay)) {
      const said = relayProblem(opened);
      throw opened.failed === "perl" || REFUSED.test(opened.said) ? new NeedsAttention(said) : new Error(said);
    }
    this.relay = opened;
    if (this.stopped) this.drop();
  }

  private async reach(): Promise<{ ended: Promise<string> }> {
    if (this.ssh.alone) await this.relayed();
    let look = await this.look();
    if (!look.running) {
      if (look.program === "herdr") throw new NeedsAttention(this.words.stopped(look.program));
      await this.run(`nohup ${quoted(look.command)} --session ${quoted(this.machine.session)} server >/dev/null 2>&1 </dev/null &`);
      const until = Date.now() + START_MS;
      while (!look.running && Date.now() < until && !this.stopped) {
        await sleep(300);
        look = await this.look();
      }
      if (!look.running) throw new NeedsAttention(this.words.notStarted());
    }
    if (look.program === "handler" && look.protocol !== PROTOCOL_VERSION) throw new NeedsAttention(this.words.outdated("Handler"));
    if (!isPlainSocketPath(look.socket)) throw new NeedsAttention(this.words.noAnswer());
    if (this.stopped) throw new Error("");
    this.info = { ...this.info, home: look.home };
    this.found = { program: look.program, command: look.command, socket: look.socket };
    if (this.relay) return { ended: this.relay.ended.then((said) => cutProblem(said)) };
    this.folder = mkdtempSync(join(sshFolder(), "m-"));
    const api = join(this.folder, "a.sock");
    const client = join(this.folder, "c.sock");
    const forwards: Forwards = [...(look.program === "handler" ? [[client, clientSocketOf(look.socket)] as [string, string]] : []), [api, look.socket]];
    const own = await this.dig(join(this.folder, "m.sock"), true, forwards);
    if ("ended" in own) return own;
    const shared = REFUSED.test(own.said) ? await this.share(forwards) : own;
    if ("ended" in shared) return shared;
    const said = shared.said || own.said;
    throw REFUSED.test(said) ? new NeedsAttention(said) : new Error(said || this.words.noAnswer());
  }

  private async share(forwards: Forwards): Promise<Dug> {
    const { target } = this.machine;
    const { out } = await this.ask([...this.ssh.args(target, {}), "-G", target]);
    const control = /^controlpath (\/.+)$/m.exec(out)?.[1];
    return control ? this.dig(control, false, forwards) : { said: "" };
  }

  private async dig(control: string, own: boolean, forwards: Forwards): Promise<Dug> {
    const { target } = this.machine;
    const env = sshEnvironment(await this.ssh.env());
    const held = spawn(this.ssh.program, [...this.ssh.args(target, own ? { control } : {}), "-T", ...(own ? ["-N", target] : [target, "cat"])], { env, stdio: ["pipe", "ignore", "pipe"] });
    held.stdin!.on("error", () => undefined);
    this.tunnel = held;
    let said = "";
    held.stderr!.setEncoding("utf8").on("data", (chunk: string) => (said = `${said}${chunk}`.slice(-4096)));
    const ended = new Promise<string>((resolve) => {
      held.once("error", (error) => resolve(error.message));
      held.once("close", () => resolve(spokenBySsh(said)));
    });
    const until = Date.now() + START_MS;
    let asked = false;
    while (Date.now() < until && held.exitCode === null && held.signalCode === null && !this.stopped) {
      if (!asked && existsSync(control)) {
        asked = true;
        if (!own) this.cancel = () => void this.ask(sshForwardArgs("cancel", control, forwards, target)).catch(() => undefined);
        const answer = await this.ask(sshForwardArgs("forward", control, forwards, target));
        if (answer.code !== 0) {
          held.kill("SIGTERM");
          return { said: answer.said || this.words.noAnswer() };
        }
      }
      if (asked && forwards.every(([here]) => existsSync(here)) && (await answers(forwards[0]![0]))) return { ended };
      await sleep(100);
    }
    held.kill("SIGTERM");
    return { said: await Promise.race([ended, sleep(1_000).then(() => spokenBySsh(said))]) };
  }

  private drop(): void {
    this.relay?.close();
    this.relay = null;
    this.tunnel?.kill("SIGTERM");
    this.tunnel = null;
    this.cancel?.();
    this.cancel = null;
    if (this.folder) rmSync(this.folder, { recursive: true, force: true });
    this.folder = null;
  }
}

export class MachineLinks extends EventEmitter<FarPlacesEvents> implements FarPlaces {
  private readonly links = new Map<string, MachineLink>();
  private readonly labels = new Map<string, string>();

  constructor(
    private readonly ssh: SshTools,
    private readonly words: LinkWords,
  ) {
    super();
    this.setMaxListeners(0);
  }

  list(): MachineLink[] {
    return [...this.links.values()];
  }

  at(place: { id?: string; name?: string }): MachineLink | null {
    return this.list().find(({ info }) => info.id === place.id || info.name === place.name) ?? null;
  }

  labelOf(id: string): string {
    return this.labels.get(id) ?? id;
  }

  set(machines: SavedMachine[]): void {
    for (const machine of machines) this.labels.set(placeId(machine.id), machine.label);
    const kept = new Map(this.links);
    const names: string[] = [];
    const fresh: MachineLink[] = [];
    this.links.clear();
    for (const machine of machines) {
      const name = placeName(machine.label, names);
      names.push(name);
      const old = kept.get(machine.id);
      if (old && old.machine.target === machine.target && old.machine.session === machine.session) {
        kept.delete(machine.id);
        this.links.set(machine.id, old);
        old.rename(machine.label, name);
        continue;
      }
      const link = new MachineLink(machine, name, this.ssh, this.words);
      link.on("changed", () => this.emit("changed"));
      this.links.set(machine.id, link);
      fresh.push(link);
    }
    for (const link of fresh) link.start();
    for (const link of kept.values()) link.stop();
    this.emit("changed");
  }

  hurry(): void {
    for (const link of this.links.values()) link.hurry();
  }

  stop(): void {
    for (const link of this.links.values()) link.stop();
    this.links.clear();
  }
}
