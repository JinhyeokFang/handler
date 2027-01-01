import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import headless from "@xterm/headless";
import { envName, HANDLER_VERSION, HERDR_ENV_PREFIX, language, NOT_FROM_WORKING_FOLDER, os, readEnv, scrollbackLines, setEnv, type ReadFormat, type ReadSource } from "@handler/shared";
import { withPaneAdditions } from "./plugins/pane-additions.js";
import { PROGRAM_STATUS_OSC, programStatusReply, QueryTerminators } from "./agent/program-status.js";
import { fixedMark, GraphicsReader } from "@handler/shared/kitty";
import { AFTER_IMAGE, moveAfterImage } from "@handler/shared/kitty-animation";
import { isChildAgentEnvKey, OUTER_TERMINAL_ENV_KEYS } from "./child-env.js";
import { TerminalGraphics, type CellPixels, type GraphicsStep } from "./kitty.js";
import { HeldPty, type HolderLink } from "./holder/link.js";
import { processTable } from "./os.js";
import { ps as tablePs } from "./linux/ps.js";
import type { HeldTerminalInfo } from "./holder/protocol.js";
import { openPty } from "./pty.js";
import { folderReport, reportedFolder } from "./windows/shell.js";
import { PastLines, type ScreenView } from "./past-lines.js";
import { DEFAULT_TERMINAL_CONFIG, shellCommand, type TerminalConfig } from "./terminal-config.js";

const { Terminal } = headless;
const START_WAIT_MS = 5_000;
const PANE_END_WAIT_MS = 1_500;
const CWD_OSC = 9;

let cellPixels: CellPixels = { width: 8, height: 16 };

export function setCellPixels(size: CellPixels): boolean {
  const next = { width: Math.round(size.width), height: Math.round(size.height) };
  if (!(next.width > 0 && next.height > 0) || (next.width === cellPixels.width && next.height === cellPixels.height)) return false;
  cellPixels = next;
  return true;
}

export const SHELL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "shell");
const INHERITED_SHELL_BIN = readEnv("SHELL_BIN") || join(SHELL_DIR, "bin");
export const PANE_SHELL_BIN = INHERITED_SHELL_BIN;
const INHERITED_ZDOTDIR = process.env.ZDOTDIR;
const BASH_FIRST_PROMPT = '[ -n "$_handler_path" ] || { _handler_path=1; PATH="$HANDLER_SHELL_BIN:${HERDR_BIN_PATH:+${HERDR_BIN_PATH%/*}:}$PATH"; }';

export function shellIntegrationEnv(shell: string, env: Record<string, string>, shellBin: string = INHERITED_SHELL_BIN): Record<string, string> {
  const out: Record<string, string> = { ...env, ...(os.name === "windows" ? folderReport(shell, env) : {}) };
  if (existsSync(shellBin)) {
    setEnv(out, "SHELL_BIN", shellBin);
    const rest = (out.PATH ?? "").split(delimiter).filter((entry) => entry.length > 0 && entry !== shellBin);
    out.PATH = [shellBin, ...rest].join(delimiter);
    if (basename(shell) === "bash") out.PROMPT_COMMAND = BASH_FIRST_PROMPT;
  }
  const zshDir = join(SHELL_DIR, "zsh");
  if (basename(shell) === "zsh" && existsSync(join(zshDir, ".zshrc"))) {
    setEnv(out, "USER_ZDOTDIR", INHERITED_ZDOTDIR && INHERITED_ZDOTDIR !== zshDir ? INHERITED_ZDOTDIR : homedir());
    out.ZDOTDIR = zshDir;
  }
  return withPaneAdditions(out);
}

export interface PaneIdentity {
  workspaceId: string;
  tabId: string;
  paneId: string | null;
  socketPath: string;
  binPath: string | null;
}

export interface PaneTerminalOptions {
  env?: Record<string, string>;
  argv?: string[] | null;
  config?: TerminalConfig;
  initialHistory?: string | null;
  holder?: { link: HolderLink; key: string } | null;
  adopt?: { pty: HeldPty; info: HeldTerminalInfo; tail: Buffer } | null;
}

