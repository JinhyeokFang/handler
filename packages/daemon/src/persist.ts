import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { AGENT_SOURCE, agentSource, paneId as makePaneId, tabId as makeTabId, type AgentUiLimit, type LayoutNode, type PaneKind, type PluginPaneInfo, type TeamSettings } from "@handler/shared";
import { processTable } from "./os.js";
import {
  type AgentChatState,
  SessionState,
  unavailableDirectoryError,
  isDirectory,
  leafPaneIds,
  newTerminalId,
  sideConsoleKey,
  type AgentResumeRef,
  type AgentRunState,
  type AgentSessionRef,
  type PaneState,
  type SideState,
  type TabState,
  type WorkspaceState,
} from "./state.js";

const execFileAsync = promisify(execFile);

export const SNAPSHOT_VERSION = 3;
export const SNAPSHOT_INTERVAL_MS = 15 * 60 * 1000;
export const SNAPSHOT_LIMIT = 48;
export const BACKUP_LIMIT = 3;

export type LayoutSnapshot = { Pane: number } | { Split: { direction: "Horizontal" | "Vertical"; ratio: number; first: LayoutSnapshot; second: LayoutSnapshot } };

export interface PaneSnapshot {
  cwd: string;
  label?: string;
  agent_name?: string;
  managed_agent_kind?: string;
  agent_session?: AgentSessionRef;
  agent_resume?: AgentResumeRef;
  handler_agent_run?: AgentRunState;
  handler_agent_limit?: AgentUiLimit;
  handler_agent_chat?: AgentChatState;
  handler_agent_unseen?: boolean;
  launch_argv?: string[];
  handler_plugin?: PluginPaneInfo;
  handler_kind?: "agent";
  handler_parent?: string;
  handler_side_of?: string;
}

export interface TabSnapshot {
  custom_name: string | null;
  layout: LayoutSnapshot;
  panes: Record<string, PaneSnapshot>;
  zoomed: boolean;
  focused: number | null;
  root_pane: number | null;
  handler_side?: { view: string; ratio: number; folder: string | null; console?: { number: number; cwd: string } };
}

export interface WorkspaceSnapshot {
  id: string | null;
  custom_name: string | null;
  identity_cwd: string;
  worktree_space?: unknown;
  public_pane_numbers: Record<string, number>;
  next_public_pane_number: number;
  public_tab_numbers: number[];
  next_public_tab_number: number;
  tabs: TabSnapshot[];
  active_tab: number;
  handler_kind?: string;
  handler_settings?: TeamSettings;
}

export interface SessionSnapshot {
  version: number;
  workspaces: WorkspaceSnapshot[];
  active: number | null;
  selected: number;
  sidebar_width: number | null;
  sidebar_section_split: number | null;
  collapsed_space_keys: string[];
  handler_sidebar_collapsed?: boolean | null;
}

export interface PaneHistorySnapshot {
  ansi: string;
  lines: number;
}

export interface SessionHistorySnapshot {
  version: number;
  layout_fingerprint?: string;
  workspaces: { tabs: { panes: Record<string, PaneHistorySnapshot> }[] }[];
}

export type LoadStatus = "ok" | "missing" | "read_error" | "parse_error" | "unsupported_version";

export interface LoadResult {
  status: LoadStatus;
  snapshot: SessionSnapshot | null;
  error?: string;
}

export interface RestoredSession {
  state: SessionState;
  history: Map<string, string>;
}

function captureNode(node: LayoutNode, raw: Map<string, number>): LayoutSnapshot {
  if (node.type === "pane") return { Pane: raw.get(node.pane_id ?? "")! };
  return {
    Split: {
      direction: node.direction === "right" ? "Horizontal" : "Vertical",
      ratio: node.ratio,
      first: captureNode(node.first, raw),
      second: captureNode(node.second, raw),
    },
  };
}

