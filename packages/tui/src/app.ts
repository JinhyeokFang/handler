import { agentDisplayName } from "@handler/shared/agent-names";
import { execFile, spawn } from "node:child_process";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { tr, type MessageKey } from "@handler/shared/i18n";
import { ClientConnection, configPath, DEFAULT_KEYS, ensureDaemon, loadConfig, os, sessionDataDir, setEnv, sshTools, useLanguage, userConfiguredKeyFields, type AgentStatus, type AgentUiProvidersResult, type EventEnvelope, type PaneDirection, type PaneInfo, type PopupInfo } from "@handler/shared";
import type { FarSeat } from "@handler/shared/joined/connection";
import { gitFar, runFar } from "@handler/shared/joined/files";
import { placeOfId } from "@handler/shared/joined/names";
import type { Peer } from "@handler/shared/joined/peer";
import { JoinedMachines } from "@handler/shared/joined/saved";
import { comboId, formatCombo, parseCombo, resolveKeymap, type Binding, type Combo, type ResolvedKeymap } from "@handler/shared/keymap";
import { noticeOf } from "@handler/shared/notice";
import { workTab } from "@handler/shared/work-tab";
import { clipboardImage, droppedImage, droppedPath, type PastedImage } from "./clipboard.js";
import { Drafts } from "./drafts.js";
import { Grid, inside, type Rect } from "./grid.js";
import { Host, type HostStreams } from "./host.js";
import { bytesOf, combosOf, held, latinOf, press, type Input, type KeyPress, type MousePress } from "./input.js";
import { McpDesk } from "@handler/shared/mcp";
import { McpLayer } from "./talk/mcp.js";
import { drawLine, lineWidth, wrapText } from "./lines.js";
import { ConfirmLayer, ListLayer, PromptLayer, type Layer, type Row } from "./layers.js";
import { KeptView } from "./kept.js";
import { isFar, panesOf, Store } from "./store.js";
import { Talk } from "./talk/talk.js";
import { oneLine } from "./talk/markdown.js";
import { TalkView } from "./talk/view.js";
import { Theme } from "./theme.js";
import { isWebAddress } from "./urls.js";
import { drawBorders, offsetAt, placePanes, thumbOf, wholePlace, withBar, type Divider, type PanePlace } from "./view/layout.js";
import { paneGist, statusColor, statusMark, statusText } from "./view/marks.js";
import { drawKeyBar, drawMobileHeader, MobileList, mobileRows, type BarKey } from "./view/mobile.js";
import { PageView } from "./view/page.js";
import { drawSidebar, drawThinSidebar, machineText, type SidebarHit, type SidebarState } from "./view/sidebar.js";
import { PaneScreen, type TerminalColors } from "./view/terminal.js";
import { addAttrs, DIM } from "./style.js";
import { cut, textWidth } from "./width.js";

type Json = Record<string, any>;
type Mode = "terminal" | "prefix" | "navigate" | "resize";

const REFRESH_MS = 60;
const LET_GO_MS = 60_000;
const LOOKS_AWAY_MS = 120_000;
const KEPT_SCREENS = 8;
const RETRY_MS = 500;
const GIVE_UP_MS = 20_000;
const BRANCH_MS = 15_000;
const WINDOW_ONLY = new Set(["dashboard", "toggle_side", "side_files", "side_folder", "side_changes", "side_console", "side_tasks", "side_next_view", "side_previous_view"]);
const DIRECTIONS: Record<string, PaneDirection> = { left: "left", down: "down", up: "up", right: "right", h: "left", j: "down", k: "up", l: "right" };
const READ_MS = 60;
const OPENED_MS = 5_000;
const TWICE_MS = 400;

export class App {
  private readonly store: Store;
  private readonly host: Host;
  private readonly drafts = new Drafts(join(sessionDataDir(), "tui-drafts.json"));
  private theme: Theme;
  private keymap!: ResolvedKeymap;
  private conn: Peer | null = null;
  private readonly kept = new KeptView(join(sessionDataDir(), "tui-view.json"));
  private readonly machines: JoinedMachines;
  private readonly seat: FarSeat;
  private mode: Mode = "terminal";
  private listed: boolean;
  private readonly list = new MobileList();
  private readonly layers: Layer[] = [];
  private readonly mcp = new Map<string, McpDesk>();
  private readonly screens = new Map<string, PaneScreen>();
  private readonly talks = new Map<string, TalkView>();
  private readonly pages = new Map<string, PageView>();
  private readonly limits = new Map<string, { cols: number; rows: number }>();
  private readonly wanted = new Map<string, string>();
  private readonly statuses = new Map<string, AgentStatus>();
  private readonly sidebar: SidebarState = { chosen: null, scroll: { spaces: 0, agents: 0 }, git: new Map(), machines: [], folded: new Set(this.kept.view.folded) };
  private readonly branchAt = new Map<string, number>();
  private readonly statusTexts = new Map<number, string>();
  private readonly statusDue = new Map<number, number>();
  private statusShown = "";
  private readonly toldGist = new Map<string, string | null>();
  private popup: { info: PopupInfo; rect: Rect | null } | null = null;
  private toasts: { text: string; color: Parameters<Theme["on"]>[0]; until: number; paneId: string | null }[] = [];
  private hits: { rect: Rect; tabId?: string; run(mouse: MousePress): void; menu?(mouse: MousePress): void; wheel?(up: boolean): void }[] = [];
  private places: PanePlace[] = [];
  private dividers: Divider[] = [];
  private dragging: { kind: "divider"; divider: Divider } | { kind: "text"; place: PanePlace; from: { x: number; y: number }; to: { x: number; y: number }; moved: boolean } | { kind: "program"; paneId: string } | { kind: "tab"; tabId: string } | { kind: "sidebar" } | { kind: "bar"; place: PanePlace; grab: number } | null = null;
  private lastClick = { at: 0, x: -1, y: -1 };
  private sideWidth: number | null = this.kept.view.sidebar_width ?? null;
  private sideAt = 0;
  private sideEdge: number | null = null;
  private lastGrid: Grid | null = null;
  private collapsed: boolean | null = null;
  private hasFocus = true;
  private lastInputAt = Date.now();
  private shownPanes = "";
  private barCtrl = false;
  private readonly pasting = new Map<string, string[]>();
  private title: string | null = null;
  private lastNotified: string | null = null;
  private refreshing: NodeJS.Timeout | null = null;
  private refreshAgain = false;
  private ownPopupUntil = 0;
  private lostAt: number | null = null;
  private seen = false;
  private finished = false;
  private ticker: NodeJS.Timeout | null = null;
  private finish: (code: number) => void = () => undefined;
  private message: string | null = null;