interface TerminalProcess {
  readonly pid: number;
  readonly ptsName?: string;
  onData(listener: (data: string) => void): unknown;
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): unknown;
  write(data: string | Buffer): void;
  resize(cols: number, rows: number, pixels?: CellPixels): void;
  kill(): void;
}

export const RECENT_DEFAULT_LINES = 80;
export const READ_MAX_LINES = 1000;

export interface TerminalEvents {
  output: [string];
  title: [string];
  program_status: [string];
  exit: [number, number | null];
  failed: [string];
  lost: [];
}

export function paneEnvironment(base: NodeJS.ProcessEnv, identity: PaneIdentity): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (key.startsWith("HERDR_") || envName(key) !== null) continue;
    if (isChildAgentEnvKey(key)) continue;
    if (key === "ELECTRON_RUN_AS_NODE" || key === "FPATH" || key === NOT_FROM_WORKING_FOLDER || OUTER_TERMINAL_ENV_KEYS.includes(key)) continue;
    env[key] = value;
  }
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  env.fish_handle_reflow ??= "0";
  env.TERM_PROGRAM = "handler";
  env.TERM_PROGRAM_VERSION = HANDLER_VERSION;
  setEnv(env, "ENV", "1");
  setEnv(env, "SOCKET_PATH", identity.socketPath);
  if (os.name === "windows") setEnv(env, "PIPE", os.socketAddress(identity.socketPath));
  if (identity.binPath) setEnv(env, "BIN_PATH", identity.binPath);
  setEnv(env, "WORKSPACE_ID", identity.workspaceId);
  setEnv(env, "TAB_ID", identity.tabId);
  env.HANDLER_LANGUAGE = language();
  if (identity.paneId) setEnv(env, "PANE_ID", identity.paneId);
  return env;
}

const MOUSE_ENCODINGS = new Set([1005, 1006, 1015, 1016]);

export interface SessionProcesses {
  owned: number[];
  others: number[];
}

export function splitSessionProcesses(shellPid: number, table: string): SessionProcesses {
  const rows = table
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter((row) => row.length === 3 && row[0]! > 0) as [number, number, number][];
  const foreground = rows.find(([pid]) => pid === shellPid)?.[2] ?? 0;
  const owned = new Set([shellPid]);
  const others: number[] = [];
  for (const [pid, group] of rows) {
    if (group === shellPid || group === foreground) owned.add(pid);
    else if (pid !== shellPid) others.push(pid);
  }
  return { owned: [...owned], others };
}

export class PaneTerminal extends EventEmitter<TerminalEvents> {
  readonly screen: InstanceType<typeof Terminal>;
  private readonly past: PastLines;
  private mouseEncoding: number | null = null;
  private readonly proc: TerminalProcess;
  private readonly queryTerminators = new QueryTerminators();
  revision = 0;
  parsedRevision = 0;
  title: string | null = null;
  exited = false;
  lastInputAt = 0;
  activeAt = Date.now();
  scrollOffset = 0;
  readonly adopted: boolean;
  private readonly scrollbackLimitBytes: number;
  private readonly graphics: TerminalGraphics | null;
  private readonly withoutImages = new GraphicsReader();