function capturePane(pane: PaneState): PaneSnapshot {
  const snapshot: PaneSnapshot = { cwd: pane.cwd };
  if (pane.label) snapshot.label = pane.label;
  if (pane.agentName) snapshot.agent_name = pane.agentName;
  if (pane.managedAgentKind) snapshot.managed_agent_kind = pane.managedAgentKind;
  if (pane.agentSession) snapshot.agent_session = pane.agentSession;
  if (pane.agentResume) snapshot.agent_resume = pane.agentResume;
  if (pane.agentRun) snapshot.handler_agent_run = pane.agentRun;
  if (pane.agentLimit) snapshot.handler_agent_limit = pane.agentLimit;
  if (pane.agentChat) snapshot.handler_agent_chat = pane.agentChat;
  if (pane.agentUnseen) snapshot.handler_agent_unseen = true;
  if (pane.launchArgv) snapshot.launch_argv = pane.launchArgv;
  if (pane.plugin) snapshot.handler_plugin = pane.plugin;
  if (pane.kind === "agent") snapshot.handler_kind = "agent";
  if (pane.parentPaneId) snapshot.handler_parent = pane.parentPaneId;
  if (pane.sideOf) snapshot.handler_side_of = pane.sideOf;
  return snapshot;
}

function publicNumber(id: string): number {
  const colon = id.lastIndexOf(":");
  const encoded = id.slice(colon + 2);
  let decoded = 0;
  for (const ch of encoded) decoded = decoded * 32 + "123456789ABCDEFGHJKMNPQRSTVWXYZ0".indexOf(ch) + 1;
  return decoded;
}

function captureSide(state: SessionState, side: SideState): NonNullable<TabSnapshot["handler_side"]> {
  const shell = side.consolePaneId ? state.panes.get(side.consolePaneId) : undefined;
  return { view: side.view, ratio: side.ratio, folder: side.folder, ...(shell ? { console: { number: publicNumber(shell.id), cwd: shell.cwd } } : {}) };
}

export function captureSession(state: SessionState): { snapshot: SessionSnapshot; rawIds: Map<string, number> } {
  const rawIds = new Map<string, number>();
  let nextRaw = 1;
  for (const workspace of state.workspaces) {
    for (const tab of workspace.tabs) for (const id of leafPaneIds(tab.root)) rawIds.set(id, nextRaw++);
  }
  const workspaces = state.workspaces.map((workspace): WorkspaceSnapshot => {
    const tabs = workspace.tabs.map((tab): TabSnapshot => {
      const panes: Record<string, PaneSnapshot> = {};
      for (const id of leafPaneIds(tab.root)) {
        const pane = state.panes.get(id);
        if (pane) panes[String(rawIds.get(id))] = capturePane(pane);
      }
      return {
        custom_name: tab.customName,
        layout: captureNode(tab.root, rawIds),
        panes,
        zoomed: tab.zoomed,
        focused: rawIds.get(tab.focusedPaneId) ?? null,
        root_pane: rawIds.get(tab.rootPaneId) ?? null,
        ...(tab.side ? { handler_side: captureSide(state, tab.side) } : {}),
      };
    });
    const firstRoot = workspace.tabs[0] ? state.panes.get(workspace.tabs[0].rootPaneId) : undefined;
    const publicPaneNumbers: Record<string, number> = {};
    for (const tab of workspace.tabs) {
      for (const id of leafPaneIds(tab.root)) publicPaneNumbers[String(rawIds.get(id))] = publicNumber(id);
    }
    return {
      id: workspace.id,
      custom_name: workspace.customName,
      identity_cwd: firstRoot?.cwd ?? workspace.identityCwd,
      public_pane_numbers: publicPaneNumbers,
      next_public_pane_number: workspace.nextPaneNumber,
      public_tab_numbers: workspace.tabs.map((t) => t.number),
      next_public_tab_number: workspace.nextTabNumber,
      tabs,
      active_tab: Math.max(0, workspace.tabs.findIndex((t) => t.id === workspace.activeTabId)),
      ...(workspace.kind === "team" ? {} : { handler_kind: workspace.kind }),
      ...(Object.keys(workspace.settings).length > 0 ? { handler_settings: workspace.settings } : {}),
    };
  });
  const active = state.workspaces.findIndex((w) => w.id === state.focusedWorkspaceId);
  const selected = state.workspaces.findIndex((w) => w.id === (state.selectedWorkspaceId ?? state.focusedWorkspaceId));
  return {
    snapshot: {
      version: SNAPSHOT_VERSION,
      workspaces,
      active: active >= 0 ? active : null,
      selected: Math.max(0, selected),
      sidebar_width: state.sidebar.sidebarWidth,
      sidebar_section_split: state.sidebar.sidebarSectionSplit,
      collapsed_space_keys: [...state.sidebar.collapsedSpaceKeys].sort(),
      ...(state.sidebar.sidebarCollapsed !== null ? { handler_sidebar_collapsed: state.sidebar.sidebarCollapsed } : {}),
    },
    rawIds,
  };
}

