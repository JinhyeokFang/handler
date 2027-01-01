import { createReadStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { AGENT_UI_EVENTS, pullsPath, type EventEnvelope, type Pull } from "@handler/shared";
import type { Daemon } from "./daemon.js";
import { run } from "./ext/host.js";
import { githubRepo, readPullCommand, touchesPull, type PullHead } from "./pull-commands.js";
import { pullsQuery, readAnswer, recordOf, type PullAnswer, type PullRecord } from "./pull-reading.js";
import type { PaneState } from "./state.js";
import { optStr, reqStr } from "./methods/params.js";

const DAY_MS = 86_400_000;
const KEEP_MS = 60 * DAY_MS;
const FIRST_DELAY_MS = 5_000;
const COMMAND_DELAY_MS = 3_000;
const BUSY_MS = 30_000;
const QUIET_MS = 180_000;
const NO_GH_MS = 600_000;
const ASK_TIMEOUT_MS = 30_000;
const DEPLOYS_START_WITHIN_MS = 600_000;
const DEPLOYS_BUSY_FOR_MS = 7_200_000;
const LOOK_FOR_HEAD_MS = DAY_MS;
const ASK_AT_ONCE = 30;
const NO_TOOL = 127;
const NO_LOGIN = 4;

export interface Owner {
  pane_id: string | null;
  session_id: string | null;
  at: number;
}

type OwnedHead = PullHead & Owner;

interface Kept {
  records: PullRecord[];
  urls: Record<string, Owner>;
  heads: OwnedHead[];
  links: Record<string, string[]>;
}

interface Block {
  type: string;
  id?: string;
  name?: string;
  input?: { command?: unknown };
  tool_use_id?: string;
  content?: unknown;
  text?: string;
  is_error?: boolean;
}

type Rest = "no_gh" | "failed";

export function blocksOf(message: unknown): Block[] {
  const content = (message as { message?: { content?: unknown } } | null)?.message?.content;
  return Array.isArray(content) ? (content as Block[]) : [];
}

export function outputOf(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.map((part: { text?: unknown }) => (typeof part?.text === "string" ? part.text : "")).join("\n") : "";
}

function pullCommandIn(block: Block): string | null {
  const command = block.type === "tool_use" && block.name === "Bash" ? block.input?.command : null;
  return typeof command === "string" && touchesPull(command) ? command : null;
}

function headKey({ repo, branch }: PullHead): string {
  return `${repo.toLowerCase()} ${branch}`;
}

async function headIn(dir: string): Promise<PullHead | null> {
  const [branch, remote] = await Promise.all([run("git", ["-C", dir, "symbolic-ref", "--short", "-q", "HEAD"]), run("git", ["-C", dir, "remote", "get-url", "origin"])]);
  const repo = remote.code === 0 ? githubRepo(remote.stdout) : null;
  return repo && branch.code === 0 ? { repo, branch: branch.stdout.trim() } : null;
}

export async function transcriptOf(sessionId: string): Promise<string | null> {
  const projects = join(homedir(), ".claude", "projects");
  const dirs = await readdir(projects).catch((): string[] => []);
  return dirs.map((dir) => join(projects, dir, `${sessionId}.jsonl`)).find((path) => existsSync(path)) ?? null;
}

function needsReading(record: PullRecord, now: number): boolean {
  if (record.state === "open") return true;
  if (record.state === "closed") return false;
  return record.deploys.some((deploy) => deploy.state === "running") || now - Date.parse(record.merged_at ?? record.updated_at) < DEPLOYS_START_WITHIN_MS;
}

function changesSoon(record: PullRecord, now: number): boolean {
  if (record.state === "open") return record.checks.state === "running";
  return needsReading(record, now) && now - Date.parse(record.merged_at ?? record.updated_at) < DEPLOYS_BUSY_FOR_MS;
}

export class PullService {
  private readonly records = new Map<string, PullRecord>();
  private readonly urls = new Map<string, Owner>();
  private readonly heads = new Map<string, OwnedHead>();
  private readonly links = new Map<string, string[]>();
  private readonly commands = new Map<string, string>();
  private folders = new Map<string, string[]>();
  private started = false;
  private closed = false;
  private timer: NodeJS.Timeout | null = null;
  private reading = false;
  private again = false;
  private shown = "[]";
  private lastFailure = "";
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private readonly daemon: Daemon,
    private readonly path = pullsPath(),
  ) {}

  async start(): Promise<void> {
    this.daemon.on("event", this.follow);
    await this.load();
    this.shown = JSON.stringify(this.list());
    this.schedule(FIRST_DELAY_MS);
  }

  close(): void {
    this.closed = true;
    this.daemon.off("event", this.follow);
    if (this.timer) clearTimeout(this.timer);
  }

  list(): Pull[] {
    const oldest = Date.now() - KEEP_MS;
    const bases = this.bases();
    return [...this.records.values()]
      .filter((record) => Date.parse(record.updated_at) >= oldest)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.url.localeCompare(b.url))
      .map((record) => {
        const pane = this.paneOf(record, bases);
        return { ...record, pane_id: pane?.id ?? null, workspace_id: pane?.workspaceId ?? null };
      });
  }

  owned(): { pull: Pull; owner: Owner | null }[] {
    const bases = this.bases();
    return this.list().map((pull) => ({ pull, owner: this.ownersOf(pull, bases)[0] ?? null }));
  }

  async find(url: string, owner: Owner): Promise<Pull | null> {
    if (!this.urls.has(url)) this.urls.set(url, owner);
    const answer = await this.ask([url], [], null);
    if (typeof answer !== "string") {
      this.keepNodes(answer);
      this.announce();
      this.schedule(COMMAND_DELAY_MS);
    }
    return this.list().find((pull) => pull.url === url) ?? null;
  }

  private bases(): Set<string> {
    return new Set([...this.records.values()].map(({ repo, base }) => headKey({ repo, branch: base })));
  }

  private ownersOf(record: PullRecord, bases: Set<string>): Owner[] {
    const key = headKey(record);
    return [this.urls.get(record.url), bases.has(key) ? undefined : this.heads.get(key)].filter((owner): owner is Owner => owner !== undefined).sort((a, b) => b.at - a.at);
  }

  private paneOf(record: PullRecord, bases: Set<string>): PaneState | null {
    const key = headKey(record);
    for (const owner of this.ownersOf(record, bases)) {
      const pane = this.livePane(owner);
      if (pane) return pane;
    }
    const inFolder = record.state === "open" && !bases.has(key) ? this.sharedPane(this.folders.get(key) ?? []) : null;
    return inFolder ?? this.sharedPane([...this.daemon.state.panes.values()].filter((pane) => this.links.get(pane.agentSession?.value ?? "")?.includes(record.url)).map((pane) => pane.id));
  }

  private livePane({ pane_id, session_id }: Owner): PaneState | null {
    const panes = this.daemon.state.panes;
    const running = session_id ? [...panes.values()].find((pane) => pane.agentSession?.value === session_id) : undefined;
    return running ?? (pane_id ? panes.get(pane_id) : undefined) ?? null;
  }

  private sharedPane(ids: string[]): PaneState | null {
    const panes = ids.flatMap((id) => this.daemon.state.panes.get(id) ?? []);
    return panes.length > 0 && panes.every((pane) => pane.workspaceId === panes[0]!.workspaceId) ? panes[0]! : null;
  }

  private readonly follow = ({ event, data }: EventEnvelope): void => {
    if (event === "pane_closed" || event === "pane_created") {
      if (this.started) setImmediate(() => this.announce());
      return;
    }
    if (event !== AGENT_UI_EVENTS.message) return;
    const { pane_id: paneId, message } = data as { pane_id: string; message: { type?: string } };
    if (message.type === "assistant") {
      for (const block of blocksOf(message)) {
        const command = pullCommandIn(block);
        if (command) this.commands.set(block.id!, command);
      }
    } else if (message.type === "user" && this.commands.size > 0) {
      for (const block of blocksOf(message)) {
        const command = block.type === "tool_result" ? this.commands.get(block.tool_use_id!) : undefined;
        if (command === undefined) continue;
        this.commands.delete(block.tool_use_id!);
        const pane = this.daemon.state.panes.get(paneId);
        if (pane) void this.ran(command, outputOf(block.content), pane.cwd, { pane_id: pane.id, session_id: pane.agentSession?.value ?? null, at: Date.now() }).then((found) => {
          if (!found) return;
          this.schedule(COMMAND_DELAY_MS);
          return this.save();
        }).catch((error: Error) => this.fail(error.message));
      }
    }
  };

  private async ran(command: string, output: string, cwd: string, owner: Owner): Promise<boolean> {
    const { urls, heads, dir } = readPullCommand(command, output, cwd);
    const pushed = dir ? await headIn(dir) : null;
    for (const url of urls) if ((this.urls.get(url)?.at ?? 0) <= owner.at) this.urls.set(url, owner);
    for (const head of pushed ? [...heads, pushed] : heads) {
      const key = headKey(head);
      if ((this.heads.get(key)?.at ?? 0) <= owner.at) this.heads.set(key, { ...head, ...owner });
    }
    return urls.length > 0 || heads.length > 0 || pushed !== null;
  }

  private schedule(delayMs: number): void {
    if (this.closed) return;
    if (this.reading) {
      this.again = true;
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), delayMs);
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    this.reading = true;
    this.again = false;
    let delay = QUIET_MS;
    try {
      await this.scanTranscripts();
      await this.readFolders();
      delay = await this.read();
      this.announce();
      await this.save();
    } catch (error) {
      this.fail((error as Error).message);
    } finally {
      this.reading = false;
      this.schedule(this.again ? COMMAND_DELAY_MS : delay);
    }
  }

  private async read(): Promise<number> {
    const now = Date.now();
    const known = new Set([...this.bases(), ...[...this.records.values()].map(headKey)]);
    const heads = [...this.heads.values()].filter((head) => now - head.at < LOOK_FOR_HEAD_MS && !known.has(headKey(head)));
    const wanted = new Set([...this.urls].filter(([url, owner]) => !this.records.has(url) && now - owner.at < KEEP_MS).map(([url]) => url));
    for (const record of this.records.values()) if (needsReading(record, now) && now - Date.parse(record.updated_at) < KEEP_MS) wanted.add(record.url);
    if (this.started && wanted.size === 0 && heads.length === 0) return QUIET_MS;
    const first = await this.ask([...wanted].slice(0, ASK_AT_ONCE), heads.slice(0, ASK_AT_ONCE), new Date(now - KEEP_MS).toISOString().slice(0, 10));
    if (typeof first === "string") return first === "no_gh" ? NO_GH_MS : QUIET_MS;
    this.keepNodes(first);
    const rest = [...new Set([...[...wanted].slice(ASK_AT_ONCE), ...first.open.filter((url) => !this.records.has(url))])];
    for (let at = 0; at < rest.length; at += ASK_AT_ONCE) {
      const answer = await this.ask(rest.slice(at, at + ASK_AT_ONCE), [], null);
      if (typeof answer === "string") return QUIET_MS;
      this.keepNodes(answer);
    }
    this.started = true;
    this.lastFailure = "";
    return [...this.records.values()].some((record) => changesSoon(record, now)) ? BUSY_MS : QUIET_MS;
  }

  private keepNodes({ nodes }: PullAnswer): void {
    for (const node of nodes) this.records.set(node.url, recordOf(node, this.records.get(node.url)));
  }

  private async ask(urls: string[], heads: PullHead[], openSince: string | null): Promise<PullAnswer | Rest> {
    const { code, stdout, stderr } = await run("gh", ["api", "graphql", "--hostname", "github.com", "-F", "query=@-"], { input: pullsQuery(urls, heads, openSince), timeoutMs: ASK_TIMEOUT_MS, env: { GH_PROMPT_DISABLED: "1" } });
    if (code === NO_TOOL || code === NO_LOGIN) return "no_gh";
    let data: Record<string, unknown> | null | undefined;
    try {
      data = (JSON.parse(stdout) as { data?: Record<string, unknown> | null }).data;
    } catch {
      data = null;
    }
    if (data) return readAnswer(data);
    this.fail(stderr.trim().split("\n")[0] || `gh exit ${code}`);
    return "failed";
  }

  private fail(message: string): void {
    if (message === this.lastFailure) return;
    this.lastFailure = message;
    console.log(`pulls: ${message}`);
  }

  private announce(): void {
    const now = JSON.stringify(this.list());
    if (now === this.shown) return;
    this.shown = now;
    this.daemon.publish("pulls_changed", {});
  }

  private async readFolders(): Promise<void> {
    const dirs = new Map<string, string[]>();
    for (const pane of this.daemon.state.panes.values()) {
      if (pane.kind !== "agent" && !pane.agentSession) continue;
      const dir = this.daemon.foregroundCwds.get(pane.id) ?? pane.cwd;
      dirs.set(dir, [...(dirs.get(dir) ?? []), pane.id]);
    }
    const folders = new Map<string, string[]>();
    await Promise.all([...dirs].map(async ([dir, panes]) => {
      const head = await headIn(dir);
      if (head) folders.set(headKey(head), [...(folders.get(headKey(head)) ?? []), ...panes]);
    }));
    this.folders = folders;
  }

  private async scanTranscripts(): Promise<void> {
    for (const pane of [...this.daemon.state.panes.values()]) {
      const sessionId = pane.agentSession?.value;
      if (!sessionId || this.links.has(sessionId) || this.closed) continue;
      const path = await transcriptOf(sessionId);
      if (path) this.links.set(sessionId, await this.scan(path, pane.cwd, { pane_id: pane.id, session_id: sessionId }));
    }
  }

  private async scan(path: string, cwd: string, owner: Omit<Owner, "at">): Promise<string[]> {
    const links = new Set<string>();
    const waiting = new Map<string, { command: string; cwd: string }>();
    for await (const line of createInterface({ input: createReadStream(path, "utf8"), crlfDelay: Infinity })) {
      const linked = line.includes('"type":"pr-link"');
      const called = !linked && line.includes('"tool_use"') && (line.includes("push") || line.includes("create"));
      const answered = !linked && waiting.size > 0 && line.includes('"tool_result"') && [...waiting.keys()].some((id) => line.includes(id));
      if (!linked && !called && !answered) continue;
      let entry: { type?: string; prUrl?: string; cwd?: string; timestamp?: string; forkedFrom?: unknown };
      try {
        entry = JSON.parse(line) as typeof entry;
      } catch {
        continue;
      }
      if (entry.type === "pr-link" && entry.prUrl) links.add(entry.prUrl);
      if (entry.forkedFrom) continue;
      for (const block of blocksOf(entry)) {
        const command = pullCommandIn(block);
        if (command) waiting.set(block.id!, { command, cwd: entry.cwd ?? cwd });
        const asked = block.type === "tool_result" ? waiting.get(block.tool_use_id!) : undefined;
        if (!asked) continue;
        waiting.delete(block.tool_use_id!);
        const { urls, heads } = readPullCommand(asked.command, outputOf(block.content), asked.cwd);
        const at = Date.parse(entry.timestamp ?? "") || 0;
        for (const url of urls) if ((this.urls.get(url)?.at ?? 0) < at) this.urls.set(url, { ...owner, at });
        for (const head of heads) if ((this.heads.get(headKey(head))?.at ?? 0) < at) this.heads.set(headKey(head), { ...head, ...owner, at });
      }
    }
    return [...links];
  }

  private async load(): Promise<void> {
    let kept: Kept;
    try {
      kept = JSON.parse(await readFile(this.path, "utf8")) as Kept;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`pulls: ${(error as Error).message}`);
      return;
    }
    const oldest = Date.now() - KEEP_MS;
    for (const record of kept.records) if (Date.parse(record.updated_at) >= oldest) this.records.set(record.url, record);
    for (const [url, owner] of Object.entries(kept.urls)) if (owner.at >= oldest && !this.urls.has(url)) this.urls.set(url, owner);
    for (const head of kept.heads) if (head.at >= oldest && !this.heads.has(headKey(head))) this.heads.set(headKey(head), head);
    for (const [session, urls] of Object.entries(kept.links)) this.links.set(session, urls);
  }

  private save(): Promise<void> {
    const live = new Set([...this.daemon.state.panes.values()].map((pane) => pane.agentSession?.value));
    for (const session of [...this.links.keys()]) if (!live.has(session)) this.links.delete(session);
    const kept: Kept = { records: [...this.records.values()], urls: Object.fromEntries(this.urls), heads: [...this.heads.values()], links: Object.fromEntries(this.links) };
    const text = JSON.stringify(kept);
    this.saving = this.saving.then(async () => {
      if (this.closed) return;
      const temp = `${this.path}.${process.pid}.tmp`;
      await mkdir(dirname(this.path), { recursive: true });
      await writeFile(temp, text, { mode: 0o600 });
      await rename(temp, this.path);
    });
    return this.saving;
  }
}

export function startPulls(daemon: Daemon): PullService {
  const service = new PullService(daemon);
  daemon.registerMethods({
    "pulls.list": () => ({ type: "pull_list", pulls: service.list() }),
    "pulls.find": async (params) => ({ type: "pull_found", pull: await service.find(reqStr(params, "url"), { pane_id: optStr(params, "pane_id"), session_id: optStr(params, "session_id"), at: Date.now() }) }),
  });
  void service.start().catch((error: Error) => console.error(`pulls: ${error.message}`));
  return service;
}