  constructor(private readonly options: HostStreams & { only?: string; clipboard?: () => Promise<PastedImage | null> }) {
    const { config } = loadConfig();
    useLanguage(config.ui.language);
    this.store = new Store(config);
    this.theme = new Theme(config);
    this.setKeys();
    this.host = new Host(options, () => this.paint(), (input) => this.take(input), () => this.host.setMouse(this.wantsMouse()), () => this.looked());
    this.listed = this.narrow && !this.only;
    const { store } = this;
    this.seat = {
      get active() {
        return placeOfId(store.view?.workspaceId ?? "");
      },
      set active(_place) {},
      states: new Map(),
      labels: new Map(),
    };
    this.machines = new JoinedMachines(sshTools(async () => Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined))));
    this.machines.on("changed", (states) => {
      this.sidebar.machines = states;
      this.host.draw();
    });
    this.machines.on("problem", (said) => this.toast(said, "red"));
  }

  private get only(): string | null {
    return this.options.only ?? null;
  }

  private setKeys(): void {
    const { config } = this.store;
    this.keymap = resolveKeymap(config, userConfiguredKeyFields(config.keys), DEFAULT_KEYS);
  }

  get narrow(): boolean {
    return this.host.cols <= this.store.config.ui.mobile_width_threshold;
  }

  async run(): Promise<{ code: number; message: string | null }> {
    if (!this.only) await ensureDaemon();
    await this.connect();
    if (this.finished) {
      this.conn?.close();
      return { code: 0, message: this.message };
    }
    const ended = new Promise<number>((resolve) => (this.finish = resolve));
    const quit = () => this.quit(0);
    if (!this.only) for (const signal of ["SIGHUP", "SIGTERM", "SIGINT"] as const) process.on(signal, quit);
    this.options.output.on("error", quit);
    this.options.input.on("end", quit);
    this.options.input.on("error", quit);
    this.host.start(this.wantsMouse(), !this.only && this.picturesOn);
    if (!this.only) this.machines.start();
    this.ticker = setInterval(() => this.tick(), this.host.far ? 500 : 200);
    const code = await ended;
    if (this.ticker) clearInterval(this.ticker);
    const left = this.host.stop();
    for (const view of this.talks.values()) view.leave();
    this.drafts.write();
    this.conn?.close();
    this.machines.stop();
    await left;
    for (const signal of ["SIGHUP", "SIGTERM", "SIGINT"] as const) process.off(signal, quit);
    return { code, message: this.message };
  }

  quit(code: number, message: string | null = null): void {
    if (this.finished) return;
    this.finished = true;
    this.message = message;
    this.finish(code);
  }

  private get picturesOn(): boolean {
    const { terminal, experimental } = this.store.config;
    return terminal.kitty_graphics ?? experimental.kitty_graphics ?? true;
  }

  private readonly drawing = { draws: () => this.host.draws, cell: () => this.host.cell ?? { width: 10, height: 20 } };

  private looked(): void {
    this.wanted.clear();
    for (const view of this.talks.values()) view.forget();
    this.host.draw();
  }

  private wantsMouse(): boolean {
    return this.store.config.ui.mouse_capture || this.narrow || this.only !== null;
  }

  private async connect(): Promise<void> {
    const own = await ClientConnection.open();
    const conn: Peer = this.only ? own : this.machines.join(own, this.seat);
    let attached = false;
    this.conn = conn;
    conn.on("event", (event) => {
      if (this.conn === conn) this.event(event);
    });
    conn.on("close", () => {
      if (this.conn !== conn) return;
      this.conn = null;
      if (attached && !this.finished) this.lost();
    });
    try {
      this.takeState(await conn.request("client.attach", this.only ? { guest: true } : {}));
    } catch (error) {
      if (this.conn === conn) this.conn = null;
      conn.close();
      throw error;
    }
    attached = true;
    this.lostAt = null;
    this.limits.clear();
    this.checkStatuses(false);
    for (const paneId of this.screens.keys()) void this.request("pane.redraw", { pane_id: paneId }).catch(() => undefined);
    for (const view of this.talks.values()) void view.talk.load();
    this.host.draw();
  }

  private takeState(state: unknown): void {
    const { only, store } = this;
    store.take({ ...(state as Parameters<Store["take"]>[0]), ...(only ? { clients: 0 } : {}) });
    if (!only) return;
    if (store.pane(only)) store.show(only);
    else this.quit(0);
  }

  private lost(): void {
    if (this.only) return this.quit(1);
    this.lostAt = Date.now();
    this.popup = null;
    this.wanted.clear();
    this.shownPanes = "";
    this.host.draw();
    void this.reconnect();
  }

  private async reconnect(): Promise<void> {
    while (!this.finished) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      try {
        return await this.connect();
      } catch (error) {
        if (Date.now() - this.lostAt! > GIVE_UP_MS) return this.quit(1, tr("tui.server_gone", { reason: (error as Error).message }));
      }
    }
  }

  private closePopup(): void {
    void this.request("popup.close").catch(() => {
      this.popup = null;
      this.host.draw();
    });
  }

  private request(method: string, params: Json = {}): Promise<Json> {
    if (!this.conn) return Promise.reject(new Error(tr("tui.reconnecting")));
    return this.conn.request(method, params);
  }

  private call(method: string, params: Json = {}): void {
    void this.request(method, params).catch((error: Error) => this.toast(error.message, "red"));
  }

  private toast(text: string, color: Parameters<Theme["on"]>[0] = "teal", paneId: string | null = null, ms = 4_000): void {
    const until = Date.now() + (color === "red" ? Math.max(ms, text.length * READ_MS) : ms);
    this.toasts = [...this.toasts.filter((each) => each.text !== text).slice(-2), { text, color, until, paneId }];
    this.host.draw();
  }

  private tick(): void {
    const now = Date.now();
    const before = this.toasts.length;
    this.toasts = this.toasts.filter(({ until }) => until > now);
    this.tellShown();
    const letGo = [...this.limits.keys()].some((paneId) => this.wanted.get(paneId)) && now - this.lastInputAt > LET_GO_MS;
    const spins = this.listed || !this.narrow ? this.store.counts().working > 0 : this.places.some(({ paneId }) => this.talks.get(paneId)?.spinning);
    const clock = !this.narrow && this.statusEntries().join(this.store.config.ui.tab_bar_right_separator) !== this.statusShown;
    if (before !== this.toasts.length || letGo || spins || clock || this.lostAt !== null) this.host.draw();
  }

  private event({ event, data }: EventEnvelope): void {
    const paneId = data.pane_id as string;
    switch (event) {
      case "pane_output":
        this.screens.get(paneId)?.output(data.data as string);
        return;
      case "pane_screen":
        this.screens.get(paneId)?.screen(data.data as string, data.cols as number, data.rows as number);
        return;
      case "pane_limit": {
        const size = data.size as { cols: number; rows: number } | null;
        if (size) this.limits.set(paneId, size);
        else this.limits.delete(paneId);
        this.host.draw();
        return;
      }
      case "popup_opened": {
        const info = (data as unknown as { popup: PopupInfo }).popup;
        if (this.only || (!this.store.leads(info.pane_id) && Date.now() > this.ownPopupUntil)) return;
        if (info.plugin || !info.pane_id) this.toast(tr("tui.window_only"), "yellow");
        else this.popup = { info, rect: null };
        this.host.draw();
        return;
      }
      case "popup_closed":
        this.popup = null;
        this.host.draw();
        return;
      case "notification":
        if (this.only) return;
        this.announce(String(data.title), (data.body as string | null) ?? "", paneId ?? null, "teal", data.sound === "done" || data.sound === "request");
        return;
      case "window_title":
        this.title = data.title as string | null;
        this.host.draw();
        return;
      case "config_reloaded":
        this.reloadConfig();
        return;
      case "machine_reconnected":
        this.returned(String(data.machine));
        break;
    }
    if (event === "agent_draft" && (this.store.leads(paneId) || (this.looking && this.visible().includes(paneId)))) this.talkOf(paneId).draft(String(data.text ?? ""), data.mode === "append");
    if (event.startsWith("agent_") && typeof paneId === "string") this.talks.get(paneId)?.talk.event({ event, data });
    if (!["agent_message", "agent_draft", "agent_todos", "agent_typing"].includes(event)) this.refreshSoon();
  }

  private returned(place: string): void {
    for (const paneId of [...this.screens.keys()].filter((id) => placeOfId(id) === place)) {
      this.limits.delete(paneId);
      this.wanted.delete(paneId);
      void this.request("pane.redraw", { pane_id: paneId }).catch(() => undefined);
    }
    for (const [paneId, view] of this.talks) if (placeOfId(paneId) === place) void view.talk.load();
    this.shownPanes = "";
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
      this.takeState(await this.request("client.state"));
      this.checkStatuses(true);
      const alive = new Map((this.store.snapshot?.panes ?? []).map((pane) => [pane.pane_id, pane.kind]));
      for (const [paneId, screen] of this.screens) if (alive.get(paneId) !== "terminal" && paneId !== this.popup?.info.pane_id) this.dropScreen(paneId, screen);
      if (this.store.offline(this.popup?.info.pane_id)) this.popup = null;
      for (const paneId of this.pages.keys()) if (alive.get(paneId) !== "plugin") this.pages.delete(paneId);
      for (const [paneId, view] of this.talks) {
        if (alive.get(paneId) === "agent") continue;
        view.talk.dispose();
        this.talks.delete(paneId);
        this.mcp.get(paneId)?.close();
        this.mcp.delete(paneId);
      }
    } catch {
      this.refreshAgain = false;
    }
    this.refreshing = null;
    if (this.refreshAgain) this.refreshSoon();
    this.host.draw();
  }

  private dropScreen(paneId: string, screen: PaneScreen): void {
    screen.dispose();
    this.screens.delete(paneId);
    this.wanted.delete(paneId);
    this.limits.delete(paneId);
  }

  private reloadConfig(): void {
    const { config, diagnostics } = loadConfig(this.store.config);
    this.store.config = config;
    useLanguage(config.ui.language);
    this.theme = new Theme(config);
    this.setKeys();
    this.host.setMouse(this.wantsMouse());
    this.statusDue.clear();
    for (const view of this.talks.values()) view.forget();
    if (diagnostics.length > 0) this.toast(diagnostics[0]!, "yellow");
    this.host.repaint();
  }

  private checkStatuses(tell: boolean): void {
    const { snapshot, config } = this.store;
    if (!snapshot) return;
    for (const pane of snapshot.panes) {
      const before = this.statuses.get(pane.pane_id);
      const expected = pane.agent_status;
      this.statuses.set(pane.pane_id, expected);
      if (!tell || this.only || before === undefined || before === expected || !(pane.agent || pane.kind === "agent")) continue;
      const notice = noticeOf(snapshot, pane, before, config.ui.toast.child_finished);
      if (!notice) continue;
      const said = pane.agent_gist ?? null;
      const same = notice.kind === "finished" && said !== null && this.toldGist.get(pane.pane_id) === said;
      if (!notice.quiet) this.toldGist.set(pane.pane_id, said);
      if (notice.quiet || same) continue;
      const paneId = pane.pane_id;
      setTimeout(() => {
        const now = this.store.pane(paneId);
        const space = this.store.workspace(now?.workspace_id);
        if (!now || now.agent_status !== expected || space?.settings?.muted || this.store.held(paneId)) return;
        if (this.looking && this.visible().includes(paneId)) return;
        const gist = notice.ask?.line ?? now.agent_requests?.[0]?.text ?? now.agent_gist ?? "";
        const who = this.store.tabName(this.store.tab(now.tab_id));
        this.announce(tr(notice.title, { who }), [space?.label, oneLine(gist, 120)].filter(Boolean).join(" · "), paneId, notice.kind === "finished" ? "teal" : "red", this.rings(now));
      }, config.ui.toast.delay_seconds * 1000).unref();
    }
  }

  private rings({ agent }: PaneInfo): boolean {
    const { sound } = this.store.config.ui;
    return sound.enabled && (!agent || sound.agents[agent] !== "off");
  }

  private announce(title: string, body: string, paneId: string | null, color: Parameters<Theme["on"]>[0], ring = false): void {
    const { delivery } = this.store.config.ui.toast;
    if (paneId) this.lastNotified = paneId;
    if (delivery === "off") return;
    this.toast(body ? `${title} · ${body}` : title, color, paneId, 8_000);
    if (delivery === "terminal" || delivery === "system") this.host.notify(title, body);
    if (ring) this.host.bell();
  }

  private get looking(): boolean {
    return this.hasFocus && Date.now() - this.lastInputAt < LOOKS_AWAY_MS;
  }

  private visible(): string[] {
    if (this.only) return [this.only];
    if (this.narrow && this.listed) return [];
    const { tab } = this.store.here;
    const focused = this.store.focusedPaneId();
    if (this.narrow || tab === undefined) return focused ? [focused] : [];
    const layout = this.store.layout(tab.tab_id);
    return layout?.zoomed ? (focused ? [focused] : []) : panesOf(layout?.root);
  }

  private tellShown(): void {
    const panes = this.looking ? this.visible() : [];
    const said = JSON.stringify(panes);
    if (said === this.shownPanes || !this.conn) return;
    this.shownPanes = said;
    this.conn.notify("client.shown_panes.set", { pane_ids: panes });
  }

  private screenOf(paneId: string, cols: number, rows: number): PaneScreen {
    const old = this.screens.get(paneId);
    if (old) {
      this.screens.delete(paneId);
      this.screens.set(paneId, old);
      return old;
    }
    const screen = new PaneScreen(paneId, cols, rows, this.store.config.advanced.scrollback_limit_bytes, () => this.host.draw(), (text) => this.host.copy(text), this.drawing, () => void this.request("pane.redraw", { pane_id: paneId }).catch(() => undefined));
    this.screens.set(paneId, screen);
    void this.request("pane.redraw", { pane_id: paneId }).catch(() => undefined);
    const shown = new Set([...this.visible(), this.popup?.info.pane_id]);
    for (const [id, each] of this.screens) if (this.screens.size > KEPT_SCREENS && !shown.has(id)) this.dropScreen(id, each);
    return screen;
  }

  private pageOf(pane: PaneInfo): PageView {
    let page = this.pages.get(pane.pane_id);
    if (!page) {
      page = new PageView(pane, {
        ask: (method, params) => this.request(method, params),
        worker: (tabId) => {
          const { snapshot } = this.store;
          const followed = workTab(snapshot, pane.workspace_id, tabId, pane.tab_id);
          return snapshot?.panes.find((each) => each.tab_id === followed && each.kind === "agent");
        },
        draw: () => this.host.draw(),
      });
      this.pages.set(pane.pane_id, page);
    }
    return page;
  }

  private talkOf(paneId: string): TalkView {
    const old = this.talks.get(paneId);
    if (old) return old;
    const talk = new Talk(paneId, (method, params) => this.request(method, params), () => this.host.draw(), { opens: this.opens, open: (url) => this.visit(url) }, {
      keeps: () => this.host.draws,
      look: () => (this.host.cell ? { cell: this.host.cell, light: this.host.far } : null),
    });
    const view: TalkView = new TalkView(talk, {
      narrow: () => this.narrow,
      back: () => this.showList(),
      pick: (title, rows, current, choose) => this.pick(title, rows.map((row) => ({ label: row.label, ...(row.detail ? { detail: row.detail } : {}), current: row.value === current, run: () => choose(row.value) }))),
      mcp: (args) => this.openMcp(paneId, args),
      copy: (text) => this.copy(text),
      files: async (query) => {
        const { files } = await this.request("agent.ui.files", { pane_id: paneId, query, limit: 30 }).catch(() => ({ files: [] }));
        return ((files ?? []) as { path: string; kind: string }[]).map(({ path, kind }) => (kind === "dir" ? `${path}/` : path));
      },
      changed: () => this.host.draw(),
      whenSeen: (run) => this.host.whenSeen(run),
      drafts: this.drafts,
    });
    this.talks.set(paneId, view);
    return view;
  }

  private want(paneId: string, size: { cols: number; rows: number } | null): void {
    const said = size ? `${size.cols}x${size.rows}` : "";
    if ((this.wanted.get(paneId) ?? "") === said || !this.conn) return;
    this.wanted.set(paneId, said);
    this.conn.notify("pane.set_size", { pane_id: paneId, cols: size?.cols ?? 0, rows: size?.rows ?? 0, ...(size && this.host.cell ? { cell_width: this.host.cell.width, cell_height: this.host.cell.height } : {}) });
    if (!size) void this.request("pane.redraw", { pane_id: paneId }).catch(() => undefined);
  }

  private fitPanes(places: { paneId: string; inner: Rect }[]): void {
    const shown = new Set(places.map(({ paneId }) => paneId));
    const away = Date.now() - this.lastInputAt > LET_GO_MS;
    for (const [paneId, said] of this.wanted) if (said && !shown.has(paneId)) this.want(paneId, null);
    for (const { paneId, inner } of places) {
      const screen = this.screens.get(paneId);
      if (!screen || inner.width < 2 || inner.height < 1) continue;
      const limit = this.limits.get(paneId) ?? null;
      if (limit && away && (limit.cols > inner.width || limit.rows > inner.height)) {
        if (this.wanted.get(paneId)) {
          this.want(paneId, null);
          screen.fit(limit.cols, limit.rows);
        }
        continue;
      }
      const again = this.wanted.get(paneId) === "";
      this.want(paneId, { cols: inner.width, rows: inner.height });
      screen.fit(Math.min(inner.width, limit?.cols ?? Infinity), Math.min(inner.height, limit?.rows ?? Infinity));
      if (again) void this.request("pane.redraw", { pane_id: paneId }).catch(() => undefined);
    }
  }

  private get colors(): TerminalColors {
    const { theme } = this;
    const selection = theme.color("selection_bg");
    return { selection: selection < 0 ? 8 : selection, match: theme.color("surface1"), current: theme.color("yellow") };
  }

  private paint(): Grid {
    const { host, theme, store } = this;
    const grid = new Grid(host.cols, host.rows);
    this.hits = [];
    this.places = [];
    this.dividers = [];
    this.sideEdge = null;
    host.setTitle(this.title ?? store.title());
    if (grid.cols < 10 || grid.rows < 4) return grid;
    if (this.only) this.paintOnly(grid, this.only);
    else if (this.narrow) this.paintNarrow(grid);
    else this.paintWide(grid);
    this.fitPanes([...this.places, ...(this.popup?.rect && this.popup.info.pane_id ? [{ paneId: this.popup.info.pane_id, inner: this.popup.rect }] : [])]);
    if (this.dragging?.kind === "text" && this.dragging.moved && this.store.pane(this.dragging.place.paneId)?.kind === "agent") this.markText(grid);
    this.paintToasts(grid);
    const area = { x: 0, y: 0, width: grid.cols, height: grid.rows };
    this.layers.at(-1)?.draw(grid, area, theme);
    if (this.lostAt !== null) grid.put(0, 0, cut(` ${tr("tui.reconnecting")} `, grid.cols), theme.filled);
    this.lastGrid = grid;
    this.tellShown();
    return grid;
  }

  private markText(grid: Grid): void {
    if (this.dragging?.kind !== "text") return;
    const { from, to, place } = this.dragging;
    const [a, b] = from.y < to.y || (from.y === to.y && from.x <= to.x) ? [from, to] : [to, from];
    for (let y = a.y; y <= b.y; y += 1) {
      const left = y === a.y ? a.x : place.inner.x;
      const right = y === b.y ? b.x : place.inner.x + place.inner.width - 1;
      grid.restyle({ x: left, y, width: right - left + 1, height: 1 }, () => this.theme.chosen());
    }
  }

  private paintToasts(grid: Grid): void {
    const now = Date.now();
    const width = Math.min(grid.cols, 60);
    let y = this.narrow && grid.rows >= 24 ? 2 : 1;
    this.toasts.filter(({ until }) => until > now).forEach(({ text, color, paneId }) => {
      const look = this.theme.on(color, this.theme.color("surface0"), 1);
      const lines = color === "red" ? wrapText(text, width - 2, look).slice(0, Math.max(1, grid.rows - y - 2)) : [[{ text: cut(text, width - 2), style: look }]];
      const wide = Math.max(...lines.map(lineWidth)) + 2;
      const rect = { x: grid.cols - wide, y, width: wide, height: lines.length };
      grid.fill(rect, look);
      lines.forEach((line, at) => drawLine(grid, rect.x + 1, rect.y + at, line, wide - 1));
      y += lines.length;
      this.hits.push({
        rect,
        run: () => {
          this.toasts = this.toasts.filter((each) => each.text !== text);
          if (paneId) this.open(paneId);
        },
      });
    });
  }

  private paintOnly(grid: Grid, paneId: string): void {
    const area = { x: 0, y: 0, width: grid.cols, height: grid.rows };
    const place = wholePlace(paneId, area);
    this.places = [place];
    this.paintPane(grid, place, true);
  }

  private paintNarrow(grid: Grid): void {
    const { store, theme } = this;
    const header = grid.rows < 24 ? 1 : 2;
    const body = { x: 0, y: header, width: grid.cols, height: grid.rows - header - 1 };
    const paneId = store.focusedPaneId();
    if (!paneId) this.listed = true;
    const button = drawMobileHeader(grid, { x: 0, y: 0, width: grid.cols, height: header }, store, theme, this.listed, () => this.toggleList());
    this.hits.push({ rect: button.rect, run: button.run });
    if (this.listed) {
      this.list.draw(grid, body, this.mobileRows(), theme);
      this.hits.push({ rect: body, run: ({ x, y }) => this.list.click(x, y), wheel: (up) => this.list.move(up ? -2 : 2) });
    } else if (paneId) {
      const place = wholePlace(paneId, body);
      this.places = [place];
      this.paintPane(grid, place, true);
    }
    this.paintPopup(grid, body);
    for (const { rect, run } of drawKeyBar(grid, { x: 0, y: grid.rows - 1, width: grid.cols, height: 1 }, this.barKeys(), theme)) this.hits.push({ rect, run });
  }

  private mobileRows() {
    return mobileRows(this.store, { open: (paneId) => this.open(paneId), newTab: () => this.newPane("tab"), newWorkspace: () => this.newPane("workspace"), menu: () => this.openMenu(), reach: (place) => this.reach(place) }, this.sidebar.machines);
  }

  private barKeys(): BarKey[] {
    const send = (key: string, mods = {}) => () => this.pressKey(press(key, mods));
    const prefix = this.keymap.prefixes[0]!;
    const base: BarKey[] = [{ label: "Esc", run: send("esc") }, { label: "Tab", run: send("tab") }];
    const arrows: BarKey[] = [{ label: "←", run: send("left") }, { label: "↑", run: send("up") }, { label: "↓", run: send("down") }, { label: "→", run: send("right") }];
    const leader: BarKey = { label: formatCombo(prefix).replace("ctrl+", "^").toUpperCase(), on: this.mode === "prefix", run: send(prefix.key, prefix.mods) };
    const pane = this.popup ? undefined : this.store.pane(this.store.focusedPaneId());
    if ((this.listed && !this.popup) || this.layers.length > 0) return [base[0]!, arrows[1]!, arrows[2]!, { label: "Enter", run: send("enter") }, leader];
    const page: BarKey[] = [{ label: "▲", run: send("pageup") }, { label: "▼", run: send("pagedown") }];
    if (pane?.kind === "agent" && this.talks.get(pane.pane_id)?.talk.ask) return [base[0]!, ...page, arrows[1]!, arrows[2]!, { label: "Enter", run: send("enter") }, leader];
    if (pane?.kind === "agent") return [base[0]!, { label: tr("tui.key_mode"), run: send("tab", { shift: true }) }, ...page, arrows[1]!, { label: tr("tui.key_newline"), run: send("enter", { shift: true }) }, { label: tr("tui.key_open"), run: send("o", { ctrl: true }) }, leader];
    return [...base, { label: "Ctrl", on: this.barCtrl, run: () => (this.barCtrl = !this.barCtrl) }, ...arrows, { label: "▲", run: () => this.page(1) }, { label: "▼", run: () => this.page(-1) }, leader];
  }

  private page(direction: 1 | -1): void {
    const paneId = this.popup?.info.pane_id ?? this.store.focusedPaneId();
    const screen = paneId ? this.screens.get(paneId) : undefined;
    if (!screen || !paneId) return;
    if (screen.alternate) this.write(paneId, direction === 1 ? "\x1b[5~" : "\x1b[6~");
    else screen.scroll(direction * Math.max(1, ((this.popup ? this.popup.rect : this.places[0]?.inner)?.height ?? 10) - 2));
  }

  private paintWide(grid: Grid): void {
    const { store, theme } = this;
    const { ui } = store.config;
    const collapsed = this.collapsed ?? ui.sidebar_start_collapsed;
    const side = collapsed ? (ui.sidebar_collapsed_mode === "hidden" ? 0 : 5) : Math.max(ui.sidebar_min_width, Math.min(ui.sidebar_max_width, this.sideWidth ?? ui.sidebar_width, Math.floor(grid.cols / 2)));
    if (side > 0) {
      const area = { x: 0, y: 0, width: side, height: grid.rows };
      if (!collapsed) this.loadBranches();
      const hits = collapsed ? drawThinSidebar(grid, area, store, theme, this.sidebar) : drawSidebar(grid, area, store, theme, this.sidebar);
      this.hits.push({ rect: area, run: () => undefined, wheel: (up) => this.scrollSidebar(up) });
      for (const { rect, hit } of hits) this.hits.push({ rect, run: () => this.sideClick(hit), menu: (mouse) => this.sideMenu(hit, mouse), wheel: (up) => this.scrollSidebar(up, hit.kind) });
    }
    this.sideEdge = side > 0 && !collapsed ? side - 1 : null;
    const right = { x: side, y: 0, width: grid.cols - side, height: grid.rows };
    const { workspace, tab } = store.here;
    const tabs = store.tabsOf(workspace?.workspace_id);
    const hidden = tabs.length <= 1 && ui.hide_tab_bar_when_single_tab;
    const bar = { ...right, height: hidden ? 0 : 1, y: ui.tab_bar_position === "bottom" ? grid.rows - 1 : 0 };
    if (!hidden) this.paintTabs(grid, bar);
    const area = { x: right.x, y: ui.tab_bar_position === "bottom" || hidden ? 0 : 1, width: right.width, height: grid.rows - bar.height };
    const layout = store.layout(tab?.tab_id);
    const focused = store.focusedPaneId();
    if (!layout || !focused) {
      grid.put(area.x + 2, area.y + 1, tr("window.new_workspace"), theme.accent);
      this.hits.push({ rect: { x: area.x, y: area.y, width: area.width, height: 3 }, run: () => this.newPane("workspace") });
    } else {
      const chrome = { borders: ui.pane_borders, gaps: ui.pane_gaps, outer: ui.pane_outer_borders };
      const { panes, dividers } = placePanes(layout.zoomed ? { type: "pane", pane_id: focused } : layout.root, area, chrome, layout.root.type === "split");
      this.places = panes.map((place) => (ui.pane_scrollbars && store.pane(place.paneId)?.kind === "terminal" && !this.screens.get(place.paneId)?.alternate ? withBar(place) : place));
      this.dividers = dividers;
      drawBorders(grid, this.places, focused, ui.pane_gaps, { focused: theme.on("accent"), other: theme.on("surface1") });
      for (const place of this.places) this.paintPane(grid, place, place.paneId === focused);
    }
    this.paintPopup(grid, area);
    this.paintMode(grid, area);
  }

  private paintTabs(grid: Grid, whole: Rect): void {
    const { store, theme } = this;
    const { ui } = store.config;
    const bg = theme.color("panel_bg");
    grid.fill(whole, theme.on("text", bg));
    const { workspace, tab: here } = store.here;
    const machine = workspace?.machine ? ` ${cut(workspace.machine.label, 16)} ` : "";
    grid.put(whole.x, whole.y, machine, theme.on(workspace?.machine?.online ? "teal" : "overlay0", bg, 1));
    const area = { ...whole, x: whole.x + textWidth(machine), width: whole.width - textWidth(machine) };
    const tabs = store.tabsOf(workspace?.workspace_id);
    const status = this.statusEntries().join(ui.tab_bar_right_separator);
    this.statusShown = status;
    const zoomed = !!store.layout(here?.tab_id)?.zoomed;
    const room = area.width - (status ? textWidth(status) + 2 : 0) - 4;
    const labels = tabs.map((tab, index) => {
      const state = store.tabStatus(tab);
      const name = store.tabName(tab);
      return { tab, state, text: ` ${index + 1}${name === String(index + 1) ? "" : ` ${cut(name, 24)}`}${tab === here && zoomed ? " Z" : ""} ` };
    });
    let first = 0;
    const at = Math.max(0, labels.findIndex(({ tab }) => tab === here));
    const widthOf = (from: number, to: number) => labels.slice(from, to + 1).reduce((sum, { text }) => sum + textWidth(text) + 2, 0);
    while (first < at && widthOf(first, at) > room) first += 1;
    let x = area.x;
    if (first > 0) {
      x = grid.put(x, area.y, "‹", theme.on("overlay1", bg));
      this.hits.push({ rect: { x: area.x, y: area.y, width: 1, height: 1 }, run: () => this.stepTab(-1) });
    }
    for (const { tab, state, text } of labels.slice(first)) {
      const width = textWidth(text) + 2;
      if (x + width > area.x + room) {
        grid.put(x, area.y, "›", theme.on("overlay1", bg));
        this.hits.push({ rect: { x, y: area.y, width: 1, height: 1 }, run: () => this.stepTab(1) });
        x += 1;
        break;
      }
      const chosen = tab === here;
      const fill = chosen ? theme.color("surface0") : bg;
      grid.fill({ x, y: area.y, width, height: 1 }, theme.on("text", fill));
      grid.put(x + 1, area.y, state === "unknown" ? " " : statusMark(state, ui.status_indicators === "symbols"), theme.on(statusColor(state), fill));
      grid.put(x + 2, area.y, text, theme.on(chosen ? "accent" : "subtext0", fill, chosen ? 1 : 0));
      this.hits.push({
        rect: { x, y: area.y, width, height: 1 },
        tabId: tab.tab_id,
        run: () => {
          const from = this.dragging?.kind === "tab" ? this.dragging.tabId : null;
          if (from && from !== tab.tab_id) this.moveTab(from, tabs.indexOf(tab));
          else this.openTab(tab.tab_id);
        },
        menu: () => this.tabMenu(tab.tab_id),
        wheel: (up) => this.stepTab(up ? -1 : 1),
      });
      x += width;
    }
    grid.put(x, area.y, " + ", theme.on("accent", bg));
    this.hits.push({ rect: { x, y: area.y, width: 3, height: 1 }, run: () => this.newPane("tab") });
    if (status) grid.put(area.x + area.width - textWidth(status) - 1, area.y, status, theme.on("overlay1", bg));
  }

  private statusEntries(): string[] {
    const { store } = this;
    return store.config.ui.tab_bar_right.flatMap((entry, index): string[] => {
      switch (entry.type) {
        case "zoom":
          return store.layout(store.view?.tabId)?.zoomed ? ["ZOOM"] : [];
        case "hostname":
          return [hostname().split(".")[0]!];
        case "text":
          return [entry.text];
        case "datetime": {
          const now = new Date();
          const two = (value: number) => String(value).padStart(2, "0");
          const parts: Record<string, string> = { "%H": two(now.getHours()), "%M": two(now.getMinutes()), "%S": two(now.getSeconds()), "%Y": String(now.getFullYear()), "%m": two(now.getMonth() + 1), "%d": two(now.getDate()), "%%": "%" };
          return [entry.format.replace(/%[HMSYmd%]/g, (code) => parts[code]!)];
        }
        case "command": {
          if ((this.statusDue.get(index) ?? 0) <= Date.now()) {
            this.statusDue.set(index, Infinity);
            const { file, args, options } = os.commandLine(entry.command);
            execFile(file, args, { ...options, timeout: entry.timeout_seconds * 1000, cwd: homedir() }, (_error, stdout) => {
              this.statusTexts.set(index, cut(stdout.split("\n")[0]!.replace(/\p{Cc}/gu, "").trim(), 40));
              this.statusDue.set(index, Date.now() + entry.interval_seconds * 1000);
            });
          }
          const text = this.statusTexts.get(index);
          return text ? [text] : [];
        }
      }
    });
  }

  private paintPane(grid: Grid, place: PanePlace, focused: boolean): void {
    const { store, theme } = this;
    const { paneId, outer, inner } = place;
    const pane = store.pane(paneId);
    if (!pane) return;
    const active = focused && this.layers.length === 0 && !this.popup && this.mode !== "navigate";
    if (place.edges.top) {
      const name = pane.label ?? (pane.kind === "agent" || store.config.ui.show_agent_labels_on_pane_borders ? paneGist(pane) : "");
      if (name && outer.width > 8) grid.put(outer.x + 2, outer.y, ` ${cut(name, outer.width - 6)} `, theme.on(focused ? "text" : "overlay1"));
    }
    if (inner.width < 2 || inner.height < 1) return;
    if (pane.restore_error) {
      grid.put(inner.x, inner.y, cut(pane.restore_error, inner.width), theme.on("red"));
      grid.put(inner.x, inner.y + 1, `Enter · ${tr("window.reopen")}`, theme.accent);
      return;
    }
    if (pane.kind === "agent") {
      this.talkOf(paneId).draw(grid, inner, theme, active);
      this.paintAway(grid, place);
      return;
    }
    if (pane.kind === "plugin") {
      this.pageOf(pane).draw(grid, inner, theme, pane);
      this.paintAway(grid, place);
      return;
    }
    const screen = this.screenOf(paneId, inner.width, inner.height);
    screen.draw(grid, inner, active, this.colors);
    if (place.bar) this.paintBar(grid, place.bar, screen, focused);
    if (screen.copy) this.paintCopyBar(grid, inner, screen);
    else if (screen.offset > 0 && !place.bar) {
      const text = ` ↑ ${screen.offset} `;
      grid.put(inner.x + inner.width - text.length, inner.y, text, theme.filled);
    }
    this.paintAway(grid, place);
  }

  private awayText(paneId: string | null): string {
    return tr("app.far_offline", { label: this.store.machineOf(paneId)?.label ?? "" });
  }

  private paintAway(grid: Grid, { paneId, inner }: PanePlace): void {
    if (!this.store.offline(paneId)) return;
    const machine = this.sidebar.machines.find(({ place }) => place === placeOfId(paneId));
    grid.restyle(inner, (look) => addAttrs(look, DIM));
    const blank = (y: number) => grid.text.slice(y * grid.cols + inner.x, y * grid.cols + inner.x + inner.width).every((char) => char === " ") && !grid.marks?.subarray(y * grid.cols + inner.x, y * grid.cols + inner.x + inner.width).some((mark) => mark > 0);
    let y = inner.y + inner.height - 1;
    while (y > inner.y && !blank(y)) y -= 1;
    if (!blank(y)) y = inner.y + inner.height - 1;
    while (y > inner.y && blank(y) && blank(y - 1)) y -= 1;
    grid.put(inner.x, y, cut(` ${[this.awayText(paneId), machine ? machineText(machine) : ""].filter(Boolean).join(" · ")} `, inner.width), this.theme.filled);
    grid.cursor = null;
  }

  private paintBar(grid: Grid, bar: Rect, screen: PaneScreen, focused: boolean): void {
    const thumb = thumbOf(screen.scrolled(bar.height), bar.height);
    if (!thumb) return;
    grid.fill(bar, this.theme.on(focused ? "overlay0" : "surface1"), "▕");
    grid.fill({ ...bar, y: bar.y + thumb.top, height: thumb.length }, this.theme.on(focused ? "overlay1" : "overlay0"), focused ? "▐" : "▕");
  }

  private paintCopyBar(grid: Grid, area: Rect, screen: PaneScreen): void {
    const copy = screen.copy!;
    const y = area.y + area.height - 1;
    const found = copy.query ? ` ${copy.current === null ? 0 : copy.current + 1}/${copy.matches.length}` : "";
    const text = copy.typing !== null ? `${copy.forward ? "/" : "?"}${copy.typing}` : ` ${tr("window.copy_mode")}${copy.anchor ? ` · ${tr("window.selecting")}` : ""}${found} · v y / q`;
    grid.fill({ x: area.x, y, width: area.width, height: 1 }, this.theme.filled);
    const end = grid.put(area.x, y, cut(text, area.width), this.theme.filled);
    if (copy.typing !== null) grid.cursor = { x: Math.min(end, area.x + area.width - 1), y, shape: 6 };
  }

  private paintPopup(grid: Grid, area: Rect): void {
    const { popup, theme } = this;
    if (!popup?.info.pane_id) return;
    const cells = (size: number | string | null, room: number, least: number) => Math.min(room, Math.max(least, size === null ? Math.floor(room / 2) : typeof size === "number" ? size : Math.floor((room * Number.parseFloat(size)) / 100)));
    const width = this.narrow ? area.width : cells(popup.info.width, area.width, 20);
    const height = this.narrow ? area.height : cells(popup.info.height, area.height, 5);
    const box = { x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2), width, height };
    grid.fill(box, 0);
    const line = "─".repeat(width - 2);
    grid.put(box.x, box.y, `╭${line}╮`, theme.accent);
    grid.put(box.x, box.y + height - 1, `╰${line}╯`, theme.accent);
    for (let y = box.y + 1; y < box.y + height - 1; y += 1) {
      grid.put(box.x, y, "│", theme.accent);
      grid.put(box.x + width - 1, y, "│", theme.accent);
    }
    if (popup.info.title) grid.put(box.x + 2, box.y, ` ${cut(popup.info.title, width - 9)} `, theme.strong);
    grid.put(box.x + width - 5, box.y, " ✕ ", theme.faint);
    popup.rect = { x: box.x + 1, y: box.y + 1, width: width - 2, height: height - 2 };
    this.screenOf(popup.info.pane_id, popup.rect.width, popup.rect.height).draw(grid, popup.rect, this.layers.length === 0, this.colors);
    this.hits.push({ rect: { x: box.x + width - 5, y: box.y, width: 3, height: 1 }, run: () => this.closePopup() });
  }

  private paintMode(grid: Grid, area: Rect): void {
    if (this.mode === "terminal") return;
    const { theme, keymap } = this;
    const label = (action: string) => {
      const binding = keymap.actions.get(action)?.find(({ prefix }) => prefix);
      return binding ? binding.label.slice("prefix+".length) : null;
    };
    const hint = (pairs: [string, string][]) => pairs.flatMap(([action, text]) => (label(action) ? [`${label(action)} ${text}`] : [])).join("  ");
    const text =
      this.mode === "prefix"
        ? `${keymap.prefixLabel}  ${hint([["workspace_picker", tr("window.browse_2")], ["goto", tr("window.move")], ["new_tab", tr("window.new_tab")], ["split_vertical", tr("window.right")], ["split_horizontal", tr("window.down")], ["zoom", tr("window.zoom")], ["copy_mode", tr("window.copy_mode")], ["detach", tr("tui.detach")], ["help", tr("window.shortcuts")]])}`
        : this.mode === "navigate"
          ? `${tr("window.browse")}  ↑↓ Enter Esc  1~9`
          : `${tr("window.resize")}  ←↓↑→ · h j k l · Esc`;
    const y = area.y + area.height - 1;
    grid.fill({ x: area.x, y, width: area.width, height: 1 }, theme.filled);
    grid.put(area.x + 1, y, cut(text, area.width - 2), theme.filled);
  }

  private loadBranches(): void {
    const now = Date.now();
    for (const { workspace_id: id } of this.store.workspaces()) {
      if (now - (this.branchAt.get(id) ?? 0) < BRANCH_MS) continue;
      this.branchAt.set(id, now);
      const cwd = this.store.cwdOf(this.store.paneOfWorkspace(id));
      if (!cwd) continue;
      const take = (stdout: string) => {
        const head = /^# branch\.head (.+)$/m.exec(stdout)?.[1] ?? null;
        const [, ahead = "0", behind = "0"] = /^# branch\.ab \+(\d+) -(\d+)$/m.exec(stdout) ?? [];
        const git = { branch: head === "(detached)" ? null : head, status: [ahead === "0" ? "" : `↑${ahead}`, behind === "0" ? "" : `↓${behind}`].filter(Boolean).join(" ") || null };
        if (JSON.stringify(this.sidebar.git.get(id)) === JSON.stringify(git)) return;
        this.sidebar.git.set(id, git);
        this.host.draw();
      };
      if (isFar(id)) {
        if (this.store.offline(id)) continue;
        const link = this.machines.at(cwd);
        if (link) void gitFar(link, cwd).then((said) => take(said ?? ""));
        continue;
      }
      execFile("git", ["-C", cwd, "status", "--porcelain=v2", "--branch", "--untracked-files=no", "--ignore-submodules", "--", ":(top,literal).git"], { timeout: 3_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }, (_error, stdout) => take(stdout));
    }
  }

  private scrollSidebar(up: boolean, kind: SidebarHit["kind"] = "workspace"): void {
    const { scroll } = this.sidebar;
    if (kind === "agent") scroll.agents += up ? -1 : 1;
    else scroll.spaces = Math.max(0, scroll.spaces + (up ? -1 : 1));
  }

  private sideClick(hit: SidebarHit): void {
    if (hit.kind === "agent") this.open(hit.id);
    else if (hit.kind === "workspace") this.openWorkspace(hit.id);
    else if (hit.kind === "machine") this.foldMachine(hit.id);
    else if (hit.kind === "new") this.newPane("workspace");
    else this.openMenu();
  }

  private reach(place: string): boolean {
    const machine = this.sidebar.machines.find((each) => each.place === place);
    if (!machine) return false;
    if (machine.status !== "reachable") this.machines.hurry(machine.id);
    if (machine.error) this.toast(`${tr("window.couldnt_connect_to", { label: machine.label })} · ${machine.error}`, "red");
    else if (machine.status !== "reachable") this.toast(`${machine.label} · ${machineText(machine)}`, "yellow");
    return true;
  }

  private foldMachine(place: string): void {
    if (!this.reach(place)) return;
    const { folded } = this.sidebar;
    if (!folded.delete(place)) folded.add(place);
    this.kept.save({ folded: [...folded] });
  }

  private sideMenu(hit: SidebarHit, _mouse: MousePress): void {
    if (hit.kind === "agent") this.paneMenu(hit.id);
    if (hit.kind !== "workspace") return;
    const space = this.store.workspace(hit.id);
    if (!space) return;
    this.pick(space.label, [
      { label: tr("window.new_tab"), run: () => (this.openWorkspace(hit.id), this.newPane("tab")) },
      { label: tr("window.rename_workspace"), run: () => this.renameWorkspace(hit.id) },
      { label: tr("window.new_worktree"), run: () => (this.openWorkspace(hit.id), this.worktree("new")) },
      { label: tr("window.open_worktree"), run: () => (this.openWorkspace(hit.id), this.worktree("open")) },
      { label: tr("window.close"), run: () => this.closeWorkspace(hit.id) },
    ]);
  }

  private tabMenu(tabId: string): void {
    this.pick(this.store.tabName(this.store.tab(tabId)), [
      { label: tr("window.new_tab"), run: () => this.newPane("tab") },
      { label: tr("window.rename_tab"), run: () => this.renameTab(tabId) },
      { label: tr("window.reopen_closed_tab"), run: () => this.reopenTab() },
      { label: tr("window.close"), run: () => this.closeTab(tabId) },
    ]);
  }

  private paneMenu(paneId: string): void {
    const pane = this.store.pane(paneId);
    if (!pane) return;
    const at = (run: () => void) => () => {
      this.open(paneId);
      run();
    };
    this.pick(pane.label ?? paneGist(pane), [
      { label: tr("window.split_right"), run: at(() => this.newPane("right")) },
      { label: tr("window.split_down"), run: at(() => this.newPane("down")) },
      { label: tr("window.zoom"), run: at(() => this.act("zoom")) },
      { label: tr("window.rename_pane"), run: () => this.renamePane(paneId) },
      ...(pane.kind === "agent" ? [{ label: tr("window.duplicate_session"), run: () => this.clone(paneId) }] : [{ label: tr("window.copy_mode"), run: at(() => this.act("copy_mode")) }]),
      { label: tr("window.close_pane"), run: () => this.closePane(paneId) },
    ]);
  }

  private showList(): void {
    if (this.only) return;
    this.listed = true;
    this.mode = "terminal";
    this.list.index = 1;
    this.host.draw();
  }

  private toggleList(): void {
    if (this.listed && this.store.focusedPaneId()) this.listed = false;
    else this.showList();
  }

  private pushLayer(make: (close: () => void) => Layer): void {
    const layer: Layer = make(() => {
      const at = this.layers.indexOf(layer);
      if (at >= 0) this.layers.splice(at, 1);
      this.host.draw();
    });
    this.layers.push(layer);
    this.host.draw();
  }

  private openMcp(paneId: string, args: string): void {
    const desk = this.mcp.get(paneId) ?? new McpDesk({
      request: (method, params) => this.request(method, params),
      place: () => ({ pane_id: paneId }),
      open: (url) => !this.host.far && this.browse(url),
      say: (text, tone) => this.toast(text, tone === "bad" ? "red" : "teal"),
      changed: () => this.host.draw(),
    });
    this.mcp.set(paneId, desk);
    if (args) return void desk.command(args);
    this.pushLayer((close) => new McpLayer(desk, { copy: (text) => this.copy(text), close }));
    void desk.load();
  }

  private pick(title: string, rows: Row[], filter?: boolean): void {
    this.pushLayer((close) => new ListLayer(title, rows, close, filter));
  }

  private ask(title: string, value: string, done: (text: string) => void): void {
    this.pushLayer((close) => new PromptLayer(title, value, done, close));
  }

  private confirm(title: string, body: string, done: () => void): void {
    if (!this.store.config.ui.confirm_close) return done();
    this.pushLayer((close) => new ConfirmLayer(title, body, done, close));
  }

  private copy(text: string): void {
    if (!text) return;
    this.host.copy(text);
    if (this.store.config.ui.toast.clipboard.enabled) this.toast(tr("window.copied"), "teal", null, 1_500);
  }

  open(paneId: string): void {
    this.store.show(paneId);
    this.listed = false;
    this.sidebar.chosen = null;
    if (this.store.leads(paneId)) void this.request("pane.focus", { pane_id: paneId }).catch(() => undefined);
    this.host.draw();
  }

  private openTab(tabId: string): void {
    const paneId = this.store.paneOfTab(tabId);
    if (paneId) this.open(paneId);
  }

  private openWorkspace(workspaceId: string): void {
    const paneId = this.store.paneOfWorkspace(workspaceId);
    if (paneId) this.open(paneId);
  }

  private async opened(answer: Promise<Json>): Promise<void> {
    try {
      const result = await answer;
      const paneId = (result.pane ?? result.root_pane)?.pane_id as string | undefined;
      await this.refresh();
      for (const until = Date.now() + OPENED_MS; paneId && isFar(paneId) && !this.store.pane(paneId) && Date.now() < until; await this.refresh()) await new Promise((resolve) => setTimeout(resolve, REFRESH_MS));
      if (paneId) this.open(paneId);
    } catch (error) {
      this.toast((error as Error).message, "red");
    }
  }

  private get defaultAgent(): string {
    return this.store.here.workspace?.settings?.agent ?? this.store.config.agents.default;
  }

  private newPane(where: "tab" | "workspace" | "right" | "down"): void {
    const title = { tab: tr("window.new_tab"), workspace: tr("window.new_workspace"), right: tr("window.split_right"), down: tr("window.split_down") }[where];
    const kind = this.store.config.ui.new_pane_kind;
    const own = this.defaultAgent;
    if (kind !== "ask") return kind === "terminal" ? this.newTerminal(where) : this.newAgent(kind === "claude" ? "claude" : own, where);
    this.pick(title, [
      { label: agentDisplayName(own), detail: tr("window.start_a_new_session_in_the"), run: () => this.newAgent(own, where) },
      { label: tr("window.terminal"), detail: tr("window.open_a_shell_in_the_current"), run: () => this.newTerminal(where) },
      { label: tr("window.other_agents"), detail: tr("window.other_agents_detail"), run: () => void this.pickAgent(title, where) },
    ]);
  }

  private async pickAgent(title: string, where: Parameters<App["newAgent"]>[1]): Promise<void> {
    try {
      const { providers } = (await this.request("agent.ui.providers")) as unknown as AgentUiProvidersResult;
      const rank = { chat: 0, terminal: 1, missing: 2 };
      this.pick(
        title,
        providers
          .filter(({ agent }) => agent !== this.defaultAgent)
          .sort((a, b) => rank[a.view] - rank[b.view])
          .map(({ agent, name, view, install }) => ({ label: name, detail: view === "missing" ? tr("agents.not_installed") : view === "chat" ? tr("agents.opens_as_chat") : tr("agents.opens_in_terminal"), run: () => (view === "missing" ? this.toast(install, "yellow", null, 10_000) : this.newAgent(agent, where)) })),
      );
    } catch (error) {
      this.toast((error as Error).message, "red");
    }
  }

  private newAgent(agent: string, where: "tab" | "workspace" | "right" | "down"): void {
    const { store } = this;
    const { workspace } = store.here;
    const focused = store.focusedPaneId();
    const cwd = workspace?.settings?.cwd ?? store.cwdOf(focused);
    const place = where === "tab" ? { placement: "tab", workspace_id: workspace?.workspace_id } : where === "workspace" ? { placement: "workspace" } : { placement: "split", target_pane_id: focused, direction: where };
    void this.opened(this.request("agent.ui.open", { ...place, agent, cwd, focus: store.leads(store.focusedPaneId()) }));
  }

  private newTerminal(where: "tab" | "workspace" | "right" | "down"): void {
    const { store } = this;
    const { workspace } = store.here;
    if (where === "right" || where === "down") return void this.opened(this.request("pane.split", { target_pane_id: store.focusedPaneId(), direction: where, focus: store.leads(store.focusedPaneId()) }));
    if (where === "workspace") {
      const create = (label: string | null) => void this.opened(this.request("workspace.create", { focus: store.leads(store.focusedPaneId()), label, source_workspace_id: workspace?.workspace_id ?? null }));
      return store.config.ui.prompt_new_workspace_name ? this.ask(tr("window.new_workspace"), "", (text) => create(text.trim() || null)) : create(null);
    }
    const create = (label: string | null) => void this.opened(this.request("tab.create", { workspace_id: workspace?.workspace_id, focus: store.leads(store.focusedPaneId()), label }));
    if (store.config.ui.prompt_new_tab_name) this.ask(tr("window.new_tab"), "", (text) => create(text.trim() || null));
    else create(null);
  }

  private renameTab(tabId: string | undefined): void {
    const tab = this.store.tab(tabId);
    if (tab) this.ask(tr("window.rename_tab"), tab.label, (label) => this.call("tab.rename", { tab_id: tab.tab_id, label }));
  }

  private renamePane(paneId: string): void {
    this.ask(tr("window.rename_pane"), this.store.pane(paneId)?.label ?? "", (label) => this.call("pane.rename", { pane_id: paneId, label: label.trim() || null }));
  }

  private renameWorkspace(workspaceId: string | undefined): void {
    const space = this.store.workspace(workspaceId);
    if (space) this.ask(tr("window.rename_workspace"), space.label, (label) => this.call("workspace.rename", { workspace_id: space.workspace_id, label }));
  }

  private closeWorkspace(workspaceId: string | undefined): void {
    const space = this.store.workspace(workspaceId);
    if (!space) return;
    const own = space.worktree;
    const group = own && !own.is_linked_worktree ? this.store.workspaces().filter(({ worktree }) => worktree?.repo_key === own.repo_key) : [space];
    const together = group.some(({ worktree }) => worktree?.is_linked_worktree) && !own?.is_linked_worktree;
    const scope = together ? group : [space];
    const panes = (this.store.snapshot?.panes ?? []).filter((pane) => scope.some(({ workspace_id: id }) => id === pane.workspace_id)).length;
    this.confirm(together ? tr("window.close_worktree_workspaces_too") : tr("window.close_workspace"), `${space.label} — ${tr("window.panes", { panes })}`, () => this.call("workspace.close", { workspace_id: space.workspace_id, close_group: together }));
  }

  private closeTab(tabId: string | undefined): void {
    const tab = this.store.tab(tabId);
    if (!tab) return;
    if (this.store.tabsOf(tab.workspace_id).length === 1) this.closeWorkspace(tab.workspace_id);
    else this.call("tab.close", { tab_id: tab.tab_id });
  }

  private closePane(paneId: string): void {
    const pane = this.store.pane(paneId);
    if (!pane) return;
    if (panesOf(this.store.layout(pane.tab_id)?.root).length > 1) this.call("pane.close", { pane_id: paneId });
    else this.closeTab(pane.tab_id);
  }

  private reopenTab(): void {
    void this.opened(this.request("tab.reopen", { closed_id: null }));
  }

  private clone(paneId: string, where?: "right" | "down" | "tab"): void {
    if (this.store.pane(paneId)?.kind !== "agent") return this.toast(tr("window.this_conversation_cant_be_duplicated"), "yellow");
    const fork = (placement: string) => () => void this.opened(this.request("agent.ui.fork", { pane_id: paneId, placement, focus: this.store.leads(this.store.focusedPaneId()) }));
    if (where) return fork(where)();
    this.pick(tr("window.duplicate_session"), [
      { label: tr("window.right"), run: fork("right") },
      { label: tr("window.down"), run: fork("down") },
      { label: tr("window.new_tab"), run: fork("tab") },
    ]);
  }

  private worktree(kind: "new" | "open" | "remove"): void {
    const space = this.store.here.workspace;
    if (!space) return;
    const workspace_id = space.workspace_id;
    const done = (answer: Promise<Json>) =>
      void answer.then(
        async (result) => {
          await this.refresh();
          const id = result.workspace?.workspace_id as string | undefined;
          if (id) this.openWorkspace(id);
        },
        (error: Error) => this.toast(error.message, "red"),
      );
    if (kind === "new") return this.ask(tr("window.branch_name_automatic_if_empty"), "", (branch) => done(this.request("worktree.create", { workspace_id, focus: this.store.leads(this.store.focusedPaneId()), ...(branch.trim() ? { branch: branch.trim() } : {}) })));
    if (kind === "remove") return this.confirm(tr("window.delete_worktree_folder"), `${space.label} — ${space.worktree?.checkout_path ?? ""}`, () => done(this.request("worktree.remove", { workspace_id })));
    void this.request("worktree.list", { workspace_id }).then(
      ({ worktrees }) => this.pick(tr("window.open_worktree"), (worktrees as { path: string; branch?: string | null }[]).map(({ path, branch }) => ({ label: branch ?? path, detail: path, run: () => done(this.request("worktree.open", { workspace_id, path, focus: this.store.leads(this.store.focusedPaneId()) })) })), true),
      (error: Error) => this.toast(error.message, "red"),
    );
  }

  private openGoto(): void {
    const { store } = this;
    const symbols = store.config.ui.status_indicators === "symbols";
    const rows: Row[] = store.agents(true).map(({ pane, workspace, tab }) => ({
      label: `${store.tabName(tab)} · ${workspace.label}`,
      detail: [statusText(store.statusOf(pane)), paneGist(pane, store.tabName(tab))].filter(Boolean).join(" · "),
      mark: { text: statusMark(store.statusOf(pane), symbols), style: (theme) => theme.on(statusColor(store.statusOf(pane)), theme.color("panel_bg")) },
      run: () => this.open(pane.pane_id),
    }));
    const listed = new Set(store.agents(false).map(({ pane }) => pane.tab_id));
    for (const space of store.workspaces()) {
      rows.push({ label: space.label, detail: space.work_line ?? tr("window.workspace_2"), run: () => this.openWorkspace(space.workspace_id) });
      for (const tab of store.tabsOf(space.workspace_id)) if (!listed.has(tab.tab_id)) rows.push({ label: `${space.label} › ${store.tabName(tab)}`, detail: tr("tui.tabs"), run: () => this.openTab(tab.tab_id) });
    }
    this.pick(tr("window.move"), rows, true);
  }

  private openHelp(): void {
    const rows: Row[] = [];
    const add = (bindings: Binding[], action: string, run: () => void) => {
      if (bindings.length > 0) rows.push({ label: bindings.map(({ label }) => label.replace("prefix", this.keymap.prefixLabel)).join(" / "), detail: tr(`tui.do_${action}` as MessageKey), run });
    };
    for (const [action, bindings] of this.keymap.actions) if (!WINDOW_ONLY.has(action) && action !== "settings" && action !== "remote_image_paste") add(bindings, action, () => this.act(action));
    for (const { label, command } of this.keymap.commands) rows.push({ label: label.replace("prefix", this.keymap.prefixLabel), detail: command.description ?? command.command, run: () => this.runCommand(command) });
    this.pick(tr("window.shortcuts"), rows, true);
  }

  private openMenu(): void {
    const paneId = this.store.focusedPaneId();
    this.pick(tr("window.menu"), [
      { label: tr("window.move"), run: () => this.openGoto() },
      { label: tr("window.new_tab"), run: () => this.newPane("tab") },
      { label: tr("window.new_workspace"), run: () => this.newPane("workspace") },
      ...(paneId ? [{ label: tr("window.close_pane"), run: () => this.closePane(paneId) }, { label: tr("window.rename_tab"), run: () => this.renameTab(this.store.view?.tabId) }] : []),
      { label: tr("window.reopen_closed_tab"), run: () => this.reopenTab() },
      { label: tr("window.shortcuts"), run: () => this.openHelp() },
      { label: tr("tui.detach"), detail: tr("tui.detach_detail"), run: () => this.quit(0) },
    ], false);
  }

  private moveTab(tabId: string, to: number): void {
    const from = this.store.tabsOf(this.store.tab(tabId)?.workspace_id).findIndex((tab) => tab.tab_id === tabId);
    if (from >= 0 && from !== to) this.call("tab.move", { tab_id: tabId, insert_index: to > from ? to + 1 : to });
  }

  private stepTab(delta: number): void {
    const { workspace, tab } = this.store.here;
    const tabs = this.store.tabsOf(workspace?.workspace_id);
    if (tab && tabs.length > 0) this.openTab(tabs[(tabs.indexOf(tab) + delta + tabs.length) % tabs.length]!.tab_id);
  }

  private stepAgent(delta: number): void {
    const agents = this.store.agents(this.store.config.ui.agent_panel_sort === "priority").map(({ pane }) => pane.pane_id);
    if (agents.length === 0) return;
    const at = agents.indexOf(this.store.focusedPaneId() ?? "");
    this.open(agents[at < 0 ? 0 : (at + delta + agents.length) % agents.length]!);
  }

  private neighbor(direction: PaneDirection): string | null {
    const here = this.places.find(({ paneId }) => paneId === this.store.focusedPaneId())?.outer;
    if (!here) return null;
    const middle = { x: here.x + here.width / 2, y: here.y + here.height / 2 };
    const across = direction === "left" || direction === "right";
    const found = this.places
      .filter(({ outer }) => (direction === "left" ? outer.x + outer.width <= here.x + 1 : direction === "right" ? outer.x >= here.x + here.width - 1 : direction === "up" ? outer.y + outer.height <= here.y + 1 : outer.y >= here.y + here.height - 1))
      .map(({ paneId, outer }) => {
        const away = across ? Math.abs(outer.x + outer.width / 2 - middle.x) : Math.abs(outer.y + outer.height / 2 - middle.y);
        const beside = across ? middle.y >= outer.y && middle.y < outer.y + outer.height : middle.x >= outer.x && middle.x < outer.x + outer.width;
        return { paneId, score: away + (beside ? 0 : 1_000) };
      });
    return found.sort((a, b) => a.score - b.score)[0]?.paneId ?? null;
  }

  private cycle(delta: number): void {
    const panes = panesOf(this.store.layout(this.store.view?.tabId)?.root);
    const at = panes.indexOf(this.store.focusedPaneId() ?? "");
    if (panes.length > 1) this.open(panes[(at + delta + panes.length) % panes.length]!);
  }

  act(action: string): void {
    const { store } = this;
    const paneId = store.focusedPaneId();
    const { workspace, tab } = store.here;
    const [, verb, direction] = /^(focus|swap|resize)_pane_(left|right|up|down)$/.exec(action) ?? [];
    if (verb && paneId) {
      if (verb === "swap") return this.call("pane.swap", { pane_id: paneId, direction });
      if (verb === "resize") return this.call("pane.resize", { pane_id: paneId, direction });
      if (this.narrow) return this.cycle(direction === "left" || direction === "up" ? -1 : 1);
      const next = this.neighbor(direction as PaneDirection);
      return next ? this.open(next) : undefined;
    }
    if (WINDOW_ONLY.has(action)) return this.toast(tr("tui.window_only"), "yellow");
    switch (action) {
      case "help":
        return this.openHelp();
      case "settings":
        return this.toast(tr("tui.settings_file", { path: configPath() }), "teal", null, 8_000);
      case "goto":
        return this.openGoto();
      case "workspace_picker":
        if (this.narrow) return this.showList();
        this.collapsed = false;
        this.mode = "navigate";
        this.sidebar.chosen = store.view?.workspaceId ?? null;
        return;
      case "detach":
        return this.quit(0);
      case "reload_config":
        return this.call("server.reload_config");
      case "open_notification_target":
        return this.lastNotified && store.pane(this.lastNotified) ? this.open(this.lastNotified) : undefined;
      case "next_waiting": {
        const waiting = store.agents(true).filter(({ pane }) => ["blocked", "done"].includes(store.statusOf(pane)) && pane.pane_id !== paneId);
        return waiting[0] ? this.open(waiting[0].pane.pane_id) : this.toast(tr("window.no_panes_are_waiting_for_an"));
      }
      case "previous_workspace":
      case "next_workspace": {
        const spaces = store.workspaces().filter(({ workspace_id: id }) => id === workspace?.workspace_id || !store.offline(id));
        const at = spaces.findIndex(({ workspace_id: id }) => id === workspace?.workspace_id);
        return spaces.length > 0 ? this.openWorkspace(spaces[(at + (action === "next_workspace" ? 1 : spaces.length - 1)) % spaces.length]!.workspace_id) : undefined;
      }
      case "previous_agent":
        return this.stepAgent(-1);
      case "next_agent":
        return this.stepAgent(1);
      case "new_tab":
        return this.newPane("tab");
      case "new_workspace":
        return this.newPane("workspace");
      case "new_worktree":
        return this.worktree("new");
      case "open_worktree":
        return this.worktree("open");
      case "remove_worktree":
        return this.worktree("remove");
      case "rename_workspace":
        return this.renameWorkspace(workspace?.workspace_id);
      case "close_workspace":
        return this.closeWorkspace(workspace?.workspace_id);
      case "rename_tab":
        return this.renameTab(tab?.tab_id);
      case "close_tab":
        return this.closeTab(tab?.tab_id);
      case "reopen_tab":
        return this.reopenTab();
      case "previous_tab":
        return this.stepTab(-1);
      case "next_tab":
        return this.stepTab(1);
      case "move_tab_previous":
      case "move_tab_next": {
        const tabs = store.tabsOf(workspace?.workspace_id);
        if (!tab || tabs.length < 2) return;
        return this.moveTab(tab.tab_id, (tabs.indexOf(tab) + (action === "move_tab_next" ? 1 : tabs.length - 1)) % tabs.length);
      }
      case "toggle_sidebar":
        this.collapsed = !(this.collapsed ?? store.config.ui.sidebar_start_collapsed);
        return;
      case "cycle_pane_next":
        return this.cycle(1);
      case "cycle_pane_previous":
        return this.cycle(-1);
      case "last_pane":
        return store.previousPane && store.pane(store.previousPane) ? this.open(store.previousPane) : undefined;
      case "resize_mode":
        this.mode = "resize";
        return;
    }
    if (!paneId) return;
    switch (action) {
      case "split_vertical":
        return this.newPane("right");
      case "split_horizontal":
        return this.newPane("down");
      case "close_pane":
        return this.closePane(paneId);
      case "rename_pane":
        return this.renamePane(paneId);
      case "zoom":
        return this.call("pane.zoom", { pane_id: paneId, mode: "toggle" });
      case "clear_pane":
        return this.call("pane.clear", { pane_id: paneId });
      case "edit_scrollback":
        return void this.request("pane.focus", { pane_id: paneId }).then(() => this.opened(this.request("pane.edit_scrollback", { pane_id: paneId })));
      case "copy_mode": {
        const pane = store.pane(paneId);
        this.listed = false;
        if (pane?.kind === "agent") this.talkOf(paneId).browse();
        else if (pane?.kind === "terminal") this.screenOf(paneId, 80, 24).enterCopy();
        return;
      }
      case "clone_session":
        return this.clone(paneId);
      case "clone_session_right":
        return this.clone(paneId, "right");
      case "clone_session_down":
        return this.clone(paneId, "down");
      case "clone_session_tab":
        return this.clone(paneId, "tab");
    }
  }

  private runIndexed(action: string, index: number): void {
    const { store } = this;
    if (action === "switch_tab") {
      const tab = store.tabsOf(store.view?.workspaceId)[index - 1];
      if (tab) this.openTab(tab.tab_id);
    } else if (action === "switch_workspace") {
      const space = store.workspaces()[index - 1];
      if (space) this.openWorkspace(space.workspace_id);
    } else {
      const agent = store.agents(store.config.ui.agent_panel_sort === "priority")[index - 1];
      if (agent) this.open(agent.pane.pane_id);
    }
  }

  private runCommand(command: ResolvedKeymap["commands"][number]["command"]): void {
    const { store } = this;
    const paneId = store.focusedPaneId();
    const cwd = store.cwdOf(paneId);
    const active = { ACTIVE_WORKSPACE_ID: store.view?.workspaceId, ACTIVE_TAB_ID: store.view?.tabId, ACTIVE_PANE_ID: paneId, ACTIVE_PANE_CWD: cwd };
    const env: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(active)) if (value) setEnv(env, name, value);
    switch (command.type) {
      case "shell": {
        if (isFar(paneId)) {
          const link = this.machines.at(cwd);
          if (!link) return this.toast(this.awayText(paneId), "yellow");
          const active = { workspace_id: store.view?.workspaceId ?? null, tab_id: store.view?.tabId ?? null, pane_id: paneId, pane_cwd: cwd };
          void runFar(link, command.command, active).then(({ code, said }) => {
            if (code !== 0 && said) this.toast(said, "red");
          });
          return;
        }
        const { file, args, options } = os.commandLine(command.command, { login: true });
        const child = spawn(file, args, { ...options, cwd: cwd ?? homedir(), env: { ...process.env, ...env }, detached: true, stdio: "ignore" });
        child.on("error", (error) => this.toast(error.message, "red"));
        child.unref();
        return;
      }
      case "pane":
        return void this.opened(this.request("pane.split", { target_pane_id: paneId, direction: "right", focus: store.leads(store.focusedPaneId()), cwd, command: command.command, overlay: true }));
      case "popup":
        this.ownPopupUntil = Date.now() + 5_000;
        return this.call("popup.open", { command: command.command, cwd, width: command.width, height: command.height, env });
      case "plugin_action": {
        this.ownPopupUntil = Date.now() + 5_000;
        const pane = store.pane(paneId);
        const { workspace, tab } = store.here;
        const context = {
          workspace_id: workspace?.workspace_id ?? null,
          workspace_label: workspace?.label ?? null,
          workspace_cwd: cwd,
          tab_id: tab?.tab_id ?? null,
          tab_label: tab?.label ?? null,
          focused_pane_id: paneId,
          focused_pane_cwd: cwd,
          focused_pane_agent: pane?.agent ?? null,
          focused_pane_status: pane?.agent_status ?? null,
          selected_text: (paneId && this.screens.get(paneId)?.copiedText()) || null,
          invocation_source: "keybinding",
          clicked_url: null,
          link_handler_id: null,
        };
        return void this.request("plugin.action.invoke", { action_id: command.command, context }).catch((error: Error) => this.toast(`${tr("window.couldnt_run_the_plugin_action")} · ${error.message}`, "red"));
      }
    }
  }

  private bound(combos: Combo[], prefixed: boolean): boolean {
    const ids = new Set(combos.map(comboId));
    const hits = (binding: Binding) => binding.prefix === prefixed && ids.has(comboId(binding.combo));
    for (const [action, bindings] of this.keymap.actions) {
      if (action === "remote_image_paste" || !bindings.some(hits)) continue;
      this.act(action);
      return true;
    }
    for (const [action, entries] of this.keymap.indexed) {
      const entry = entries.find(({ binding }) => hits(binding));
      if (!entry) continue;
      this.runIndexed(action, entry.index);
      return true;
    }
    const command = this.keymap.commands.find(({ bindings }) => bindings.some(hits));
    if (command) this.runCommand(command.command);
    return command !== undefined;
  }

  private take(input: Input): void {
    if (input.type === "focus") {
      this.hasFocus = input.on;
      if (input.on && this.seen && this.store.config.ui.redraw_on_focus_gained && !this.host.far) this.host.repaint();
      this.seen = true;
      this.tellShown();
      return;
    }
    if (input.type === "answer") return;
    this.lastInputAt = Date.now();
    if (input.type === "key") this.pressKey(input);
    else if (input.type === "paste") this.paste(input.text);
    else this.mouse(input);
    this.host.draw();
  }

  private paste(text: string): void {
    const layer = this.layers.at(-1);
    if (layer) return layer.paste?.(text);
    const paneId = this.popup?.info.pane_id ?? (this.narrow && this.listed ? null : this.store.focusedPaneId());
    if (!paneId) return;
    if (!this.takesImage(paneId)) return this.pasteText(paneId, text);
    const path = text === "" ? null : droppedPath(text, this.screens.has(paneId));
    if (text === "") this.pasteImage(paneId, this.readClipboard(), () => undefined);
    else if (path) this.pasteImage(paneId, droppedImage(path), () => this.pasteText(paneId, text), text);
    else this.pasteText(paneId, text);
  }

  private pasteText(paneId: string, text: string): void {
    const screen = this.screens.get(paneId);
    if (screen && this.store.offline(paneId)) return;
    if (screen) this.write(paneId, screen.paste(text));
    else this.talks.get(paneId)?.paste(text);
  }

  private readClipboard(): Promise<PastedImage | null> {
    return (this.options.clipboard ?? clipboardImage)();
  }

  private takesImage(paneId: string): boolean {
    if (this.host.far || this.only || this.screens.get(paneId)?.copy) return false;
    const kind = paneId === this.popup?.info.pane_id ? "terminal" : this.store.pane(paneId)?.kind;
    return kind === "agent" || (kind === "terminal" && isFar(paneId));
  }

  private imageKey(combos: Combo[]): boolean {
    const given = parseCombo(String(this.store.config.keys.remote_image_paste ?? "").trim());
    return given !== null && combos.some((combo) => comboId(combo) === comboId(given));
  }

  private pasteImage(paneId: string, reading: Promise<PastedImage | null>, otherwise: () => void, text = ""): void {
    if (!this.screens.has(paneId)) return this.talkOf(paneId).attachWhen(reading, text);
    const waiting: string[] = [];
    this.pasting.set(paneId, waiting);
    void (async () => {
      const image = await reading.catch(() => null);
      if (image) await this.request("client.paste_image", { pane_id: paneId, extension: image.extension, data: image.data });
      return image !== null;
    })()
      .catch((error: Error) => {
        this.toast(error.message, "red");
        return true;
      })
      .then((done) => {
        if (this.pasting.get(paneId) === waiting) this.pasting.delete(paneId);
        if (!done) otherwise();
        for (const data of waiting) this.write(paneId, data);
        this.host.draw();
      });
  }

  private write(paneId: string, data: string): void {
    const waiting = this.pasting.get(paneId);
    if (waiting) return void waiting.push(data);
    const screen = this.screens.get(paneId);
    if (screen) {
      screen.offset = 0;
      screen.selection = null;
    }
    this.conn?.notify("pane.write", { pane_id: paneId, data });
  }

  private pressKey(given: KeyPress): void {
    let key = given;
    if (this.barCtrl && key.key.length === 1) {
      key = held(key.key, { ...key.mods, ctrl: true });
      this.barCtrl = false;
    }
    const layer = this.layers.at(-1);
    if (layer) return layer.key(key);
    const combos = combosOf(key);
    const isPrefix = this.keymap.prefixes.some((prefix) => combos.some((combo) => comboId(combo) === comboId(prefix)));
    const paneId = this.popup?.info.pane_id ?? this.store.focusedPaneId();
    if (this.only) return this.keyToPane(this.only, key);
    if (this.mode === "prefix") {
      this.mode = "terminal";
      if (key.key === "esc") return;
      if (isPrefix) {
        if (paneId && this.screens.has(paneId)) this.write(paneId, bytesOf(key, false));
        return;
      }
      if (this.popup) {
        if (combos.some(({ key: name }) => name === "x" || name === "q")) this.closePopup();
        return;
      }
      this.bound(combos, true);
      return;
    }
    if (isPrefix) {
      this.mode = "prefix";
      return;
    }
    if (this.mode === "navigate") return this.navigate(key, combos);
    if (this.mode === "resize") {
      const direction = DIRECTIONS[combos[0]!.key];
      if (direction) this.act(`resize_pane_${direction}`);
      else if (["esc", "enter", "q"].includes(combos[0]!.key)) this.mode = "terminal";
      return;
    }
    if (!this.popup && this.bound(combos, false)) return;
    if (this.narrow && this.listed && !this.popup) return this.listKey(key);
    if (paneId && this.takesImage(paneId) && this.imageKey(combos)) return this.pasteImage(paneId, this.readClipboard(), () => this.keyToPane(paneId, key));
    if (paneId) this.keyToPane(paneId, key);
  }

  private keyToPane(paneId: string, key: KeyPress): void {
    const pane = this.store.pane(paneId);
    if (pane?.restore_error) {
      if (key.key === "enter") this.call("pane.restart", { pane_id: paneId });
      return;
    }
    const screen = this.screens.get(paneId);
    if (screen?.copy) return this.copyKey(screen, key);
    if (screen && this.store.offline(paneId)) return;
    if (screen) {
      if (key.key === "pageup" && key.mods.shift) return void screen.scroll(this.pageRows(paneId));
      if (key.key === "pagedown" && key.mods.shift) return void screen.scroll(-this.pageRows(paneId));
      return this.write(paneId, bytesOf(key, screen.applicationCursor));
    }
    if (pane?.kind === "plugin") return this.pages.get(paneId)?.key(key);
    this.talks.get(paneId)?.key(key);
  }

  private pageRows(paneId: string): number {
    return Math.max(1, (this.places.find((place) => place.paneId === paneId)?.inner.height ?? 10) - 1);
  }

  private listKey({ key, text: given, mods }: KeyPress): void {
    const text = latinOf(given) ?? given;
    if (key === "up" || text === "k" || (key === "tab" && mods.shift)) this.list.move(-1);
    else if (key === "down" || text === "j" || key === "tab") this.list.move(1);
    else if (key === "pageup") this.list.move(-6);
    else if (key === "pagedown") this.list.move(6);
    else if (key === "enter" || text === " ") this.list.run();
    else if (/^[1-9]$/.test(text)) this.list.number(Number(text));
    else if (text === "/" || text === "g") this.openGoto();
    else if (text === "?") this.openHelp();
    else if (key === "esc" || key === "backspace") this.toggleList();
    else if (mods.ctrl && (key === "c" || key === "d")) this.toast(tr("tui.detach_hint", { key: this.keymap.prefixLabel }));
  }

  private navigate(key: KeyPress, combos: Combo[]): void {
    const spaces = this.store.workspaces().filter(({ workspace_id: id }) => !this.store.offline(id));
    const at = spaces.findIndex(({ workspace_id: id }) => id === this.sidebar.chosen);
    const hits = (field: string) => this.keymap.navigate.get(field)?.some(({ combo }) => combos.some((each) => comboId(each) === comboId(combo)));
    const move = (delta: number) => (this.sidebar.chosen = spaces[(at + delta + spaces.length) % spaces.length]?.workspace_id ?? null);
    const leave = () => {
      this.mode = "terminal";
      this.sidebar.chosen = null;
    };
    if (key.key === "esc") return leave();
    if (hits("navigate_workspace_up")) return void move(-1);
    if (hits("navigate_workspace_down")) return void move(1);
    for (const direction of ["left", "down", "up", "right"]) if (hits(`navigate_pane_${direction}`)) return this.act(`focus_pane_${direction}`);
    if (key.key === "enter") {
      const chosen = this.sidebar.chosen;
      leave();
      return chosen ? this.openWorkspace(chosen) : undefined;
    }
    if (/^[1-9]$/.test(key.text)) {
      leave();
      return this.runIndexed("switch_workspace", Number(key.text));
    }
    if (key.key === "tab" || key.key === "left" || key.key === "right") return this.stepTab(key.mods.shift || key.key === "left" ? -1 : 1);
    leave();
    this.bound(combos, true);
  }

  private copyKey(screen: PaneScreen, { key, mods, text }: KeyPress): void {
    const copy = screen.copy!;
    if (copy.typing !== null) {
      if (key === "esc") copy.typing = null;
      else if (key === "enter") {
        const query = copy.typing;
        copy.typing = null;
        if (query) screen.search(query, copy.forward);
      } else if (key === "backspace") copy.typing = copy.typing.slice(0, -1);
      else if (text) copy.typing += text;
      return;
    }
    const half = Math.max(1, Math.floor(this.pageRows(screen.paneId) / 2));
    if (mods.ctrl) {
      if (key === "u" || key === "b") screen.moveCopy(key === "u" ? -half : -half * 2, 0);
      else if (key === "d" || key === "f") screen.moveCopy(key === "d" ? half : half * 2, 0);
      else if (key === "c") screen.leaveCopy();
      return;
    }
    const yank = () => {
      const said = screen.copiedText();
      if (said) this.copy(said);
      screen.leaveCopy();
    };
    const letter = latinOf(key) ?? key;
    switch (mods.shift && /^[a-z]$/.test(letter) ? letter.toUpperCase() : letter) {
      case "esc":
        if (copy.anchor) copy.anchor = null;
        else screen.leaveCopy();
        return;
      case "q":
        return screen.leaveCopy();
      case "h":
      case "left":
        return screen.moveCopy(0, -1);
      case "l":
      case "right":
        return screen.moveCopy(0, 1);
      case "k":
      case "up":
        return screen.moveCopy(-1, 0);
      case "j":
      case "down":
        return screen.moveCopy(1, 0);
      case "pageup":
        return screen.moveCopy(-half * 2, 0);
      case "pagedown":
        return screen.moveCopy(half * 2, 0);
      case "w":
        return screen.copyTo("next_word_start");
      case "b":
        return screen.copyTo("previous_word_start");
      case "e":
        return screen.copyTo("next_word_end");
      case "W":
        return screen.copyTo("next_big_word_start");
      case "B":
        return screen.copyTo("previous_big_word_start");
      case "E":
        return screen.copyTo("next_big_word_end");
      case "0":
      case "home":
        return screen.copyTo("start");
      case "$":
      case "end":
        return screen.copyTo("end");
      case "^":
        return screen.copyTo("first");
      case "g":
        return screen.copyTo("top");
      case "G":
        return screen.copyTo("bottom");
      case "{":
        return screen.copyTo("paragraph-up");
      case "}":
        return screen.copyTo("paragraph-down");
      case "/":
      case "?":
        copy.forward = key === "/";
        copy.typing = "";
        return;
      case "n":
        return screen.nextMatch(1);
      case "N":
        return screen.nextMatch(-1);
      case "v":
      case " ":
        copy.lines = false;
        copy.anchor = copy.anchor ? null : { ...copy.cursor };
        return;
      case "V":
        copy.lines = true;
        copy.anchor ??= { ...copy.cursor };
        return;
      case "y":
      case "enter":
        return yank();
    }
  }

  private mouse(mouse: MousePress): void {
    const { action, x, y, button } = mouse;
    if (this.dragging && action !== "down" && action !== "wheel") return this.drag(mouse);
    const layer = this.layers.at(-1);
    if (layer) {
      const bar = this.narrow && !this.only && y === this.host.rows - 1 && action === "up" ? this.hits.findLast(({ rect }) => inside(rect, x, y)) : undefined;
      return bar ? bar.run(mouse) : layer.mouse(mouse);
    }
    const popup = this.popup;
    if (popup?.rect && popup.info.pane_id && inside(popup.rect, x, y)) return this.terminalMouse(wholePlace(popup.info.pane_id, popup.rect), mouse);
    if (this.sideEdge === x && action === "down" && button === "left" && !popup) return this.grabSidebar();
    const hit = this.hits.findLast(({ rect }) => inside(rect, x, y));
    if (hit) {
      if (action === "wheel") return hit.wheel?.(mouse.direction === "up");
      if (action === "down" && button === "left" && hit.tabId) {
        this.dragging = { kind: "tab", tabId: hit.tabId };
        return;
      }
      if (action !== "up") return;
      if (button === "right") return hit.menu?.(mouse);
      return hit.run(mouse);
    }
    if (popup) return;
    const divider = action === "down" ? this.dividers.find(({ rect }) => inside(rect, x, y)) : undefined;
    if (divider && button === "left") {
      this.dragging = { kind: "divider", divider };
      return;
    }
    const place = this.places.find(({ outer }) => inside(outer, x, y));
    if (!place) return;
    if (action === "down" && place.paneId !== this.store.focusedPaneId()) this.open(place.paneId);
    if (place.bar && inside(place.bar, x, y)) return this.grabBar(place, mouse);
    if (!inside(place.inner, x, y)) return;
    const pane = this.store.pane(place.paneId);
    if (button === "right" && pane?.kind === "agent") return action === "up" ? this.paneMenu(place.paneId) : undefined;
    if (pane?.kind === "terminal") return this.terminalMouse(place, mouse);
    if (pane?.kind === "plugin") return action === "wheel" ? this.pages.get(place.paneId)?.mouse(mouse, this.store.config.ui.mouse_scroll_lines) : button === "right" && action === "up" ? this.paneMenu(place.paneId) : undefined;
    const view = this.talks.get(place.paneId);
    if (action === "wheel") return void view?.mouse(mouse, this.store.config.ui.mouse_scroll_lines);
    if (mouse.mods.ctrl && button === "left" && view && inside(view.talkArea, x, y)) {
      const url = action === "up" && this.lastGrid ? view.linkAt(this.lastGrid, x, y) : null;
      if (url) this.openLink(place.paneId, url);
      return;
    }
    if (action === "down" && view && inside(view.talkArea, x, y)) this.dragging = { kind: "text", place, from: { x, y }, to: { x, y }, moved: false };
    else if (action === "up") view?.mouse(mouse, 1);
  }

  private grabSidebar(): void {
    const now = Date.now();
    if (now - this.sideAt < TWICE_MS) {
      this.sideWidth = null;
      this.kept.save({ sidebar_width: undefined });
      this.sideAt = 0;
      return;
    }
    this.sideAt = now;
    this.dragging = { kind: "sidebar" };
  }

  private grabBar(place: PanePlace, { action, button, y, direction }: MousePress): void {
    const screen = this.screens.get(place.paneId);
    if (!screen) return;
    if (action === "wheel") return void screen.scroll(direction === "up" ? this.store.config.ui.mouse_scroll_lines : -this.store.config.ui.mouse_scroll_lines);
    const thumb = thumbOf(screen.scrolled(place.bar!.height), place.bar!.height);
    if (action !== "down" || button !== "left" || !thumb) return;
    const at = y - place.bar!.y - thumb.top;
    const held = at >= 0 && at < thumb.length;
    this.dragging = { kind: "bar", place, grab: held ? at : Math.floor(thumb.length / 2) };
    if (!held) this.dragBar(y);
  }

  private dragBar(y: number): void {
    if (this.dragging?.kind !== "bar") return;
    const { place, grab } = this.dragging;
    const screen = this.screens.get(place.paneId);
    if (screen) screen.offset = offsetAt(screen.scrolled(place.bar!.height), place.bar!.height, y - place.bar!.y - grab);
  }

  private terminalMouse(place: PanePlace, mouse: MousePress): void {
    const { action, button, direction, x, y, mods } = mouse;
    const screen = this.screens.get(place.paneId);
    if (!screen) return;
    const cell = screen.cellAt(place.inner, x, y);
    const modifiers = (mods.shift ? 4 : 0) + (mods.alt ? 8 : 0) + (mods.ctrl ? 16 : 0);
    if (action === "wheel") {
      const up = direction === "up";
      const lines = this.store.config.ui.mouse_scroll_lines;
      if (screen.copy) return screen.moveCopy(up ? -lines : lines, 0);
      if (screen.tracksMouse) return void this.conn?.notify("pane.write", { pane_id: place.paneId, data: screen.mouse((up ? 64 : 65) + modifiers, cell.x, cell.y, false) });
      if (screen.alternate) return this.write(place.paneId, bytesOf(press(up ? "up" : "down"), screen.applicationCursor).repeat(lines));
      screen.scroll(up ? lines : -lines);
      return;
    }
    if (mods.ctrl && button === "left") {
      const url = screen.linkAt(screen.pointAt(place.inner, x, y));
      if (url) {
        if (action === "up") this.openLink(place.paneId, url);
        return;
      }
    }
    const code = { left: 0, middle: 1, right: 2, none: 3 }[button] + modifiers;
    if (screen.tracksMouse && !mods.shift && !screen.copy) {
      if (action === "down" || action === "up") this.conn?.notify("pane.write", { pane_id: place.paneId, data: screen.mouse(code, cell.x, cell.y, action === "up") });
      if (action === "down") this.dragging = { kind: "program", paneId: place.paneId };
      return;
    }
    if (button === "right") return action === "up" ? this.paneMenu(place.paneId) : undefined;
    if (action !== "down" || button !== "left") return;
    const now = Date.now();
    const twice = now - this.lastClick.at < TWICE_MS && this.lastClick.x === x && this.lastClick.y === y;
    this.lastClick = { at: now, x, y };
    screen.selection = null;
    if (twice) {
      screen.selectWord(screen.pointAt(place.inner, x, y));
      const said = screen.copiedText();
      if (said && this.store.config.ui.copy_on_select) this.copy(said);
      return;
    }
    this.dragging = { kind: "text", place, from: { x, y }, to: { x, y }, moved: false };
  }

  private browse(url: string): boolean {
    const opener = isWebAddress(url) ? os.opener(url) : null;
    if (!opener) return false;
    const child = spawn(opener.file, opener.args, { ...opener.options, detached: true, stdio: "ignore" });
    child.on("error", (error) => this.toast(error.message, "red"));
    child.unref();
    return true;
  }

  private get opens(): boolean {
    return !this.host.far && os.opener("https://localhost") !== null;
  }

  private visit(url: string): void {
    if (!isWebAddress(url) || (!this.host.far && this.browse(url))) return;
    this.host.copy(url);
    this.toast(tr("tui.link_copied", { url }), "teal", null, 6_000);
  }

  private openLink(paneId: string, url: string): void {
    void this.request("pane.link.activate", { pane_id: paneId, url }).then(
      ({ handled }) => {
        if (!handled) this.visit(url);
      },
      (error: Error) => this.toast(error.message, "red"),
    );
  }

  private drag(mouse: MousePress): void {
    const { action, x, y } = mouse;
    const dragging = this.dragging!;
    if (dragging.kind === "bar") this.dragBar(y);
    if (action === "up") this.dragging = null;
    if (dragging.kind === "bar") return;
    if (dragging.kind === "sidebar") {
      const { sidebar_min_width: least, sidebar_max_width: most } = this.store.config.ui;
      const width = Math.max(least, Math.min(most, x + 1));
      if (action !== "up") this.sideWidth = width;
      else if (this.sideWidth !== null) this.kept.save({ sidebar_width: this.sideWidth });
      return;
    }
    if (dragging.kind === "divider") {
      const { area, direction, path } = dragging.divider;
      const ratio = Math.max(0.05, Math.min(0.95, direction === "right" ? (x - area.x + 0.5) / area.width : (y - area.y + 0.5) / area.height));
      return this.call("layout.set_split_ratio", { tab_id: this.store.view?.tabId, path, ratio });
    }
    if (dragging.kind === "tab") {
      if (action !== "up") return;
      const hit = this.hits.findLast(({ rect }) => inside(rect, x, y));
      this.dragging = dragging;
      if (hit) (mouse.button === "right" ? hit.menu : hit.run)?.(mouse);
      this.dragging = null;
      return;
    }
    if (dragging.kind === "program") {
      const screen = this.screens.get(dragging.paneId);
      const place = this.places.find(({ paneId }) => paneId === dragging.paneId)?.inner ?? this.popup?.rect;
      if (!screen || !place) return;
      const cell = screen.cellAt(place, x, y);
      const code = { left: 0, middle: 1, right: 2, none: 0 }[mouse.button];
      if (action === "up" || screen.tracksDrag) this.conn?.notify("pane.write", { pane_id: dragging.paneId, data: screen.mouse(code + (action === "up" ? 0 : 32), cell.x, cell.y, action === "up") });
      return;
    }
    const { place, from } = dragging;
    const { inner } = place;
    dragging.to = { x: Math.max(inner.x, Math.min(inner.x + inner.width - 1, x)), y: Math.max(inner.y, Math.min(inner.y + inner.height - 1, y)) };
    dragging.moved ||= dragging.to.x !== from.x || dragging.to.y !== from.y;
    const screen = this.screens.get(place.paneId);
    if (screen) {
      if (!dragging.moved) return;
      screen.selection = { from: screen.pointAt(inner, from.x, from.y), to: screen.pointAt(inner, dragging.to.x, dragging.to.y) };
      if (y < inner.y) screen.scroll(1);
      else if (y >= inner.y + inner.height) screen.scroll(-1);
      if (action === "up" && this.store.config.ui.copy_on_select) this.copy(screen.copiedText() ?? "");
      return;
    }
    if (action !== "up") return;
    if (!dragging.moved) return void this.talks.get(place.paneId)?.mouse(mouse, 1);
    const grid = this.lastGrid;
    if (!grid || !this.store.config.ui.copy_on_select) return;
    const [a, b] = from.y < dragging.to.y || (from.y === dragging.to.y && from.x <= dragging.to.x) ? [from, dragging.to] : [dragging.to, from];
    const lines: string[] = [];
    for (let row = a.y; row <= b.y; row += 1) {
      const left = row === a.y ? a.x : inner.x;
      const right = row === b.y ? b.x : inner.x + inner.width - 1;
      lines.push(grid.text.slice(row * grid.cols + left, row * grid.cols + right + 1).join("").trimEnd());
    }
    this.copy(lines.join("\n"));
  }
}