function isClaudeSession(saved: PaneSnapshot): boolean {
  const session = saved.agent_session;
  if (session && session.agent === "claude" && session.kind === "id" && agentSource(session.source) === `${AGENT_SOURCE}claude`) return true;
  const resume = saved.agent_resume;
  return Boolean(resume && resume.agent === "claude" && resume.argv[0] === "claude");
}

export function restoredKind(saved: PaneSnapshot | undefined): PaneKind {
  if (!saved) return "terminal";
  if (saved.handler_plugin && !saved.launch_argv) return "plugin";
  if (saved.handler_kind === "agent" || isClaudeSession(saved)) return "agent";
  return "terminal";
}

function restoreNode(snapshot: LayoutSnapshot, ids: Map<number, string>): LayoutNode {
  if ("Pane" in snapshot) return { type: "pane", pane_id: ids.get(snapshot.Pane)! };
  return {
    type: "split",
    direction: snapshot.Split.direction === "Horizontal" ? "right" : "down",
    ratio: snapshot.Split.ratio,
    first: restoreNode(snapshot.Split.first, ids),
    second: restoreNode(snapshot.Split.second, ids),
  };
}

function snapshotPaneIds(snapshot: LayoutSnapshot): number[] {
  if ("Pane" in snapshot) return [snapshot.Pane];
  return [...snapshotPaneIds(snapshot.Split.first), ...snapshotPaneIds(snapshot.Split.second)];
}

