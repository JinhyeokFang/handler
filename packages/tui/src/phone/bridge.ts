import { hostname } from "node:os";
import { AGENT_UI_METHODS, ClientConnection, HANDLER_VERSION, loadConfig, useLanguage, type EventEnvelope, type PaneInfo, type WorkspaceInfo } from "@handler/shared";
import { press } from "../input.js";
import { Store } from "../store.js";
import { Book } from "./book.js";
import { execHere } from "./exec.js";
import { checkDocSize, coreId, Docs, keepFilesOf, putFile } from "./files.js";
import { CLOSE, CREDIT, DATA, frame, FrameReader, type Frame } from "./frames.js";
import { spacesOf, terminalOf, terminalsIn, type Kept, type SharedSpace, type SharedTab, type Terminal } from "./records.js";
import { flag, maybeText, rpcError, RpcError, text, textMap, texts, whole } from "./rpc.js";
import { Stream } from "./stream.js";
import { ScreenViewer, TerminalViewer, type Size, type Viewer, type Wishes } from "./viewers.js";

export const GENERATION = 1;
export const SPOKEN_VERSION = "0.1.23";
const FEATURES = ["framed", "attach", "events", "status", "shell", "resize_notifications", "automatic_input"];
const SPACES_DOC = "herdr-app";
const REFRESH_MS = 80;
const HEARTBEAT_MS = 15_000;
const STOP_WAIT_S = 10;
const OWN_LABELS = new Set(["where", "herdr.space", "herdr.tab", "herdr.seen"]);
const MOST_LINE = 16 * 1024 * 1024;
const CHATTY = new Set(["agent_message", "agent_typing", "agent_draft", "agent_todos", "pane_output", "pane_screen", "pane_limit"]);

type Params = Record<string, unknown>;
type State = Parameters<Store["take"]>[0] & { pane_sizes: Record<string, Size>; stamp: number };
type Method = (params: Params) => Promise<unknown> | unknown;

class Answer {
  constructor(
    readonly result: unknown,
    readonly after: () => void,
  ) {}
}

interface Listener {
  stream: Stream | null;
  terminal: string | null;
  labels: Record<string, string>;
  docs: string[];
}

const isRaw = (pane: PaneInfo): boolean => pane.kind === "terminal" && !pane.restore_error;
const quote = (word: string): string => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const clean = (name: string): string => name.toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 32) || "local";

export class Bridge {
  private readonly startedAt = Date.now();
  private readonly core = { id: coreId(), name: clean(hostname().split(".")[0]!) };
  private readonly store: Store;
  private readonly docs = new Docs();
  private readonly book = new Book();
  private readonly ended = new Set<string>();
  private readonly kept = new Map<string, Kept>();
  private readonly seats = new Map<number, string>();
  private arranging: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<Listener>();
  private readonly streams = new Map<number, Stream>();
  private readonly viewers = new Map<number, Viewer>();
  private readonly ending = new Set<() => void>();
  private readonly waiting = new Set<() => void>();
  private readonly reader = new FrameReader();
  private terminals = new Map<string, Terminal>();
  private sizes: Record<string, Size> = {};
  private spaces: { value: { spaces: SharedSpace[] }; version: number } = { value: { spaces: [] }, version: 0 };
  private framed = false;
  private line = Buffer.alloc(0);
  private nextChannel = 1;
  private seq = 0;
  private refreshing: NodeJS.Timeout | null = null;
  private refreshAgain = false;
  private finished = false;
  private finish: (message: string | null) => void = () => undefined;

  private constructor(
    private readonly conn: ClientConnection,
    private readonly input: NodeJS.ReadableStream,
    private readonly output: NodeJS.WritableStream,
  ) {
    this.store = new Store(loadConfig().config);
    useLanguage(this.store.config.ui.language);
  }

