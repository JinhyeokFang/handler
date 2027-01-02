import { EventEmitter } from "node:events";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { type Dial, type FarProcess, LineReader, readLines, recordError, requestOnce, type EventEnvelope, type LayoutNode, type PaneInfo, type ResponseResult, type SessionSnapshot, type TabInfo, type TabLayoutEvent, type WorkspaceInfo } from "../index.js";
import type { Peer, PeerEvents } from "./peer.js";
import type { JoinedState } from "./state.js";

const FOLLOWED = [
  "workspace.created",
  "workspace.updated",
  "workspace.metadata_updated",
  "workspace.renamed",
  "workspace.moved",
  "workspace.reordered",
  "workspace.closed",
  "workspace.focused",
  "tab.created",
  "tab.closed",
  "tab.focused",
  "tab.renamed",
  "tab.moved",
  "pane.created",
  "pane.closed",
  "pane.updated",
  "pane.focused",
  "pane.moved",
  "pane.exited",
  "pane.agent_detected",
  "layout.updated",
];
const MOST_SCREENS = 12;
const HISTORY_LINES = 1000;
const LOOK_MS = 2_000;
const REOPEN_MS = 3_000;

type Params = Record<string, unknown>;
type OpenScreen = (paneId: string, cols: number, rows: number, takeover: boolean) => Promise<FarProcess>;
type Rect = { x: number; y: number; width: number; height: number };
type HerdrLayout = SessionSnapshot["layouts"][number];

interface Screen {
  cols: number;
  rows: number;
  child: FarProcess | null;
  waiting: Params[];
  drawn: boolean;
  shown: string;
  late: string[] | null;
  used: number;
}

function inside(rect: Rect, area: Rect): boolean {
  return rect.x >= area.x && rect.y >= area.y && rect.x + rect.width <= area.x + area.width && rect.y + rect.height <= area.y + area.height;
}

export function treeOf(layout: HerdrLayout): LayoutNode {
  const build = (area: Rect, panes: HerdrLayout["panes"], splits: HerdrLayout["splits"]): LayoutNode => {
    const split = splits.reduce<HerdrLayout["splits"][number] | null>((best, each) => (inside(each.rect, area) && (!best || each.rect.width * each.rect.height > best.rect.width * best.rect.height) ? each : best), null);
    if (!split || panes.length < 2) return { type: "pane", pane_id: panes[0]?.pane_id ?? null };
    const across = split.direction === "right";
    const cut = across ? split.rect.x + split.rect.width * split.ratio : split.rect.y + split.rect.height * split.ratio;
    const before = ({ x, y, width, height }: Rect) => (across ? x + width / 2 : y + height / 2) < cut;
    const others = splits.filter((each) => each !== split);
    const [first, second] = [panes.filter(({ rect }) => before(rect)), panes.filter(({ rect }) => !before(rect))];
    if (first.length === 0 || second.length === 0) return { type: "pane", pane_id: panes[0]!.pane_id };
    return { type: "split", direction: split.direction, ratio: split.ratio, first: build(split.rect, first, others.filter(({ rect }) => before(rect))), second: build(split.rect, second, others.filter(({ rect }) => !before(rect))) };
  };
  return build(layout.area, layout.panes, layout.splits);
}

export function stateOf(snapshot: SessionSnapshot, layouts: TabLayoutEvent[]): JoinedState {
  const kinds = { kind: "terminal" as const };
  return {
    type: "client_state",
    snapshot: {
      ...snapshot,
      workspaces: snapshot.workspaces.map((workspace): WorkspaceInfo => ({ ...workspace, kind: "team" })),
      tabs: snapshot.tabs.map((tab): TabInfo => ({ ...tab })),
      panes: snapshot.panes.map((pane): PaneInfo => ({ ...pane, ...kinds })),
    },
    tab_layouts: layouts,
  };
}

export class HerdrPeer extends EventEmitter<PeerEvents> implements Peer {
  private readonly screens = new Map<string, Screen>();
  private readonly statuses = new Map<string, string>();
  private readonly timer: NodeJS.Timeout;
  private uses = 0;
  private closed = false;