export function restoreSession(snapshot: SessionSnapshot, history: SessionHistorySnapshot | null): RestoredSession {
  const state = new SessionState();
  const historyByPane = new Map<string, string>();
  const historyMatches = history !== null && history.layout_fingerprint !== undefined && history.layout_fingerprint === layoutFingerprint(snapshot);
  const workspaceIdsUsed = new Set<string>();
  for (const [wsIndex, wsSnap] of snapshot.workspaces.entries()) {
    let workspaceId = wsSnap.id ?? null;
    if (!workspaceId || workspaceIdsUsed.has(workspaceId)) {
      state.reserveWorkspaceIds();
      workspaceId = `w${encode(state.nextWorkspaceCounter++)}`;
    }
    workspaceIdsUsed.add(workspaceId);
    const publicNumbers = Object.values(wsSnap.public_pane_numbers ?? {});
    let nextPaneNumber = Math.max(publicNumbers.length ? Math.max(...publicNumbers) + 1 : 1, wsSnap.next_public_pane_number ?? 0);
    const tabNumbers = wsSnap.public_tab_numbers ?? [];
    let nextTabNumber = Math.max(tabNumbers.length ? Math.max(...tabNumbers) + 1 : 1, wsSnap.next_public_tab_number ?? 0);
    const workspace: WorkspaceState = {
      id: workspaceId,
      kind: wsSnap.handler_kind ?? "team",
      customName: wsSnap.custom_name ?? null,
      identityCwd: wsSnap.identity_cwd,
      tabs: [],
      activeTabId: "",
      nextPaneNumber,
      nextTabNumber,
      settings: wsSnap.handler_settings ?? {},
    };
    for (const [tabIndex, tabSnap] of wsSnap.tabs.entries()) {
      const tabNumber = tabNumbers[tabIndex] ?? tabIndex + 1;
      nextTabNumber = Math.max(nextTabNumber, tabNumber + 1);
      const tabId = makeTabId(workspaceId, tabNumber);
      const ids = new Map<number, string>();
      for (const raw of snapshotPaneIds(tabSnap.layout)) {
        let number = wsSnap.public_pane_numbers?.[String(raw)];
        if (number === undefined) number = nextPaneNumber++;
        nextPaneNumber = Math.max(nextPaneNumber, number + 1);
        const id = makePaneId(workspaceId, number);
        ids.set(raw, id);
        const saved = tabSnap.panes[String(raw)];
        const cwd = saved?.cwd ?? process.cwd();
        state.panes.set(id, {
          id,
          workspaceId,
          tabId,
          kind: restoredKind(saved),
          terminalId: newTerminalId(),
          cwd,
          label: saved?.label ?? null,
          agentName: saved?.agent_name ?? null,
          managedAgentKind: saved?.managed_agent_kind ?? null,
          agentSession: saved?.agent_session ?? null,
          agentResume: saved?.agent_resume ?? null,
          agentRun: saved?.handler_agent_run ?? null,
          agentLimit: saved?.handler_agent_limit ?? null,
          agentChat: saved?.handler_agent_chat ?? null,
          agentUnseen: saved?.handler_agent_unseen === true,
          launchArgv: saved?.launch_argv ?? null,
          restoreError: isDirectory(cwd) ? null : unavailableDirectoryError(),
          plugin: saved?.handler_plugin ?? null,
          popupId: null,
          parentPaneId: saved?.handler_parent ?? null,
          ...(saved?.handler_side_of ? { sideOf: saved.handler_side_of } : {}),
        });
        const paneHistory = historyMatches ? history.workspaces[wsIndex]?.tabs[tabIndex]?.panes[String(raw)] : undefined;
        if (paneHistory) historyByPane.set(id, paneHistory.ansi);
      }
      const root = restoreNode(tabSnap.layout, ids);
      const leaves = leafPaneIds(root);
      const tab: TabState = {
        id: tabId,
        workspaceId,
        number: tabNumber,
        customName: tabSnap.custom_name ?? null,
        root,
        focusedPaneId: ids.get(tabSnap.focused ?? -1) ?? leaves[0]!,
        rootPaneId: ids.get(tabSnap.root_pane ?? -1) ?? leaves[0]!,
        zoomed: tabSnap.zoomed ?? false,
      };
      const side = tabSnap.handler_side;
      if (side) {
        tab.side = { view: side.view === "code" ? "folder" : side.view, ratio: side.ratio, folder: side.folder, consolePaneId: null };
        if (side.console && isDirectory(side.console.cwd)) {
          const id = makePaneId(workspaceId, side.console.number);
          nextPaneNumber = Math.max(nextPaneNumber, side.console.number + 1);
          tab.side.consolePaneId = id;
          state.panes.set(id, {
            id,
            workspaceId,
            tabId,
            kind: "terminal",
            terminalId: newTerminalId(),
            cwd: side.console.cwd,
            label: null,
            agentName: null,
            managedAgentKind: null,
            agentSession: null,
            agentResume: null,
            agentRun: null,
            agentLimit: null,
            agentChat: null,
            launchArgv: null,
            restoreError: null,
            plugin: null,
            popupId: sideConsoleKey(tabId),
          });
        }
      }
      workspace.tabs.push(tab);
    }
    if (workspace.tabs.length === 0) continue;
    workspace.nextPaneNumber = nextPaneNumber;
    workspace.nextTabNumber = nextTabNumber;
    workspace.activeTabId = workspace.tabs[Math.min(wsSnap.active_tab ?? 0, workspace.tabs.length - 1)]!.id;
    state.workspaces.push(workspace);
  }
  state.reserveWorkspaceIds();
  const active = snapshot.active;
  state.focusedWorkspaceId = active !== null && active !== undefined ? (snapshot.workspaces[active]?.id ?? state.workspaces[0]?.id ?? null) : null;
  if (state.focusedWorkspaceId && !state.workspaces.some((w) => w.id === state.focusedWorkspaceId)) state.focusedWorkspaceId = state.workspaces[0]?.id ?? null;
  state.selectedWorkspaceId = snapshot.workspaces[snapshot.selected ?? 0]?.id ?? state.focusedWorkspaceId;
  state.sidebar = {
    sidebarCollapsed: snapshot.handler_sidebar_collapsed ?? null,
    sidebarWidth: snapshot.sidebar_width ?? null,
    sidebarSectionSplit: snapshot.sidebar_section_split ?? null,
    collapsedSpaceKeys: snapshot.collapsed_space_keys ?? [],
  };
  return { state, history: historyByPane };
}