  static async serve(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<string | null> {
    const conn = await ClientConnection.open();
    const bridge = new Bridge(conn, input, output);
    return await bridge.run();
  }

  private async run(): Promise<string | null> {
    const ended = new Promise<string | null>((resolve) => (this.finish = resolve));
    this.conn.on("event", (event) => this.event(event));
    this.conn.on("close", () => this.end("Handler stopped"));
    this.conn.notify("client.steered", {});
    this.take((await this.conn.request("client.attach", { guest: true })) as unknown as State);
    keepFilesOf(new Set(this.terminals.keys()));
    const heart = setInterval(() => this.say({ jsonrpc: "2.0", method: "heartbeat", params: { seq: this.seq } }, () => true), HEARTBEAT_MS);
    this.input.on("data", (chunk: Buffer) => this.read(chunk));
    this.input.on("end", () => this.end(null));
    this.input.on("error", () => this.end(null));
    this.output.on("error", () => this.end(null));
    const unwatch = this.book.watch(() => this.refreshSoon());
    const message = await ended;
    unwatch();
    clearInterval(heart);
    for (const viewer of this.viewers.values()) viewer.leave();
    for (const stop of this.ending) stop();
    this.conn.close();
    return message;
  }

  private end(message: string | null): void {
    if (this.finished) return;
    this.finished = true;
    this.finish(message);
  }

  private read(chunk: Buffer): void {
    try {
      if (this.framed) return this.frames(chunk);
      this.line = Buffer.concat([this.line, chunk]);
      for (let at = this.line.indexOf(10); at >= 0 && !this.framed; at = this.line.indexOf(10)) {
        const line = this.line.subarray(0, at).toString("utf8").trim();
        this.line = this.line.subarray(at + 1);
        if (line) this.ask(line);
      }
      if (this.line.length > MOST_LINE) throw new Error("a line is too long");
      if (!this.framed || this.line.length === 0) return;
      const rest = this.line;
      this.line = Buffer.alloc(0);
      this.frames(rest);
    } catch (error) {
      this.end((error as Error).message);
    }
  }

  private frames(chunk: Buffer): void {
    for (const each of this.reader.push(chunk)) this.frame(each);
  }

  private frame(given: Frame): void {
    const { channel, kind, payload } = given;
    if (channel === 0) {
      if (kind === DATA) this.ask(payload.toString("utf8"));
      return;
    }
    const stream = this.streams.get(channel);
    if (!stream) return;
    if (kind === CREDIT) return stream.grant(payload);
    if (kind === CLOSE) return this.close(channel, null);
    this.viewers.get(channel)?.take(given);
  }

  private close(channel: number, reason: object | null): void {
    const viewer = this.viewers.get(channel);
    this.viewers.delete(channel);
    this.seats.delete(channel);
    this.streams.get(channel)?.close(reason);
    this.streams.delete(channel);
    for (const listener of this.listeners) if (listener.stream?.channel === channel) this.listeners.delete(listener);
    if (!viewer) return;
    this.leave(viewer);
    this.tellShown();
  }

  private leave(viewer: Viewer): void {
    const others = viewer instanceof TerminalViewer ? [...this.viewers.values()].filter((each) => each instanceof TerminalViewer && each.paneId === viewer.paneId) as TerminalViewer[] : [];
    const next = others.findLast(({ leads }) => leads);
    if (next) next.lead();
    else viewer.leave();
    if (viewer instanceof TerminalViewer && others.length === 0) this.conn.notify("pane.watch", { pane_id: viewer.paneId, on: false });
  }

  private tellShown(): void {
    const shown = [...this.viewers.values()].filter((each) => each instanceof TerminalViewer).map(({ paneId }) => paneId);
    this.conn.notify("client.shown_panes.set", { pane_ids: [...new Set(shown)] });
  }

  private openStream(): Stream {
    const stream = new Stream(this.nextChannel++, (bytes) => this.output.write(bytes));
    this.streams.set(stream.channel, stream);
    return stream;
  }

  private reply(message: object): void {
    const body = Buffer.from(JSON.stringify(message));
    this.output.write(this.framed ? frame(0, DATA, body) : Buffer.concat([body, Buffer.from("\n")]));
  }

  private ask(line: string): void {
    let request: { id?: unknown; method?: unknown; params?: unknown };
    try {
      request = JSON.parse(line) as typeof request;
    } catch (error) {
      return this.reply({ jsonrpc: "2.0", id: null, error: new RpcError("parse_error", (error as Error).message) });
    }
    const { id, method, params } = request ?? {};
    if (typeof request !== "object" || request === null || typeof method !== "string" || (params !== undefined && params !== null && (typeof params !== "object" || Array.isArray(params)))) {
      return this.reply({ jsonrpc: "2.0", id: id ?? null, error: new RpcError("invalid_request", "expected a method and a map of params") });
    }
    if (id === undefined) return;
    const fail = (error: unknown) => this.reply({ jsonrpc: "2.0", id, error: rpcError(error) });
    const give = (result: unknown) => {
      if (this.finished) return;
      this.reply({ jsonrpc: "2.0", id, result: result instanceof Answer ? result.result : result });
      if (result instanceof Answer) result.after();
    };
    try {
      const run = Object.hasOwn(this.methods, method) ? this.methods[method]! : null;
      if (!run) throw new RpcError("unknown_method", `unknown method ${JSON.stringify(method)}`, "Handler does not answer this one");
      const result = run((params ?? {}) as Params);
      if (result instanceof Promise) void result.then(give, fail);
      else give(result);
    } catch (error) {
      fail(error);
    }
  }

  private say(message: object, wants: (listener: Listener) => boolean): void {
    for (const listener of this.listeners) {
      if (!wants(listener)) continue;
      if (!listener.stream) {
        this.reply(message);
        continue;
      }
      listener.stream.push(Buffer.from(`${JSON.stringify(message)}\n`));
      if (!listener.stream.behind) continue;
      listener.stream.drop();
      listener.stream.push(Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", method: "missed", params: { seq: this.seq, terminals: this.seenBy(listener) } })}\n`));
    }
  }

  private matches(listener: Listener, terminal: Terminal): boolean {
    const named = listener.terminal !== null || Object.keys(listener.labels).length > 0;
    if (!named) return listener.docs.length === 0;
    return (listener.terminal === null || listener.terminal === terminal.address) && Object.entries(listener.labels).every(([key, value]) => terminal.labels[key] === value);
  }

  private seenBy(listener: Listener): Terminal[] {
    return [...this.terminals.values()].filter((each) => this.matches(listener, each));
  }

  private tell(type: string, terminal: Terminal, data: unknown, before: Terminal = terminal): void {
    this.seq += 1;
    const message = { jsonrpc: "2.0", method: "event", params: { seq: this.seq, type, terminal: terminal.address, data } };
    this.say(message, (listener) => this.matches(listener, terminal) || this.matches(listener, before));
  }

  private tellDoc(name: string, version: number): void {
    this.seq += 1;
    this.say({ jsonrpc: "2.0", method: "event", params: { seq: this.seq, type: "doc", data: { name, version } } }, ({ terminal, labels, docs }) =>
      docs.length > 0 ? docs.some((each) => (each.endsWith("*") ? name.startsWith(each.slice(0, -1)) : each === name)) : terminal === null && Object.keys(labels).length === 0,
    );
  }

  private event({ event, data }: EventEnvelope): void {
    if (event === "pane_screen" || event === "pane_output") {
      for (const viewer of this.viewers.values()) {
        if (!(viewer instanceof TerminalViewer) || viewer.paneId !== data.pane_id) continue;
        if (event === "pane_screen") viewer.screen(data.data as string, data.cols as number, data.rows as number);
        else viewer.output(data.data as string);
      }
      return;
    }
    if (!CHATTY.has(event)) this.refreshSoon();
  }

  private refreshSoon(): void {
    if (this.refreshing) {
      this.refreshAgain = true;
      return;
    }
    this.refreshing = setTimeout(() => void this.refresh(), REFRESH_MS);
  }

  private async refresh(): Promise<void> {
    this.refreshAgain = false;
    try {
      this.take((await this.conn.request("client.state")) as unknown as State);
    } catch (error) {
      if (!this.finished) process.stderr.write(`handler phone: ${(error as Error).message}\n`);
    }
    this.refreshing = null;
    if (this.refreshAgain) this.refreshSoon();
  }

  private take(state: State): void {
    const first = this.terminals.size === 0;
    this.store.take({ ...state, clients: 0 });
    this.sizes = state.pane_sizes;
    const before = this.terminals;
    const panes = this.store.workspaces().flatMap((space) => state.snapshot.panes.filter((pane) => pane.workspace_id === space.workspace_id && !pane.popup_id));
    const owners = new Set([...state.snapshot.workspaces.map(({ workspace_id: id }) => id), ...state.snapshot.tabs.map(({ tab_id: id }) => id)]);
    this.book.open(panes, owners, state.stamp);
    this.terminals = new Map(
      panes.flatMap((pane, index): [string, Terminal][] => {
        const terminal = this.record(pane, first ? this.startedAt - (panes.length - index) : Date.now());
        return terminal ? [[terminal.address, terminal]] : [];
      }),
    );
    for (const [address, old] of before) if (!this.terminals.has(address)) this.gone(old);
    for (const [address, now] of this.terminals) {
      const old = before.get(address);
      if (!old) this.tell("created", now, now);
      else this.compare(old, now);
    }
    this.reseat();
    this.checkSpaces(state.stamp);
    for (const check of this.waiting) check();
  }

  private record(pane: PaneInfo, now: number): Terminal | null {
    const address = this.book.addressOf(pane.pane_id);
    if (!address) return null;
    const labels = this.book.labelsOf(address);
    const before = this.kept.get(address);
    const kept: Kept = before ?? { created: now, turn: 1, statusAt: null, state: null };
    this.kept.set(address, kept);
    const viewed = [...this.viewers.values()].findLast(({ paneId }) => paneId === pane.pane_id);
    const size = this.sizes[pane.pane_id] ?? (viewed instanceof ScreenViewer ? viewed.size : { cols: 80, rows: 24 });
    const draft = terminalOf(this.store, this.book, pane, kept, labels, size, `handler ${HANDLER_VERSION}`);
    const state = draft?.status?.state ?? null;
    if (state !== kept.state) {
      const since = Date.parse(pane.agent_since ?? "");
      if (kept.state === "working") kept.turn += 1;
      kept.statusAt = Number.isNaN(since) ? now : since;
      kept.state = state;
    }
    return terminalOf(this.store, this.book, pane, kept, labels, size, `handler ${HANDLER_VERSION}`);
  }

  private gone(terminal: Terminal): void {
    const end = { reason: "exited", exit_code: null, signal: null, finished_ms: Date.now() };
    for (const [channel, address] of [...this.seats]) if (address === terminal.address) this.close(channel, { reason: "exited", exit_code: null, signal: null });
    this.kept.delete(terminal.address);
    this.ended.add(terminal.address);
    this.tell("finished", terminal, end);
    this.tell("removed", terminal, {});
    keepFilesOf(new Set(this.terminals.keys()));
  }

  private compare(old: Terminal, now: Terminal): void {
    if (!same(old.status, now.status)) this.tell("status", now, { status: now.status, records: now.records, reported: now.reported, status_ms: now.status_ms });
    if (old.turn !== now.turn) this.tell("turn", now, { turn: now.turn, state: now.status?.state ?? "done" });
    if (old.title !== now.title) this.tell("title", now, { title: now.title });
    if (!same(old.labels, now.labels)) this.tell("labels", now, { labels: now.labels, record: now }, old);
    if (old.cols !== now.cols || old.rows !== now.rows) this.tell("size", now, { cols: now.cols, rows: now.rows });
    if (!same(old.foreground, now.foreground)) this.tell("foreground", now, now.foreground);
  }

  private checkSpaces(stamp: number): void {
    const value = spacesOf(this.store, this.book);
    const version = this.book.version(value, stamp);
    if (version === null) return this.refreshSoon();
    if (version === this.spaces.version) return;
    this.spaces = { value, version };
    this.tellDoc(SPACES_DOC, version);
  }

  private find(params: Params, name = "terminal"): { terminal: Terminal; pane: PaneInfo } {
    const given = text(params, name);
    const slash = given.indexOf("/");
    if (slash >= 0) this.here(given.slice(0, slash));
    const address = given.slice(slash + 1);
    const terminal = this.terminals.get(address);
    const pane = terminal && this.store.pane(this.book.paneOf(address));
    if (!terminal || !pane) throw new RpcError("not_found", `no terminal ${given}`, "list the terminals again");
    return { terminal, pane };
  }

  private here(machine: string | null): void {
    if (machine === null || machine === this.core.name || machine === this.core.id || machine === `core:${this.core.id}`) return;
    throw new RpcError("machine_unknown", `unknown machine ${JSON.stringify(machine)}`, "Handler answers only for the computer it runs on");
  }

  private async settled(done: () => boolean, ms: number): Promise<boolean> {
    if (done()) return true;
    return await new Promise((resolve) => {
      const finish = (found: boolean) => {
        clearTimeout(timer);
        this.waiting.delete(check);
        resolve(found);
      };
      const check = () => {
        if (done()) finish(true);
      };
      const timer = setTimeout(() => finish(false), ms);
      this.waiting.add(check);
    });
  }

  private readonly methods: Record<string, Method> = {
    hello: (params) => {
      const generation = params.generation ?? GENERATION;
      if (generation !== GENERATION) throw new RpcError("unsupported_generation", `Handler speaks protocol generation ${GENERATION}`);
      const result = { generation: GENERATION, version: SPOKEN_VERSION, core: this.core, framed: this.framed || flag(params, "framed"), methods: Object.keys(this.methods), features: FEATURES };
      if (!result.framed || this.framed) return result;
      return new Answer(result, () => (this.framed = true));
    },

    "server.status": () => ({ core: this.core, version: SPOKEN_VERSION, pid: process.pid, uptime_ms: Date.now() - this.startedAt, holders: [], live: this.terminals.size, finished: 0 }),

    "network.status": () => ({ joined: false }),

    "machine.list": () => ({ machines: [] }),

    "templates.list": () => ({ templates: [] }),

    "terminal.list": (params) => {
      this.here(maybeText(params, "on"));
      const labels = Object.entries(textMap(params, "labels"));
      return { terminals: [...this.terminals.values()].filter((each) => labels.every(([key, value]) => each.labels[key] === value)), hidden_finished: 0, machines: [] };
    },

    "terminal.get": (params) => this.find(params).terminal,

    "terminal.run": (params) => this.start(params),

    "terminal.kill": async (params) => {
      const { terminal, pane } = this.find(params);
      await this.conn.request("pane.close", { pane_id: pane.pane_id });
      await this.reload();
      return { ...terminal, state: "finished", reason: "killed", exit_code: null, signal: null, finished_ms: Date.now(), foreground: null, status: null };
    },

    "terminal.rm": (params) => {
      const given = text(params, "terminal");
      const slash = given.indexOf("/");
      if (slash >= 0) this.here(given.slice(0, slash));
      const address = given.slice(slash + 1);
      if (this.terminals.has(address)) throw new RpcError("live", `${given} is still running`, "end it first");
      if (!this.ended.has(address)) throw new RpcError("not_found", `no terminal ${given}`, "list the terminals again");
      return { removed: given };
    },

    "terminal.label": async (params) => {
      const { terminal, pane } = this.find(params);
      const kept = this.kept.get(terminal.address)!;
      const given = textMap(params, "labels");
      if (Number(given["herdr.seen"]) >= kept.turn && kept.state === "done") this.seen(pane.pane_id);
      this.keepLabels(terminal.address, given);
      await this.reload();
      return this.terminals.get(terminal.address) ?? terminal;
    },

    "terminal.read": async (params) => {
      const { terminal, pane } = this.find(params);
      const lines = whole(params, "lines", 0);
      const { read } = (await this.conn.request("pane.read", { pane_id: pane.pane_id, source: lines > 0 ? "recent" : "visible", ...(lines > 0 ? { lines: terminal.rows + lines } : {}) })) as unknown as { read: { text: string } };
      return { text: read.text, complete: true, how: lines > 0 ? "history" : "screen" };
    },

    "terminal.attach": (params) => this.attach(params),

    "terminal.send": async (params) => {
      const { terminal, pane } = this.find(params);
      const said = text(params, "text");
      if (flag(params, "wait")) throw new RpcError("invalid_params", "Handler does not wait here", "send it, then follow its status");
      const state = terminal.status?.state ?? null;
      const wanted = maybeText(params, "if");
      if (wanted !== null && wanted !== state) throw new RpcError("status_mismatch", `${terminal.address} is ${state ?? "not reporting a status"}`);
      if (state === "blocked" && !flag(params, "force")) throw new RpcError("blocked", `${terminal.address} is waiting for an answer`, "answer it first, or send with force");
      if (pane.kind === "agent") await this.conn.request(AGENT_UI_METHODS.send, { pane_id: pane.pane_id, text: said, typed: true });
      else await this.conn.request("pane.send_input", { pane_id: pane.pane_id, text: said, keys: ["enter"] });
      return { turn: terminal.turn, status: state, started: null, wait: null };
    },

    "terminal.keys": async (params) => {
      const { terminal, pane } = this.find(params);
      const keys = texts(params, "keys");
      const open = [...this.viewers.values()].findLast((each): each is ScreenViewer => each instanceof ScreenViewer && each.paneId === pane.pane_id);
      if (open) open.press(keys.map(keyNamed));
      else await this.conn.request("pane.send_keys", { pane_id: pane.pane_id, keys });
      return { turn: terminal.turn, status: terminal.status?.state ?? null };
    },

    "terminal.interrupt": async (params) => {
      const { terminal, pane } = this.find(params);
      const seconds = params.timeout ?? STOP_WAIT_S;
      if (typeof seconds !== "number" || !(seconds >= 0) || seconds > 600) throw new RpcError("invalid_params", "`timeout` must be from 0 to 600 seconds");
      if (pane.kind !== "agent") {
        await this.conn.request("pane.send_keys", { pane_id: pane.pane_id, keys: [terminal.status ? "esc" : "ctrl+c"] });
        return { key: terminal.status ? "esc" : "ctrl+c", outcome: "unknown" };
      }
      await this.conn.request(AGENT_UI_METHODS.interrupt, { pane_id: pane.pane_id });
      const stopped = await this.settled(() => this.terminals.get(terminal.address)?.status?.state !== "working", seconds * 1000);
      return { key: "esc", outcome: stopped ? "stopped" : "still_working" };
    },

    "terminal.put": (params) => putFile(this.find(params).terminal.address, text(params, "name"), text(params, "data")),

    "machine.exec": (params) => {
      this.here(maybeText(params, "on"));
      return execHere(params, this.ending);
    },

    "doc.get": async (params) => {
      this.here(maybeText(params, "on"));
      const name = text(params, "name");
      if (name !== SPACES_DOC) return this.docs.get(name);
      await this.reload();
      return this.spaces;
    },

    "doc.set": async (params) => {
      this.here(maybeText(params, "on"));
      const name = text(params, "name");
      const version = whole(params, "version");
      if (name === SPACES_DOC) {
        const arranged = this.arranging.then(() => this.arrange(params.value, version));
        this.arranging = arranged.catch(() => undefined);
        return await arranged;
      }
      const now = this.docs.set(name, params.value ?? null, version);
      this.tellDoc(name, now);
      return { version: now };
    },

    "events.subscribe": (params) => {
      if (maybeText(params, "children_of") !== null) throw new RpcError("invalid_params", "Handler does not keep which terminal started another");
      const listener: Listener = { stream: null, terminal: params.terminal ? this.find(params).terminal.address : null, labels: textMap(params, "labels"), docs: texts(params, "docs") };
      if (this.framed) listener.stream = this.openStream();
      return new Answer({ seq: this.seq, channel: listener.stream?.channel ?? null, terminals: this.seenBy(listener) }, () => this.listeners.add(listener));
    },
  };

  private async reload(): Promise<void> {
    this.take((await this.conn.request("client.state")) as unknown as State);
  }

  private keepLabels(address: string, given: Record<string, string>): void {
    const changes = Object.entries(given).filter(([key]) => !OWN_LABELS.has(key));
    if (changes.length > 0) this.book.label(address, Object.fromEntries(changes));
  }

  private seen(paneId: string): void {
    this.conn.notify("client.shown_panes.set", { pane_ids: [paneId] });
    this.tellShown();
  }

  private attach(params: Params): Answer {
    if (!this.framed) throw new RpcError("needs_framed", "terminal.attach needs a framed connection", "say hello with framed: true");
    const { terminal, pane } = this.find(params);
    const wishes = { cols: whole(params, "cols") || 80, rows: whole(params, "rows") || 24, observe: flag(params, "observe"), passive: flag(params, "resumed"), resizes: flag(params, "resize_notifications") };
    const stream = this.openStream();
    const raw = isRaw(pane);
    const history = whole(params, "history", 0);
    return new Answer({ channel: stream.channel, terminal, automatic_input: true, resize_notifications: wishes.resizes && wishes.observe && raw, size_control: false }, () => {
      this.seats.set(stream.channel, terminal.address);
      this.seat(pane, stream, wishes, history);
    });
  }

  private seat(pane: PaneInfo, stream: Stream, wishes: Wishes, history: number, again = false): void {
    if (isRaw(pane)) {
      const viewer = new TerminalViewer(pane.pane_id, stream, this.conn, wishes, again);
      this.viewers.set(stream.channel, viewer);
      viewer.begin(history);
      return this.tellShown();
    }
    const viewer = new ScreenViewer(pane.pane_id, stream, wishes);
    this.viewers.set(stream.channel, viewer);
    this.tellShown();
    const over = async (reason: string) => {
      if (this.viewers.get(stream.channel) !== viewer) return;
      await this.reload().catch(() => undefined);
      if (this.viewers.get(stream.channel) === viewer) this.close(stream.channel, { reason });
    };
    viewer.run().then(
      () => over("exited"),
      (error: Error) => {
        process.stderr.write(`handler phone: ${error.message}\n`);
        return over("unavailable");
      },
    );
  }

  private reseat(): void {
    for (const [channel, viewer] of [...this.viewers]) {
      const pane = this.store.pane(this.book.paneOf(this.seats.get(channel)!));
      if (!pane || (pane.pane_id === viewer.paneId && isRaw(pane) === viewer instanceof TerminalViewer)) continue;
      const { stream, wishes, size } = viewer;
      this.viewers.delete(channel);
      this.leave(viewer);
      stream.drop();
      stream.push(Buffer.from("\x18\x1b[?1049l\x1bc"));
      this.seat(pane, stream, { ...wishes, ...size }, 0, true);
    }
  }

  private async start(params: Params): Promise<Terminal> {
    this.here(maybeText(params, "on"));
    if (flag(params, "wait")) throw new RpcError("invalid_params", "Handler does not wait here", "start it, then follow its status");
    const argv = texts(params, "argv");
    const line = maybeText(params, "line") ?? (argv.length > 0 ? argv.map(quote).join(" ") : null);
    const cwd = maybeText(params, "cwd");
    const labels = textMap(params, "labels");
    const name = maybeText(params, "name");
    const size = params.size as Size | null | undefined;
    const space = this.spaceFor(labels, cwd);
    const made = { ...(cwd ? { cwd } : {}), env: textMap(params, "env"), focus: false };
    const { root_pane: pane } = (await (space ? this.conn.request("tab.create", { ...made, workspace_id: space.workspace_id, ...(name ? { label: name } : {}) }) : this.conn.request("workspace.create", { ...made, ...(name ? { label: name } : {}) }))) as unknown as { root_pane: PaneInfo };
    if (size && size.cols > 0 && size.rows > 0) this.sizes[pane.pane_id] = size;
    if (line !== null) await this.conn.request("pane.send_input", { pane_id: pane.pane_id, text: line, keys: ["enter"] });
    await this.reload();
    const address = this.book.addressOf(pane.pane_id);
    if (!address) throw new RpcError("spawn_failed", "the new terminal closed at once");
    this.keepLabels(address, labels);
    await this.reload();
    const terminal = this.terminals.get(address);
    if (!terminal) throw new RpcError("spawn_failed", "the new terminal closed at once");
    return terminal;
  }

  private spaceFor(labels: Record<string, string>, cwd: string | null): WorkspaceInfo | undefined {
    const spaces = this.store.workspaces();
    const wanted = labels["herdr.space"];
    if (wanted) return spaces.find(({ workspace_id: id }) => id === this.book.ownId(wanted));
    const place = labels.where?.split(" / ")[0];
    return spaces.find(({ label }) => label === place) ?? spaces.find(({ workspace_id: id }) => cwd !== null && this.spaces.value.spaces.find((each) => this.book.ownId(each.id) === id)?.folder === cwd);
  }

  private async arrange(value: unknown, version: number): Promise<{ version: number }> {
    checkDocSize(value);
    await this.reload();
    if (version !== this.spaces.version) throw new RpcError("conflict", `${SPACES_DOC} is at version ${this.spaces.version}`, "read it again");
    const wanted = (value as { spaces?: unknown } | null)?.spaces;
    if (!Array.isArray(wanted)) throw new RpcError("invalid_params", "expected a list of spaces");
    const before = this.spaces.value.spaces;
    for (const space of wanted as SharedSpace[]) await this.arrangeSpace(space, before);
    await this.reload();
    const ids = (wanted as SharedSpace[]).map(({ id }) => this.book.ownId(id));
    await this.reorder(this.store.snapshot!.workspaces.map(({ workspace_id: id }) => id), ids, "workspace.move", "workspace_id");
    for (const [index, { tabs }] of (wanted as SharedSpace[]).entries()) {
      const shown = this.store.tabsOf(ids[index]).map(({ tab_id: id }) => id);
      await this.reorder(shown, (tabs ?? []).map(({ id }) => this.book.ownId(id)), "tab.move", "tab_id");
    }
    await this.reload();
    return { version: this.spaces.version };
  }

  private async arrangeSpace(space: SharedSpace, before: SharedSpace[]): Promise<void> {
    const old = before.find(({ id }) => id === space.id);
    const oldTabs = before.flatMap(({ tabs }) => tabs);
    let own = old ? this.book.ownId(space.id) : null;
    if (old && typeof space.name === "string" && space.name !== old.name) await this.conn.request("workspace.rename", { workspace_id: own, label: space.name });
    for (const tab of Array.isArray(space.tabs) ? space.tabs : []) {
      const was = oldTabs.find(({ id }) => id === tab.id);
      if (was) {
        if (typeof tab.name === "string" && tab.name !== was.name) {
          await this.conn.request("tab.rename", { tab_id: this.book.ownId(tab.id), label: tab.name });
          await this.reload();
        }
        if (old?.tabs.some(({ id }) => id === tab.id)) continue;
      }
      own = (await this.placeTab(tab, space, own, was !== undefined)) ?? own;
    }
  }

  private async placeTab(tab: SharedTab, space: SharedSpace, own: string | null, known: boolean): Promise<string | null> {
    const [pane, ...others] = terminalsIn(tab.root).flatMap((address) => this.store.pane(this.book.paneOf(address)) ?? []);
    if (!pane) return null;
    const from = this.store.tab(pane.tab_id)!;
    const takesAll = from.pane_count <= 1 + others.length;
    const named = from.label !== String(this.store.tabsOf(from.workspace_id).indexOf(from) + 1);
    const alone = takesAll && this.store.tabsOf(pane.workspace_id).length === 1;
    const stays = takesAll && (own === pane.workspace_id || (own === null && alone));
    let now = pane;
    if (stays) {
      if (own === null && space.name) await this.conn.request("workspace.rename", { workspace_id: pane.workspace_id, label: space.name });
      if (tab.name && tab.name !== from.label && !known) await this.conn.request("tab.rename", { tab_id: pane.tab_id, label: tab.name });
    } else {
      const label = known ? (named ? from.label : null) : tab.name || null;
      const destination = own === null ? { type: "new_workspace", label: space.name || null, tab_label: label } : { type: "new_tab", workspace_id: own, label };
      const { move_result: moved } = (await this.conn.request("pane.move", { pane_id: pane.pane_id, destination, focus: false })) as unknown as { move_result: { pane: PaneInfo } };
      now = moved.pane;
      const split = (tab.root as { type?: string }).type === "column" ? "down" : "right";
      for (const other of others) await this.conn.request("pane.move", { pane_id: other.pane_id, destination: { type: "tab", tab_id: now.tab_id, split }, focus: false });
    }
    if (own === null) this.book.name(now.workspace_id, space.id);
    if (tab.id) this.book.name(now.tab_id, tab.id);
    await this.reload();
    return now.workspace_id;
  }

  private async reorder(shown: string[], wanted: string[], method: string, key: string): Promise<void> {
    const all = [...shown];
    const next = [...new Set(wanted.toReversed())].toReversed().filter((id) => all.includes(id));
    const now = all.filter((id) => next.includes(id));
    if (same(now, next)) return;
    for (const [at, id] of next.entries()) {
      const target = at === 0 ? all.indexOf(now[0]!) : all.indexOf(next[at - 1]!) + 1;
      const from = all.indexOf(id);
      if (from === target) continue;
      await this.conn.request(method, { [key]: id, insert_index: target });
      all.splice(from, 1);
      all.splice(from < target ? target - 1 : target, 0, id);
    }
  }
}

function keyNamed(name: string): ReturnType<typeof press> {
  const parts = name.toLowerCase().split("+");
  const key = parts.pop() || "+";
  const mods = { ctrl: parts.includes("ctrl"), alt: parts.includes("alt"), shift: parts.includes("shift") };
  const plain = { escape: "esc", return: "enter", space: " " }[key] ?? key;
  return press(plain, mods, plain.length === 1 && !mods.ctrl && !mods.alt ? name.slice(-1) : "");
}