  constructor(identity: PaneIdentity, cwd: string, cols: number, rows: number, options: PaneTerminalOptions = {}) {
    super();
    const adopt = options.adopt ?? null;
    const config = options.config ?? DEFAULT_TERMINAL_CONFIG;
    this.adopted = adopt !== null;
    this.scrollbackLimitBytes = config.scrollbackLimitBytes;
    if (adopt) {
      cols = adopt.info.cols;
      rows = adopt.info.rows;
    }
    this.screen = new Terminal({ cols, rows, scrollback: scrollbackLines(this.scrollbackLimitBytes, cols), allowProposedApi: true, windowOptions: { getWinSizePixels: true, getCellSizePixels: true, getWinSizeChars: true } });
    this.past = new PastLines(this.screen, READ_MAX_LINES, (width) => scrollbackLines(this.scrollbackLimitBytes, width));
    for (const final of ["h", "l"] as const) {
      this.screen.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
        for (const param of params) {
          if (typeof param !== "number" || !MOUSE_ENCODINGS.has(param)) continue;
          if (final === "h") this.mouseEncoding = param;
          else if (this.mouseEncoding === param) this.mouseEncoding = null;
        }
        return false;
      });
    }
    this.screen.onTitleChange((title) => {
      this.title = title;
      this.emit("title", title);
    });
    let answering = false;
    this.screen.onData((data) => {
      if (answering) this.respond(data);
    });
    this.screen.onBinary((data) => {
      if (answering) this.respond(data);
    });
    this.screen.parser.registerOscHandler(PROGRAM_STATUS_OSC, (payload) => {
      if (!answering) return true;
      if (payload === "?") this.respond(programStatusReply(this.queryTerminators.next()));
      else this.emit("program_status", payload);
      return true;
    });
    if (os.name === "windows") {
      this.screen.parser.registerOscHandler(CWD_OSC, (payload) => {
        const folder = reportedFolder(payload);
        if (folder) this.reportedCwd = folder;
        return folder !== null;
      });
    }
    this.graphics = config.kittyGraphics ? this.graphicsOn((text) => answering && this.respond(text), config.sharedMemoryImages) : null;
    this.screen.parser.registerCsiHandler({ final: "t" }, (params) => {
      const report = this.windowReport(Number(params[0] ?? 0));
      if (report && answering) this.respond(report);
      return report !== null;
    });
    if (adopt) this.draw(adopt.tail.toString("utf8"));
    else if (options.initialHistory) this.screen.write(options.initialHistory.endsWith("\n") ? options.initialHistory.replace(/\n$/, "\r\n") : `${options.initialHistory}\r\n`);
    this.screen.write("", () => {
      answering = true;
      this.past.note();
    });
    if (adopt) {
      this.proc = adopt.pty;
      if (os.name !== "windows") {
        const nudge = Math.max(1, rows - 1);
        adopt.pty.resize(cols, nudge);
        setTimeout(() => adopt.pty.resize(this.screen.cols, this.screen.rows), 50).unref();
      }
    } else {
      const argv = options.argv && options.argv.length > 0 ? options.argv : null;
      const { file, args, options: launch } = argv ? os.program(argv[0]!, argv.slice(1), { ...process.env, ...options.env }) : { ...shellCommand(config), options: {} };
      const spawnCwd = existsSync(cwd) ? cwd : homedir();
      const { FPATH } = process.env;
      const functions: Record<string, string> = FPATH && !args.includes("-l") ? { FPATH } : {};
      const env = shellIntegrationEnv(file, { ...paneEnvironment(process.env, identity), ...functions, ...(options.env ?? {}) });
      if (options.env?.[`${HERDR_ENV_PREFIX}PLUGIN_ID`]) this.giveHerdrIdentity(env, identity);
      this.proc = options.holder
        ? options.holder.link.spawnPty(options.holder.key, file, args, env, spawnCwd, cols, rows, launch.windowsVerbatimArguments)
        : openPty(file, launch.windowsVerbatimArguments ? args.join(" ") : args, { cols, rows, cwd: spawnCwd, env });
    }
    let waiting: string[] = [];
    const deliver = () => {
      if (waiting.length === 0) return;
      const data = waiting.length === 1 ? waiting[0]! : waiting.join("");
      waiting = [];
      this.revision += 1;
      this.activeAt = Date.now();
      const revision = this.revision;
      this.queryTerminators.note(data);
      const shown = this.draw(data);
      this.screen.write("", () => {
        this.parsedRevision = revision;
        this.past.note();
      });
      if (shown) this.emit("output", shown);
    };
    this.proc.onData((data) => {
      if (waiting.push(data) === 1) queueMicrotask(deliver);
    });
    if (this.proc instanceof HeldPty) {
      this.proc.on("failed", (reason) => {
        deliver();
        this.exited = true;
        this.emit("failed", reason);
      });
      this.proc.on("lost", () => {
        deliver();
        this.exited = true;
        this.emit("lost");
      });
    }
    this.proc.onExit(({ exitCode, signal }) => {
      deliver();
      this.exited = true;
      this.emit("exit", exitCode, signal ? signal : null);
    });
  }

  private giveHerdrIdentity(env: Record<string, string>, identity: PaneIdentity): void {
    if (!identity.paneId) return;
    env[`${HERDR_ENV_PREFIX}WORKSPACE_ID`] = identity.workspaceId;
    env[`${HERDR_ENV_PREFIX}TAB_ID`] = identity.tabId;
    env[`${HERDR_ENV_PREFIX}PANE_ID`] = identity.paneId;
  }

  private graphicsOn(reply: (text: string) => void, sharedMemory: boolean): TerminalGraphics {
    const { screen } = this;
    const graphics = new TerminalGraphics(
      {
        mark: () => screen.registerMarker(0) ?? fixedMark(screen.buffer.active.baseY + screen.buffer.active.cursorY),
        column: () => screen.buffer.active.cursorX,
        top: () => screen.buffer.active.baseY,
        rows: () => screen.rows,
        alternate: () => screen.buffer.active.type === "alternate",
        cell: () => cellPixels,
      },
      () => cellPixels,
      reply,
      sharedMemory,
    );
    screen.parser.registerCsiHandler(AFTER_IMAGE, (params) => moveAfterImage(screen, params));
    screen.parser.registerCsiHandler({ final: "J" }, (params) => {
      if (params[0] === 2) graphics.board.eraseScreen();
      if (params[0] === 3) graphics.board.erasePast();
      return false;
    });
    screen.parser.registerEscHandler({ final: "c" }, () => {
      graphics.board.clear();
      return false;
    });
    screen.buffer.onBufferChange(() => graphics.board.leaveAlternate());
    return graphics;
  }

  private draw(data: string): string {
    if (!this.graphics) {
      const text = this.withoutImages.read(data).filter((part) => typeof part === "string").join("");
      this.screen.write(text);
      return text;
    }
    const steps = this.graphics.read(data);
    for (const { text, drawn } of steps) this.screen.write(drawn ? "" : text, drawn && (() => this.apply(drawn)));
    return steps.map((step: GraphicsStep) => step.text).join("");
  }

  private apply(drawn: () => void): void {
    try {
      drawn();
    } catch (err) {
      console.error(`terminal image: ${(err as Error).message}`);
    }
  }

  private windowReport(kind: number): string | null {
    const { cols, rows } = this.screen;
    if (kind === 14) return `\x1b[4;${rows * cellPixels.height};${cols * cellPixels.width}t`;
    if (kind === 16) return `\x1b[6;${cellPixels.height};${cellPixels.width}t`;
    if (kind === 18) return `\x1b[8;${rows};${cols}t`;
    return null;
  }

  tellPixels(): void {
    if (!this.exited) this.proc.resize(this.screen.cols, this.screen.rows, this.pixels());
  }

  private pixels(): CellPixels {
    return { width: this.screen.cols * cellPixels.width, height: this.screen.rows * cellPixels.height };
  }

  async startedPid(): Promise<number> {
    if (this.proc instanceof HeldPty) await this.proc.started;
    return this.proc.pid;
  }

  get pid(): number {
    return this.proc.pid;
  }

  get cols(): number {
    return this.screen.cols;
  }

  get rows(): number {
    return this.screen.rows;
  }

  write(data: string | Buffer): void {
    this.lastInputAt = Date.now();
    this.activeAt = this.lastInputAt;
    this.respond(data);
  }

  private respond(data: string | Buffer): void {
    if (!this.exited) this.proc.write(data);
  }

  pasteText(text: string): string {
    return this.screen.modes.bracketedPasteMode ? `\x1b[200~${text}\x1b[201~` : text;
  }

  resize(cols: number, rows: number): void {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1) return;
    if (cols === this.screen.cols && rows === this.screen.rows) return;
    this.past.fit();
    const keep = scrollbackLines(this.scrollbackLimitBytes, cols);
    if (cols < this.screen.cols) this.screen.options.scrollback = keep;
    this.screen.resize(cols, rows);
    this.screen.options.scrollback = keep;
    this.past.fit();
    if (!this.exited) this.proc.resize(cols, rows, this.pixels());
  }

  flush(): Promise<void> {
    return new Promise((resolve) => this.screen.write("", resolve));
  }

  get mouseEncodingMode(): number | null {
    return this.mouseEncoding;
  }

  get mouseTracking(): boolean {
    return this.screen.modes.mouseTrackingMode !== "none";
  }

  get cursorHidden(): boolean {
    return (this.screen as unknown as { _core: { coreService: { isCursorHidden: boolean } } })._core.coreService.isCursorHidden;
  }

  serialize(history?: number): string {
    const encoding = this.mouseEncoding !== null && this.screen.modes.mouseTrackingMode !== "none" ? `\x1b[?${this.mouseEncoding}h` : "";
    return (history === undefined ? this.past.serialize() : this.past.latest(history)) + encoding + this.images() + this.cursorModes();
  }

  private images(): string {
    const { baseY, cursorX, cursorY } = this.screen.buffer.active;
    return this.graphics?.restore({ row: cursorY, column: cursorX }, baseY, this.screen.rows) ?? "";
  }

  private cursorModes(): string {
    const { isCursorHidden, decPrivateModes } = (this.screen as unknown as { _core: { coreService: { isCursorHidden: boolean; decPrivateModes: { cursorStyle?: "block" | "underline" | "bar"; cursorBlink?: boolean } } } })._core.coreService;
    const shape = decPrivateModes.cursorStyle ? { block: 2, underline: 4, bar: 6 }[decPrivateModes.cursorStyle] - (decPrivateModes.cursorBlink ? 1 : 0) : 0;
    return `${shape > 0 ? `\x1b[${shape} q` : ""}${isCursorHidden ? "\x1b[?25l" : ""}`;
  }

  clearScreen(): boolean {
    if (this.screen.buffer.active.type === "alternate") return false;
    this.screen.clear();
    this.past.clear();
    this.scrollOffset = 0;
    this.revision += 1;
    return true;
  }

  private get maxScrollOffset(): number {
    const { baseY } = this.screen.buffer.active;
    return Math.min(this.past.rows + baseY, Math.max(baseY, scrollbackLines(this.scrollbackLimitBytes, this.screen.cols)));
  }

  whole(): ScreenView["screen"] {
    return this.past.whole(this.parsedRevision).screen;
  }

  setScrollOffset(offset: number): void {
    const max = this.maxScrollOffset;
    this.scrollOffset = Math.max(0, Math.min(Math.floor(offset), max));
  }

  scrollInfo(): { offset_from_bottom: number; max_offset_from_bottom: number; viewport_rows: number } {
    const max = this.maxScrollOffset;
    return { offset_from_bottom: Math.min(this.scrollOffset, max), max_offset_from_bottom: max, viewport_rows: this.screen.rows };
  }

  historyAnsi(): string | null {
    const ansi = this.past.serialize();
    return ansi.trim().length > 0 ? ansi : null;
  }

  pastOutput(): string | null {
    const ansi = this.past.serialize({ excludeAltBuffer: true, excludeModes: true });
    return ansi.trim().length > 0 ? ansi : null;
  }

  private textLines(screen: ScreenView["screen"], start: number, end: number, unwrap: boolean): string[] {
    const buffer = screen.buffer.active;
    const all: string[] = [];
    for (let i = Math.max(0, start); i < Math.min(end, buffer.length); i++) {
      const line = buffer.getLine(i);
      if (!line) continue;
      const text = line.translateToString(true);
      if (unwrap && line.isWrapped && all.length > 0) all[all.length - 1] += text;
      else all.push(text);
    }
    for (let i = 0; i < all.length; i++) all[i] = all[i]!.trimEnd();
    while (all.length > 0 && all[all.length - 1]!.trim() === "") all.pop();
    return all;
  }

  read(source: ReadSource, format: ReadFormat, lines: number | null): { text: string; truncated: boolean } {
    const limit = lines === null ? null : Math.min(lines, READ_MAX_LINES);
    const take = (all: string[], count: number | null) => ({
      text: all.slice(count === null ? 0 : Math.max(0, all.length - count)).join("\n"),
      truncated: count !== null && all.length > count,
    });
    if (source === "visible") {
      const { screen, serializer } = this.scrollOffset > this.screen.buffer.active.baseY ? this.past.whole(this.parsedRevision) : this.past.recent();
      const { baseY } = screen.buffer.active;
      const offset = Math.min(this.scrollOffset, baseY);
      if (format === "ansi") {
        const all = serializer.serialize({ scrollback: baseY }).split("\n");
        return take(all.slice(Math.max(0, all.length - screen.rows - offset), all.length - offset), limit);
      }
      return take(this.textLines(screen, baseY - offset, baseY - offset + screen.rows, false), limit);
    }
    if (source === "detection") {
      const { length } = this.screen.buffer.active;
      return take(this.textLines(this.screen, length - this.screen.rows, length, false), limit);
    }
    const count = limit ?? RECENT_DEFAULT_LINES;
    const linesOf = ({ screen, serializer }: ScreenView) =>
      format === "ansi" ? serializer.serialize({ scrollback: screen.options.scrollback }).split("\n") : this.textLines(screen, 0, screen.buffer.active.length, source === "recent_unwrapped");
    const recent = linesOf(this.past.recent());
    const read = take(this.past.rows === 0 || recent.length >= count ? recent : linesOf(this.past.whole(this.parsedRevision)), count);
    return { text: read.text, truncated: this.past.rows + this.screen.buffer.active.length > count };
  }

  reportedCwd: string | null = null;
  private terminating: Promise<void> | null = null;

  private sessionProcesses(): SessionProcesses {
    const shell = this.proc.pid;
    const tty = this.proc.ptsName;
    if (!tty) return { owned: [shell], others: [] };
    try {
      const asked = ["-t", tty.replace(/^\/dev\//, ""), "-o", "pid=,pgid=,tpgid="];
      return splitSessionProcesses(shell, processTable ? tablePs(asked, processTable) : execFileSync("ps", asked, { encoding: "utf8" }));
    } catch {
      return { owned: [shell], others: [] };
    }
  }

  private async endPane(): Promise<void> {
    const deadline = Date.now() + PANE_END_WAIT_MS;
    const held = this.proc instanceof HeldPty ? this.proc : null;
    if (held && held.pid === 0) await Promise.race([held.started, new Promise((resolve) => setTimeout(resolve, START_WAIT_MS).unref())]);
    const pid = this.proc.pid;
    if (!this.exited) this.proc.kill();
    while (Date.now() < deadline && pid > 0 && os.treeAlive(pid)) await new Promise((resolve) => setTimeout(resolve, 20));
    if (pid > 0) os.stopTree(pid, "SIGKILL");
    held?.release(false);
  }

  terminate(): Promise<void> {
    if (this.terminating) return this.terminating;
    if (os.name === "windows") {
      this.past.dispose();
      this.screen.dispose();
      return (this.terminating = this.endPane());
    }
    const held = this.proc instanceof HeldPty ? this.proc : null;
    const starting = held !== null && held.pid === 0 && !this.exited;
    const running = this.exited || starting ? { owned: [], others: [] } : this.sessionProcesses();
    this.past.dispose();
    this.screen.dispose();
    this.terminating = (async () => {
      if (starting) await Promise.race([held.started, new Promise((resolve) => setTimeout(resolve, START_WAIT_MS).unref())]);
      const { owned, others } = starting && held.pid > 0 ? this.sessionProcesses() : running;
      const send = (pid: number, signal: NodeJS.Signals | 0) => {
        if (pid <= 0) return false;
        try {
          process.kill(pid, signal);
          return true;
        } catch {
          return false;
        }
      };
      const alive = (pid: number) => send(pid, 0);
      for (const pid of others) {
        send(pid, "SIGHUP");
        send(pid, "SIGCONT");
      }
      for (const signal of ["SIGHUP", "SIGTERM", "SIGKILL"] as const) {
        const remaining = owned.filter(alive);
        if (remaining.length === 0) return;
        for (const pid of remaining) {
          send(pid, signal);
          if (signal !== "SIGKILL") send(pid, "SIGCONT");
        }
        const deadline = Date.now() + 250;
        while (Date.now() < deadline && owned.some(alive)) await new Promise((resolve) => setTimeout(resolve, 20));
      }
    })().finally(() => {
      held?.release(false);
    });
    return this.terminating;
  }

  kill(): Promise<void> {
    return this.terminate();
  }
}