function encode(value: number): string {
  const alphabet = "123456789ABCDEFGHJKMNPQRSTVWXYZ0";
  const out: string[] = [];
  let rest = value;
  while (rest > 0) {
    out.push(alphabet[(rest - 1) % 32]!);
    rest = Math.floor((rest - 1) / 32);
  }
  return out.reverse().join("");
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) sorted[key] = canonical((value as Record<string, unknown>)[key]);
    return sorted;
  }
  return value;
}

export function layoutFingerprint(snapshot: SessionSnapshot): string {
  const normalized = parseSnapshot(JSON.stringify(snapshot));
  const value = { ...normalized, collapsed_space_keys: [...(normalized.collapsed_space_keys ?? [])].sort() };
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

export function parseSnapshot(content: string): SessionSnapshot {
  const raw = JSON.parse(content) as Omit<Partial<SessionSnapshot>, "workspaces"> & { workspaces?: unknown[] };
  if (typeof raw !== "object" || raw === null) throw new Error("session file is not an object");
  const version = typeof raw.version === "number" ? raw.version : 0;
  if (version > SNAPSHOT_VERSION) throw new Error(`snapshot version ${version} is newer than supported ${SNAPSHOT_VERSION}`);
  const workspaces = (raw.workspaces ?? []).map((ws) => migrateWorkspace(ws as Record<string, unknown>));
  return {
    version,
    workspaces,
    active: raw.active ?? null,
    selected: raw.selected ?? 0,
    sidebar_width: raw.sidebar_width ?? null,
    sidebar_section_split: raw.sidebar_section_split ?? null,
    collapsed_space_keys: raw.collapsed_space_keys ?? [],
    handler_sidebar_collapsed: raw.handler_sidebar_collapsed ?? null,
  };
}

function migrateWorkspace(raw: Record<string, unknown>): WorkspaceSnapshot {
  if ("identity_cwd" in raw) {
    if (!Array.isArray(raw.tabs)) throw new Error("workspace snapshot has no tabs");
    return raw as unknown as WorkspaceSnapshot;
  }
  if ("layout" in raw) {
    const panes = raw.panes as Record<string, PaneSnapshot>;
    const layout = raw.layout as LayoutSnapshot;
    const rootRaw = (raw.root_pane as number | undefined) ?? snapshotPaneIds(layout)[0];
    const identity = panes[String(rootRaw)]?.cwd ?? Object.values(panes)[0]?.cwd ?? process.cwd();
    return {
      id: null,
      custom_name: (raw.custom_name as string | null) ?? null,
      identity_cwd: identity,
      public_pane_numbers: {},
      next_public_pane_number: 0,
      public_tab_numbers: [],
      next_public_tab_number: 0,
      tabs: [
        {
          custom_name: null,
          layout,
          panes,
          zoomed: Boolean(raw.zoomed),
          focused: (raw.focused as number | null) ?? null,
          root_pane: (raw.root_pane as number | null) ?? null,
        },
      ],
      active_tab: 0,
    };
  }
  throw new Error("workspace snapshot is neither current nor legacy format");
}

export async function loadSession(path: string): Promise<LoadResult> {
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? { status: "missing", snapshot: null } : { status: "read_error", snapshot: null, error: (err as Error).message };
  }
  try {
    return { status: "ok", snapshot: parseSnapshot(content) };
  } catch (err) {
    let version: number | null = null;
    try {
      const header = JSON.parse(content) as { version?: unknown };
      if (typeof header.version === "number") version = header.version;
    } catch {
      version = null;
    }
    const status: LoadStatus = version !== null && version > SNAPSHOT_VERSION ? "unsupported_version" : "parse_error";
    return { status, snapshot: null, error: (err as Error).message };
  }
}

export async function loadHistory(path: string): Promise<SessionHistorySnapshot | null> {
  try {
    const history = JSON.parse(await readFile(path, "utf8")) as SessionHistorySnapshot;
    return typeof history.version === "number" && history.version <= SNAPSHOT_VERSION ? history : null;
  } catch {
    return null;
  }
}

function recoveryTimestamp(name: string): bigint | null {
  const match = /^session-(\d{39})-(\d+)-(\d+)\.json$/.exec(name);
  return match ? BigInt(match[1]!) : null;
}