  private constructor(
    private readonly path: string,
    private readonly events: Duplex,
    private readonly openScreen: OpenScreen,
    private readonly dial: Dial,
  ) {
    super();
    readLines(events, "herdr events", (line) => {
      const message = JSON.parse(line) as Partial<EventEnvelope> & { error?: { message: string } };
      if (message.error) return this.close();
      if (message.event) this.emit("event", { event: message.event, data: message.data ?? {} });
    });
    events.on("error", () => undefined);
    events.on("close", () => this.close());
    this.timer = setInterval(() => void this.lookAtAgents(), LOOK_MS);
    this.timer.unref();
  }

  static open(path: string, openScreen: OpenScreen, dial: Dial = (each) => connect(each)): Promise<HerdrPeer> {
    return new Promise((resolve, reject) => {
      const socket = dial(path);
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.off("error", reject);
        socket.write(`${JSON.stringify({ id: "joined:events", method: "events.subscribe", params: { subscriptions: FOLLOWED.map((type) => ({ type })) } })}\n`);
        resolve(new HerdrPeer(path, socket, openScreen, dial));
      });
    });
  }

  async request(method: string, params: Params = {}): Promise<ResponseResult> {
    if (method === "client.attach" || method === "client.state") return (await this.state()) as unknown as ResponseResult;
    if (method === "pane.redraw") {
      this.screens.get(String(params.pane_id))?.child?.kill();
      return { type: "ok" };
    }
    return requestOnce(method, params, this.path, this.dial);
  }

  notify(method: string, params: Params): void {
    const paneId = String(params.pane_id ?? "");
    if (method === "pane.set_size") return this.size(paneId, Number(params.cols), Number(params.rows));
    if (method === "pane.write") this.tell(paneId, params.encoding === "binary" ? { type: "terminal.input", bytes: Buffer.from(String(params.data), "latin1").toString("base64") } : { type: "terminal.input", text: params.data });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.events.destroy();
    for (const paneId of [...this.screens.keys()]) this.leave(paneId);
    this.emit("close");
  }

  private async snapshot(): Promise<SessionSnapshot> {
    const answer = (await requestOnce("session.snapshot", {}, this.path, this.dial)) as unknown as { snapshot: SessionSnapshot };
    return answer.snapshot;
  }

  private async state(): Promise<JoinedState> {
    const snapshot = await this.snapshot();
    this.remember(snapshot);
    const layouts = snapshot.layouts.map((layout): TabLayoutEvent => ({ workspace_id: layout.workspace_id, tab_id: layout.tab_id, focused_pane_id: layout.focused_pane_id, zoomed: layout.zoomed, root: treeOf(layout) }));
    const exported = await Promise.all(
      snapshot.layouts
        .filter(({ zoomed }) => zoomed)
        .map(async ({ tab_id: tab }) => ({ tab, answer: (await requestOnce("layout.export", { tab_id: tab }, this.path, this.dial).catch(() => null)) as unknown as { layout?: { root: LayoutNode } } | null })),
    );
    for (const { tab, answer } of exported) {
      const root = answer?.layout?.root;
      if (root) layouts.find((layout) => layout.tab_id === tab)!.root = root;
    }
    const live = new Set(snapshot.panes.map((pane) => pane.pane_id));
    for (const paneId of [...this.screens.keys()]) if (!live.has(paneId)) this.leave(paneId);
    return stateOf(snapshot, layouts);
  }

  private remember(snapshot: SessionSnapshot): { pane_id: string; workspace_id: string; agent_status: string }[] {
    const changed = snapshot.panes.filter((pane) => this.statuses.has(pane.pane_id) && this.statuses.get(pane.pane_id) !== pane.agent_status);
    this.statuses.clear();
    for (const pane of snapshot.panes) this.statuses.set(pane.pane_id, pane.agent_status);
    return changed;
  }

  private async lookAtAgents(): Promise<void> {
    const snapshot = await this.snapshot().catch(() => null);
    if (!snapshot || this.closed) return;
    for (const { pane_id, workspace_id, agent_status } of this.remember(snapshot)) this.emit("event", { event: "pane_agent_status_changed", data: { type: "pane_agent_status_changed", pane_id, workspace_id, agent_status } });
  }

  private size(paneId: string, cols: number, rows: number): void {
    if (!(cols > 0 && rows > 0)) return;
    const screen = this.screens.get(paneId);
    if (screen) {
      screen.used = ++this.uses;
      if (screen.cols === cols && screen.rows === rows) return;
      Object.assign(screen, { cols, rows });
      return this.tell(paneId, { type: "terminal.resize", cols, rows });
    }
    if (this.screens.size >= MOST_SCREENS) {
      const [oldest] = [...this.screens].sort(([, a], [, b]) => a.used - b.used);
      if (oldest) this.leave(oldest[0]);
    }
    this.screens.set(paneId, { cols, rows, child: null, waiting: [], drawn: false, shown: "", late: null, used: ++this.uses });
    void this.draw(paneId);
  }

  private async draw(paneId: string, takeover = true): Promise<void> {
    const screen = this.screens.get(paneId);
    if (!screen) return;
    let past = await this.past(paneId, screen);
    const child = await this.openScreen(paneId, screen.cols, screen.rows, takeover);
    if (this.closed || this.screens.get(paneId) !== screen) return void child.kill();
    screen.child = child;
    screen.drawn = false;
    screen.late = null;
    const reader = new LineReader((line) => {
      if (!line.startsWith("{")) return;
      const frame = JSON.parse(line) as { type: string; bytes?: string; full?: boolean; width?: number; height?: number };
      if (frame.type !== "terminal.frame" || !frame.bytes) return;
      const data = Buffer.from(frame.bytes, "base64").toString("utf8");
      if (screen.late) return void screen.late.push(data);
      const size = `${frame.width}x${frame.height}`;
      const resized = screen.drawn && frame.full === true && size !== screen.shown;
      if (frame.full) screen.shown = size;
      if (screen.drawn && !resized) return void this.emit("event", { event: "pane_output", data: { type: "pane_output", pane_id: paneId, data } });
      screen.drawn = true;
      const show = (frames: string[]) => this.emit("event", { event: "pane_screen", data: { type: "pane_screen", pane_id: paneId, data: [past, ...frames].join(""), cols: screen.cols, rows: screen.rows } });
      if (!resized) return void show([data]);
      const frames = [data];
      screen.late = frames;
      void this.past(paneId, screen).then((read) => {
        if (this.closed || screen.late !== frames) return;
        screen.late = null;
        past = read;
        show(frames);
      });
    });
    child.stdout!.on("data", (chunk: Buffer) => {
      try {
        reader.push(chunk);
      } catch (error) {
        recordError("herdr screen", error);
        child.kill();
      }
    });
    child.stderr!.resume();
    child.stdin!.on("error", () => undefined);
    child.on("error", () => undefined);
    child.on("close", () => {
      if (this.closed || this.screens.get(paneId) !== screen || screen.child !== child) return;
      screen.child = null;
      setTimeout(() => {
        if (!this.closed && this.screens.get(paneId) === screen) void this.draw(paneId, false);
      }, REOPEN_MS).unref();
    });
    for (const message of screen.waiting.splice(0)) this.tell(paneId, message);
  }

  private async past(paneId: string, { rows }: Screen): Promise<string> {
    const read = (await requestOnce("pane.read", { pane_id: paneId, source: "recent", lines: HISTORY_LINES, format: "ansi", strip_ansi: false }, this.path, this.dial).catch(() => null)) as unknown as { read?: { text?: string } } | null;
    const history = (read?.read?.text ?? "").split(/\r?\n/).slice(0, -rows);
    return history.length > 0 ? `${history.join("\r\n")}\x1b[0m${"\r\n".repeat(rows)}` : "";
  }

  private tell(paneId: string, message: Params): void {
    const screen = this.screens.get(paneId);
    if (!screen) return;
    if (screen.child) screen.child.stdin!.write(`${JSON.stringify(message)}\n`);
    else screen.waiting.push(message);
  }

  private leave(paneId: string): void {
    const screen = this.screens.get(paneId);
    this.screens.delete(paneId);
    screen?.child?.kill();
  }
}
