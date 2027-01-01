import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { createInterface } from "node:readline";
import { AGENT_UI_EVENTS, madePath, sessionDataDir, type EventEnvelope, type MadeBy, type MadePull, type MadeScreen, type PaneMade, type Pull } from "@handler/shared";
import type { Daemon } from "./daemon.js";
import { run } from "./ext/host.js";
import { namedServers } from "./local-names.js";
import { editedFile, filesIn, opensAsFile, portNamed, screensIn, textsIn, type NamedServer, type ScreenSeen } from "./made-reading.js";
import { blocksOf, outputOf, transcriptOf, type PullService } from "./pulls.js";
import { tabRole } from "./tab-roles.js";
import { webServers, type WebServer } from "./web-servers.js";
import type { PaneState } from "./state.js";

const DAY_MS = 86_400_000;
const KEEP_MS = 7 * DAY_MS;
const ROOT_MS = 2 * DAY_MS;
const CLOSED_PULL_MS = DAY_MS;
const FIRST_DELAY_MS = 8_000;
const ANNOUNCE_MS = 1_000;
const SAVE_MS = 3_000;
const WEB_MS = 5_000;
const BRANCH_MS = 15_000;
const CLOCK_MS = 2_000;
const OVERLAP_BYTES = 1_000_000;
const MOST_KEPT_FILES = 60;
const MOST_FILES = 30;
const BROWSES = /\bgoto\(|playwright/i;
const SKIPPED = [join(homedir(), ".claude"), sessionDataDir(), tmpdir(), "/tmp", "/private/tmp", "/private/var/folders", "/var/folders"].map((folder) => (folder.endsWith(sep) ? folder : folder + sep));

interface Seen {
  folder: string;
  path: string | null;
  at: number;
}

interface Kept {
  pane_id: string;
  workspace_id: string;
  parent_pane_id: string | null;
  tab: string;
  at: number;
  offset: number;
  files: Record<string, { at: number; told: boolean }>;
  roots: Record<string, number>;
  screens: Record<string, Seen>;
}

interface Call {
  name: string;
  input: Record<string, unknown>;
  at: number;
}

interface Message {
  type?: string;
  timestamp?: string;
}

interface Place {
  root: string | null;
  branch: string | null;
}

export class MadeService {
  private readonly kept = new Map<string, Kept>();
  private readonly calls = new Map<string, Call>();
  private readonly roots = new Map<string, Promise<string | null>>();
  private readonly branches = new Map<string, { at: number; name: Promise<string | null> }>();
  private web: { at: number; servers: Promise<WebServer[]> } = { at: 0, servers: Promise.resolve([]) };
  private readonly named = new Map<number, { at: number; servers: Promise<NamedServer[]> }>();
  private hearing: Promise<void> = Promise.resolve();
  private saving: Promise<void> = Promise.resolve();
  private announceTimer: NodeJS.Timeout | null = null;
  private saveTimer: NodeJS.Timeout | null = null;
  private scanTimer: NodeJS.Timeout | null = null;
  private shown = "";
  private closed = false;

  constructor(
    private readonly daemon: Daemon,
    private readonly pulls: PullService,
    private readonly path = madePath(),
  ) {}

  async start(): Promise<void> {
    await this.load();
    this.daemon.on("event", this.follow);
    this.scanTimer = setTimeout(() => void this.scanAll().catch((error: Error) => console.error(`made: ${error.message}`)), FIRST_DELAY_MS);
    this.scanTimer.unref();
  }

  close(): void {
    this.closed = true;
    this.daemon.off("event", this.follow);
    for (const timer of [this.announceTimer, this.saveTimer, this.scanTimer]) if (timer) clearTimeout(timer);
  }

  async list(): Promise<PaneMade[]> {
    const now = Date.now();
    const servers = await Promise.all((await this.serversSince(now - WEB_MS)).map(async (server) => ({ server, place: await this.placeOf(server.folder) })));
    const pulls = this.pulls.owned().filter(({ pull }) => pull.state === "open" || now - Date.parse(pull.merged_at ?? pull.updated_at) < CLOSED_PULL_MS);
    const panes = [...this.daemon.state.panes.values()].filter((pane) => !pane.popupId && pane.agentSession);
    const made = await Promise.all(
      panes.map(async (pane): Promise<PaneMade> => {
        const own = [...this.kept].filter(([session, kept]) => session === pane.agentSession!.value || kept.pane_id === pane.id).map(([, kept]) => kept);
        const helpers = [...this.kept].filter(([, kept]) => !own.includes(kept) && this.helps(kept, pane));
        const screens = servers.flatMap(({ server, place }): MadeScreen[] => {
          const mine = this.usesOf(own, server, place, now);
          const helper = mine ? null : helpers.find(([, kept]) => this.usesOf([kept], server, place, now));
          if (!mine && !helper) return [];
          const { path } = mine ?? this.usesOf([helper![1]], server, place, now)!;
          return [{ url: `http://localhost:${server.port}${path ?? ""}`, folder: folderName(server.folder, place.root), branch: place.branch, by: helper ? this.by(helper[1]) : null }];
        });
        const opened = pulls.flatMap(({ pull, owner }): MadePull[] => {
          if (pull.pane_id === pane.id) return [madePull(pull, null)];
          const helper = helpers.find(([session, kept]) => (pull.pane_id ? pull.pane_id === kept.pane_id : owner?.session_id === session || (!owner?.session_id && owner?.pane_id === kept.pane_id)));
          return helper ? [madePull(pull, this.by(helper[1]))] : [];
        });
        return { pane_id: pane.id, screens, pulls: opened, files: await this.filesOf(own, now) };
      }),
    );
    return made.filter(({ screens, pulls: opened, files }) => screens.length + opened.length + files.length > 0);
  }

  private helps(kept: Kept, pane: PaneState): boolean {
    if (kept.parent_pane_id === pane.id) return true;
    return kept.workspace_id === pane.workspaceId && tabRole(pane.workspaceId, kept.tab)?.rank === "member" && this.daemon.tabRole(this.daemon.state.tab(pane.tabId))?.rank === "lead";
  }

  private by({ pane_id, tab }: Kept): MadeBy {
    return { pane_id: this.daemon.state.panes.has(pane_id) ? pane_id : null, tab };
  }

  private usesOf(owners: Kept[], server: WebServer, { root }: Place, now: number): { path: string | null } | null {
    const seen = owners.flatMap((kept) => kept.screens[server.port] ?? []).filter((screen) => screen.folder === server.folder).sort((a, b) => b.at - a.at);
    if (seen.length > 0) return { path: seen[0]!.path };
    return root && owners.some((kept) => now - (kept.roots[root] ?? 0) < ROOT_MS) ? { path: null } : null;
  }

  private async filesOf(owners: Kept[], now: number): Promise<{ path: string; at: number }[]> {
    const newest = new Map<string, { at: number; told: boolean }>();
    for (const kept of owners) {
      for (const [path, { at, told }] of Object.entries(kept.files)) {
        const known = newest.get(path);
        if (now - at < KEEP_MS) newest.set(path, { at: Math.max(at, known?.at ?? 0), told: told || known?.told === true });
      }
    }
    const there = await Promise.all([...newest].map(async ([path, file]) => ((await stat(path).catch(() => null))?.isFile() ? [{ path, ...file }] : [])));
    return there
      .flat()
      .sort((a, b) => Number(b.told) - Number(a.told) || b.at - a.at)
      .slice(0, MOST_FILES)
      .map(({ path, at }) => ({ path, at }));
  }

  private readonly follow = ({ event, data }: EventEnvelope): void => {
    if (event === "pulls_changed" || event === "pane_closed" || event === "pane_created" || event === "pane_agent_status_changed") return this.announce();
    if (event !== AGENT_UI_EVENTS.message) return;
    const { pane_id: paneId, message } = data as { pane_id: string; message: Message };
    const pane = this.daemon.state.panes.get(paneId);
    const session = pane?.agentSession?.value;
    if (!pane || !session || (message.type !== "assistant" && message.type !== "user")) return;
    const at = Date.parse(message.timestamp ?? "") || Date.now();
    const kept = this.keptFor(session, pane);
    this.hearing = this.hearing
      .then(() => this.hear(kept, this.calls, message, at))
      .then((found) => {
        if (!found) return;
        this.announce();
        this.saveSoon();
      })
      .catch((error: Error) => console.error(`made: ${error.message}`));
  };

  private keptFor(session: string, pane: PaneState): Kept {
    const kept = this.kept.get(session) ?? { pane_id: pane.id, workspace_id: "", parent_pane_id: null, tab: "", at: Date.now(), offset: 0, files: {}, roots: {}, screens: {} };
    this.kept.set(session, kept);
    const { state } = this.daemon;
    return Object.assign(kept, { pane_id: pane.id, workspace_id: pane.workspaceId, parent_pane_id: pane.parentPaneId ?? null, tab: state.tabLabel(state.tab(pane.tabId)) });
  }

  private async hear(kept: Kept, calls: Map<string, Call>, message: Message, at: number): Promise<boolean> {
    let found = false;
    const note = (value: boolean) => (found = value || found);
    for (const block of blocksOf(message)) {
      if (message.type === "assistant") {
        if (block.type === "tool_use" && block.id) calls.set(block.id, { name: block.name ?? "", input: (block.input ?? {}) as Record<string, unknown>, at });
        else if (block.type === "text" && block.text) for (const path of filesIn(block.text)) if (kept.files[path] || (await this.isNew(path, at - DAY_MS, Infinity))) note(this.addFile(kept, path, at, true));
        continue;
      }
      const call = block.type === "tool_result" ? calls.get(block.tool_use_id!) : undefined;
      if (!call) continue;
      calls.delete(block.tool_use_id!);
      const edited = editedFile(call.name, call.input);
      if (edited) {
        if (block.is_error) continue;
        const root = await this.rootOf(dirname(edited));
        if (root) {
          kept.roots[root] = Math.max(at, kept.roots[root] ?? 0);
          found = true;
        }
        if (opensAsFile(edited) && (await this.isNew(edited, 0, Infinity))) note(this.addFile(kept, edited, at, false));
        continue;
      }
      const asked = textsIn(call.input);
      const visited = call.name !== "Bash" || BROWSES.test(asked) ? asked : "";
      const answered = outputOf(block.content);
      for (const path of filesIn(`${asked}\n${answered}`)) if (await this.isNew(path, call.at - CLOCK_MS, at + CLOCK_MS)) note(this.addFile(kept, path, at, false));
      note(await this.addScreens(kept, call.at, visited, answered, at));
    }
    if (found) kept.at = Math.max(kept.at, at);
    return found;
  }

  private addFile(kept: Kept, path: string, at: number, told: boolean): boolean {
    const known = kept.files[path];
    kept.files[path] = { at: Math.max(at, known?.at ?? 0), told: told || known?.told === true };
    const all = Object.entries(kept.files);
    if (all.length > MOST_KEPT_FILES) kept.files = Object.fromEntries(all.sort(([, a], [, b]) => b.at - a.at).slice(0, MOST_KEPT_FILES));
    return true;
  }

  private async addScreens(kept: Kept, from: number, visited: string, answered: string, at: number): Promise<boolean> {
    const asked = screensIn(visited);
    const shown = screensIn(answered);
    if (asked.length + shown.length === 0) return false;
    const servers = await this.serversSince(at);
    const [used, printed] = await Promise.all([this.behindNames(asked, servers), this.behindNames(shown, servers)]);
    let found = false;
    for (const server of servers) {
      const visits = used.filter(({ port }) => port === server.port);
      const visitedNow = visits.length > 0 && server.started_at <= at + CLOCK_MS;
      const startedNow = printed.some(({ port }) => port === server.port) && server.started_at >= from - CLOCK_MS && server.started_at <= at + CLOCK_MS;
      const known = kept.screens[server.port];
      if ((!visitedNow && !startedNow) || (known?.folder === server.folder && known.at > at)) continue;
      kept.screens[server.port] = { folder: server.folder, path: visits.at(-1)?.path ?? (known?.folder === server.folder ? known.path : null), at };
      found = true;
    }
    return found;
  }

  private behindNames(screens: ScreenSeen[], servers: WebServer[]): Promise<ScreenSeen[]> {
    return Promise.all(
      screens.map(async (screen) => {
        if (!screen.name || servers.some(({ port }) => port === screen.port)) return screen;
        return { ...screen, port: portNamed(screen.name, await this.namedAt(screen.port)) ?? screen.port };
      }),
    );
  }

  private namedAt(port: number): Promise<NamedServer[]> {
    const known = this.named.get(port);
    if (known && Date.now() - known.at < WEB_MS) return known.servers;
    const servers = namedServers(port);
    this.named.set(port, { at: Date.now(), servers });
    return servers;
  }

  private async isNew(path: string, from: number, to: number): Promise<boolean> {
    if (SKIPPED.some((folder) => path.startsWith(folder)) || path.includes("/node_modules/")) return false;
    const info = await stat(path).catch(() => null);
    if (!info?.isFile() || ![info.mtimeMs, info.birthtimeMs].some((time) => time >= from && time <= to)) return false;
    return (await run("git", ["-C", dirname(path), "ls-files", "--error-unmatch", "--", path], { timeoutMs: 5_000 })).code !== 0;
  }

  private rootOf(folder: string): Promise<string | null> {
    const known = this.roots.get(folder);
    if (known) return known;
    const root = run("git", ["-C", folder, "rev-parse", "--show-toplevel"], { timeoutMs: 5_000 }).then(({ code, stdout }) => (code === 0 ? stdout.trim() : null));
    this.roots.set(folder, root);
    return root;
  }

  private async placeOf(folder: string): Promise<Place> {
    const known = this.branches.get(folder);
    const fresh = known && Date.now() - known.at < BRANCH_MS ? known : { at: Date.now(), name: run("git", ["-C", folder, "branch", "--show-current"], { timeoutMs: 5_000 }).then(({ code, stdout }) => (code === 0 && stdout.trim()) || null) };
    this.branches.set(folder, fresh);
    const [root, branch] = await Promise.all([this.rootOf(folder), fresh.name]);
    return { root, branch };
  }

  private serversSince(at: number): Promise<WebServer[]> {
    if (this.web.at < at) this.web = { at: Date.now(), servers: webServers() };
    return this.web.servers;
  }

  private announce(): void {
    if (this.announceTimer || this.closed) return;
    this.announceTimer = setTimeout(() => {
      this.announceTimer = null;
      void this.list()
        .then((panes) => {
          const now = JSON.stringify(panes);
          if (now === this.shown || this.closed) return;
          this.shown = now;
          this.daemon.publish("made_changed", {});
        })
        .catch((error: Error) => console.error(`made: ${error.message}`));
    }, ANNOUNCE_MS);
    this.announceTimer.unref();
  }

  private async scanAll(): Promise<void> {
    for (const pane of [...this.daemon.state.panes.values()]) {
      const session = pane.agentSession?.value;
      if (!session || this.closed || !this.daemon.state.panes.has(pane.id)) continue;
      const kept = this.keptFor(session, pane);
      const path = await transcriptOf(session);
      if (path) await this.scan(path, kept);
    }
    this.announce();
    this.saveSoon();
  }

  private async scan(path: string, kept: Kept): Promise<void> {
    const { size } = await stat(path);
    const calls = new Map<string, Call>();
    for await (const line of createInterface({ input: createReadStream(path, { encoding: "utf8", start: Math.max(0, kept.offset - OVERLAP_BYTES) }), crlfDelay: Infinity })) {
      if (this.closed) return;
      if (!line.includes('"tool_use"') && !line.includes('"tool_result"') && !line.includes('"type":"text"')) continue;
      let entry: Message & { forkedFrom?: unknown };
      try {
        entry = JSON.parse(line) as typeof entry;
      } catch {
        continue;
      }
      const at = Date.parse(entry.timestamp ?? "");
      if (at && !entry.forkedFrom) await this.hear(kept, calls, entry, at);
    }
    kept.offset = size;
  }

  private async load(): Promise<void> {
    try {
      const { sessions } = JSON.parse(await readFile(this.path, "utf8")) as { sessions: Record<string, Kept> };
      for (const [session, kept] of Object.entries(sessions)) if (Date.now() - kept.at < KEEP_MS) this.kept.set(session, kept);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`made: ${(error as Error).message}`);
    }
  }

  private saveSoon(): void {
    if (this.saveTimer || this.closed) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, SAVE_MS);
    this.saveTimer.unref();
  }

  private save(): Promise<void> {
    const live = new Set([...this.daemon.state.panes.values()].map((pane) => pane.agentSession?.value));
    for (const [session, kept] of this.kept) if (!live.has(session) && Date.now() - kept.at >= KEEP_MS) this.kept.delete(session);
    const text = JSON.stringify({ sessions: Object.fromEntries(this.kept) });
    this.saving = this.saving
      .then(async () => {
        if (this.closed) return;
        const temp = `${this.path}.${process.pid}.tmp`;
        await mkdir(dirname(this.path), { recursive: true });
        await writeFile(temp, text, { mode: 0o600 });
        await rename(temp, this.path);
      })
      .catch((error: Error) => console.error(`made: ${error.message}`));
    return this.saving;
  }
}

function folderName(folder: string, root: string | null): string {
  return root && root !== folder ? `${basename(root)}/${basename(folder)}` : basename(folder);
}

function madePull({ url, repo, number, title, state, draft, conflict, checks, updated_at }: Pull, by: MadeBy | null): MadePull {
  return { url, repo, number, title, state, draft, conflict, checks, updated_at, by };
}

export function startMade(daemon: Daemon, pulls: PullService): MadeService {
  const service = new MadeService(daemon, pulls);
  daemon.registerMethods({ "made.list": async () => ({ type: "made_list", panes: await service.list() }) });
  void service.start().catch((error: Error) => console.error(`made: ${error.message}`));
  return service;
}