function recoveryFiles(directory: string): { timestamp: bigint; path: string }[] {
  if (!existsSync(directory)) return [];
  const files: { timestamp: bigint; path: string }[] = [];
  for (const name of readdirSync(directory)) {
    const timestamp = recoveryTimestamp(name);
    const path = join(directory, name);
    if (timestamp !== null && statSync(path).isFile()) files.push({ timestamp, path });
  }
  return files.sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0));
}

function nowNanos(): bigint {
  return BigInt(Date.now()) * 1_000_000n + (process.hrtime.bigint() % 1_000_000n);
}

async function preserveExistingIn(path: string, directoryName: string, keep: number): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) throw new Error("session path is not a regular file");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  const directory = join(dirname(path), directoryName);
  await mkdir(directory, { recursive: true });
  const older = recoveryFiles(directory);
  const now = nowNanos();
  const last = older[older.length - 1];
  const timestamp = last && last.timestamp + 1n > now ? last.timestamp + 1n : now;
  for (let sequence = 0; sequence < 128; sequence++) {
    const backup = join(directory, `session-${timestamp.toString().padStart(39, "0")}-${process.pid}-${sequence}.json`);
    if (existsSync(backup)) continue;
    const pending = backup.replace(/\.json$/, ".pending");
    await copyFile(path, pending);
    await rename(pending, backup);
    let remaining = Math.max(0, older.length - Math.max(0, keep - 1));
    for (const file of older) {
      if (remaining === 0) break;
      await rm(file.path, { force: true });
      remaining -= 1;
    }
    return true;
  }
  throw new Error("could not allocate session recovery copy");
}

async function preserveSnapshotHistory(path: string): Promise<void> {
  const directory = join(dirname(path), "session-snapshots");
  const existing = recoveryFiles(directory);
  const latest = existing[existing.length - 1];
  if (latest && Date.now() - statSync(latest.path).mtimeMs < SNAPSHOT_INTERVAL_MS) return;
  let snapshot: SessionSnapshot;
  try {
    snapshot = parseSnapshot(await readFile(path, "utf8"));
  } catch {
    return;
  }
  if (snapshot.workspaces.length === 0) return;
  if (latest) {
    try {
      const previous = parseSnapshot(await readFile(latest.path, "utf8"));
      if (layoutFingerprint(previous) === layoutFingerprint(snapshot)) return;
    } catch {
      void 0;
    }
  }
  await preserveExistingIn(path, "session-snapshots", SNAPSHOT_LIMIT);
}

async function writeAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, content, { encoding: "utf8", mode: 0o600 });
  await rename(temp, path);
}

export class SessionWriter {
  private written: { text: string; at: number } | null = null;

  constructor(
    readonly path: string,
    private protectUnloaded: boolean,
  ) {}

  get historyPath(): string {
    return join(dirname(this.path), "session-history.json");
  }

  async save(snapshot: SessionSnapshot, history: SessionHistorySnapshot | null): Promise<void> {
    const text = `${JSON.stringify(snapshot, null, 2)}\n`;
    if (!history && this.written?.text === text && (await this.writtenAt()) === this.written.at) return;
    if (this.protectUnloaded && (await preserveExistingIn(this.path, "session-backups", BACKUP_LIMIT))) this.protectUnloaded = false;
    await preserveSnapshotHistory(this.path).catch(() => undefined);
    await writeAtomic(this.path, text);
    const at = await this.writtenAt();
    this.written = at === null || history ? null : { text, at };
    this.protectUnloaded = false;
    await preserveSnapshotHistory(this.path).catch(() => undefined);
    if (history) await writeAtomic(this.historyPath, JSON.stringify(history));
    else await rm(this.historyPath, { force: true });
  }

  private async writtenAt(): Promise<number | null> {
    return stat(this.path).then(
      ({ mtimeMs }) => mtimeMs,
      () => null,
    );
  }
}

function parseLsof(stdout: string, into: Map<number, string>): void {
  let pid: number | null = null;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== null) into.set(pid, line.slice(1));
  }
}

const LSOF_TIMEOUT_MS = 10_000;

export async function processCwds(pids: number[]): Promise<Map<number, string>> {
  if (processTable) return processTable.cwds(pids);
  const result = new Map<number, string>();
  if (pids.length === 0) return result;
  try {
    const { stdout } = await execFileAsync("lsof", ["-a", "-d", "cwd", "-Fpn", "-p", pids.join(",")], { timeout: LSOF_TIMEOUT_MS });
    parseLsof(stdout, result);
  } catch (err) {
    parseLsof((err as { stdout?: string }).stdout ?? "", result);
  }
  return result;
}

export interface PersistedTerminal {
  readonly pid: number;
  readonly exited: boolean;
  readonly reportedCwd?: string | null;
  historyAnsi(): string | null;
}

export interface SessionStoreHost {
  readonly state: SessionState;
  readonly terminals: ReadonlyMap<string, PersistedTerminal>;
  paneCwdChanged(paneId: string): void;
}

export interface SessionStoreOptions {
  paneHistory: () => boolean;
  debounceMs?: number;
}

export class SessionStore {
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<void> = Promise.resolve();
  private dirty = false;
  private checkpointPending = false;

  constructor(
    private readonly host: SessionStoreHost,
    private readonly writer: SessionWriter,
    private readonly options: SessionStoreOptions,
  ) {}

  schedule(): void {
    this.dirty = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.saveNow(false);
    }, this.options.debounceMs ?? 500);
  }

  scheduleAutomatic(): void {
    if (!this.holdsCheckpoint()) this.schedule();
  }

  checkpointPaneExit(): void {
    if (this.holdsCheckpoint()) return;
    this.cancelTimer();
    const captured = this.capture();
    this.checkpointPending = true;
    this.dirty = false;
    this.enqueue(() => this.writer.save(captured.snapshot, captured.history));
  }

  finishPaneExit(): void {
    if (!this.checkpointPending) return;
    this.dirty = false;
    this.cancelTimer();
  }

  private holdsCheckpoint(): boolean {
    return this.checkpointPending && !this.dirty;
  }

  private cancelTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private enqueue(save: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(save).catch((err: Error) => console.error(`session save failed: ${err.message}`));
    return this.chain;
  }

  private capture(): { snapshot: SessionSnapshot; history: SessionHistorySnapshot | null } {
    const { snapshot, rawIds } = captureSession(this.host.state);
    return { snapshot, history: this.options.paneHistory() ? this.captureHistory(snapshot, rawIds) : null };
  }

  applyCwds(cwds: Map<number, string>): boolean {
    let changed = false;
    for (const [id, terminal] of this.host.terminals) {
      const pane = this.host.state.panes.get(id);
      const cwd = terminal.reportedCwd ?? cwds.get(terminal.pid);
      if (!pane || terminal.exited || cwd === undefined || pane.cwd === cwd) continue;
      pane.cwd = cwd;
      changed = true;
      this.host.paneCwdChanged(pane.id);
    }
    return changed;
  }

  private async refreshCwds(): Promise<void> {
    this.applyCwds(await processCwds([...this.host.terminals.values()].filter((terminal) => !terminal.exited).map((terminal) => terminal.pid)));
  }

  saveNow(cwds = true): Promise<void> {
    this.cancelTimer();
    return this.enqueue(async () => {
      if (this.holdsCheckpoint()) return;
      if (cwds) await this.refreshCwds();
      if (this.holdsCheckpoint()) return;
      const { snapshot, history } = this.capture();
      this.checkpointPending = false;
      this.dirty = false;
      await this.writer.save(snapshot, history);
    });
  }

  private captureHistory(snapshot: SessionSnapshot, rawIds: Map<string, number>): SessionHistorySnapshot {
    return {
      version: SNAPSHOT_VERSION,
      layout_fingerprint: layoutFingerprint(snapshot),
      workspaces: this.host.state.workspaces.map((workspace) => ({
        tabs: workspace.tabs.map((tab) => {
          const panes: Record<string, PaneHistorySnapshot> = {};
          for (const id of leafPaneIds(tab.root)) {
            const ansi = this.host.terminals.get(id)?.historyAnsi() ?? null;
            if (ansi && ansi.trim().length > 0) panes[String(rawIds.get(id))] = { ansi, lines: ansi.split("\n").length };
          }
          return { panes };
        }),
      })),
    };
  }
}
