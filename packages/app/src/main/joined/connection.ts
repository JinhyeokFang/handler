import { EventEmitter } from "node:events";
import { ApiError, type EventEnvelope, type PluginPaneInfo, type PopupInfo, type ResponseResult } from "@handler/shared";
import { nameAll, nameId, nameTop, ownAll, placeOfId, placesIn } from "./names.js";
import { shapeChats, shapeEvent, shapeSessions, shapeState } from "./shape.js";
import type { FarPlace, FarPlaces, Peer, PeerEvents } from "./peer.js";
import { joinStates, namedState, panesIn, type JoinedState } from "./state.js";

const OUTPUT = new Set(["pane_output", "pane_screen", "pane_limit"]);
const PLUGIN_POPUP = "popup.open";
const CALLS = new Set(["plugin_pane_call_output", "plugin_pane_call_finished"]);
const FOCUSES = new Set(["pane.focus", "tab.focus", "workspace.focus"]);
const OPENS = new Set(["workspace.create", "tab.create", "tab.reopen", "worktree.create", "worktree.open", "pane.split", "agent.ui.open", "agent.ui.fork", "plugin.pane.open"]);
const FOLLOWS_FOCUS = /^(?:workspace\.create$|tab\.|pane\.|layout\.|popup\.|side\.|worktree\.|agent\.ui\.(?:open|fork)$|plugin\.pane\.open$)/;
const STATE = new Set(["client.attach", "client.state"]);
const SHOWN = "client.shown_panes.set";
const ASK_FAR_MS = 3_000;

const newest = (rows: Record<string, unknown>[], key: string) => rows.sort((a, b) => (a[key]! < b[key]! ? 1 : a[key]! > b[key]! ? -1 : 0));

const GATHERED: Record<string, (here: ResponseResult, far: ResponseResult[], params: Record<string, unknown>) => ResponseResult> = {
  "ext.conversation.search": (here, far) => ({ ...here, results: newest([...(here.results as Params[]), ...far.flatMap((each) => each.results as Params[])], "last_at"), total: [here, ...far].reduce((sum, each) => sum + Number(each.total), 0) }),
  "ext.agent.sessions": (here, far, { limit }) => ({ ...here, sessions: newest([...(here.sessions as Params[]), ...far.flatMap((each) => each.sessions as Params[])], "modified_ms").slice(0, typeof limit === "number" ? limit : undefined) }),
};
const FOUND: Record<string, (answer: ResponseResult) => Params> = {
  "ext.conversation.search": ({ results, total }) => ({ results: shapeChats(results), total: typeof total === "number" && Number.isFinite(total) ? total : 0 }),
  "ext.agent.sessions": ({ sessions }) => ({ sessions: shapeSessions(sessions) }),
};
const FOR_PANE = "for_pane_id";
const HERE = "here";
const HELD_EVENTS = 20_000;
const RETRY_MS = 1_000;

type Params = Record<string, unknown>;

const isPlugin = (value: unknown): value is PluginPaneInfo => typeof value === "object" && value !== null;

export interface Words {
  offline(label: string): string;
  mixed(): string;
}

export interface FarSeat {
  active: string | null;
  states: Map<string, JoinedState>;
  labels: Map<string, string>;
}

export const farSeat = (): FarSeat => ({ active: null, states: new Map(), labels: new Map() });

class Guest {
  peer: Peer | null = null;
  state: JoinedState | null = null;
  opening = false;
  known = new Set<string>();
  popups = new Set<string>();
  calls = new Set<string>();
  asked: { plugin: PluginPaneInfo }[] = [];
  order: string[] = [];
  private raw: JoinedState | null = null;
  private name = "";
  held: EventEnvelope[] = [];
  private refreshing: Promise<void> | null = null;
  private again = false;

  constructor(
    readonly place: FarPlace,
    private readonly seat: FarSeat,
  ) {
    const kept = seat.states.get(this.id);
    if (kept) this.take(kept);
  }

  get id(): string {
    return this.place.info.id;
  }

  renamed(): void {
    if (this.raw && this.name !== this.place.info.name) this.take(this.raw);
  }

  take(state: JoinedState): void {
    this.raw = state;
    this.seat.states.set(this.id, state);
    this.name = this.place.info.name;
    this.order = state.snapshot.workspaces.map((workspace) => nameId(this.place.info, workspace.workspace_id));
    this.state = namedState(this.place.info, state);
  }

  look({ pane_id: pane, tab_id: tab, workspace_id: workspace }: Params): boolean {
    const snapshot = this.state?.snapshot;
    const tabId = snapshot?.panes.find((each) => each.pane_id === pane)?.tab_id ?? tab;
    const workspaceId = snapshot?.tabs.find((each) => each.tab_id === tabId)?.workspace_id ?? workspace;
    if (!snapshot?.workspaces.some((each) => each.workspace_id === workspaceId)) return false;
    this.state = {
      ...this.state!,
      snapshot: { ...snapshot, focused_workspace_id: workspaceId as string, workspaces: snapshot.workspaces.map((each) => (each.workspace_id === workspaceId && tabId ? { ...each, active_tab_id: tabId as string } : each)) },
    };
    return true;
  }

  refresh(): Promise<void> {
    if (!this.peer) return Promise.resolve();
    this.again = true;
    this.refreshing ??= (async () => {
      try {
        while (this.again && this.peer) {
          this.again = false;
          const peer = this.peer;
          const answer = await peer.request("client.state");
          if (this.peer === peer) this.take(shapeState(answer));
        }
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }
}

export class JoinedConnection extends EventEmitter<PeerEvents> implements Peer {
  private readonly guests = new Map<string, Guest>();
  private localWorkspaces = 0;
  private attached = false;
  private closed = false;
  private readonly onPlaces = () => this.follow();

  constructor(
    private readonly here: Peer,
    private readonly places: FarPlaces,
    private readonly words: Words,
    private readonly seat: FarSeat = farSeat(),
  ) {
    super();
    here.on("event", (event) => this.emit("event", { ...event, from: HERE }));
    here.on("close", () => {
      this.leave();
      this.emit("close");
    });
  }

  private get active(): string | null {
    return this.seat.active;
  }

  private set active(place: string | null) {
    this.seat.active = place;
  }

  async request(method: string, params: Params = {}): Promise<ResponseResult> {
    if (STATE.has(method)) return this.joined(method, params);
    const guest = this.guestFor(method, params);
    const gather = guest ? undefined : GATHERED[method];
    if (gather && this.guests.size > 0 && !placesIn(params).herePath) return this.gathered(method, params, gather);
    if (guest && !guest.peer && FOCUSES.has(method) && guest.look(params)) {
      this.active = guest.id;
      this.tell("machine_updated");
      return { type: "ok" };
    }
    const before = this.active;
    const asked = guest && method === PLUGIN_POPUP && isPlugin(params.plugin) ? { plugin: { ...params.plugin, placement: "popup" as const } } : null;
    if (asked) guest!.asked.push(asked);
    const chooses = FOCUSES.has(method) || params.focus === true || (OPENS.has(method) && params.focus !== false);
    if (chooses) this.active = guest?.id ?? null;
    try {
      if (!guest) {
        const result = await this.here.request(method, this.sent(null, method, params));
        if (before !== this.active) this.tell("machine_updated");
        return result;
      }
      const { info } = guest.place;
      if (method === "plugin.pane.call" && typeof params.call_id === "string") guest.calls.add(params.call_id);
      const result = await this.peerOf(guest).request(method, this.sent(guest, method, params));
      if (chooses) {
        await guest.refresh();
        this.tell("machine_updated");
      }
      if (FOUND[method]) return this.found(guest, method, result);
      return nameAll(info, result, !method.startsWith("agent.ui."));
    } catch (error) {
      if (chooses && this.active === (guest?.id ?? null)) this.active = before;
      throw error;
    } finally {
      if (asked) guest!.asked = guest!.asked.filter((each) => each !== asked);
    }
  }

  notify(method: string, params: Params): void {
    if (method === SHOWN) return this.tellShown(params.pane_ids as string[]);
    let guest: Guest | null;
    try {
      guest = this.guestFor(method, params);
    } catch {
      return;
    }
    if (!guest) return this.here.notify(method, params);
    guest.peer?.notify(method, ownAll(guest.place.info, params));
  }

  private async gathered(method: string, params: Params, gather: (typeof GATHERED)[string]): Promise<ResponseResult> {
    const far = [...this.guests.values()].flatMap((guest) => {
      const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), ASK_FAR_MS).unref());
      const asked = guest.peer
        ?.request(method, params)
        .then((result) => this.found(guest, method, result))
        .catch(() => null);
      return asked ? [Promise.race([asked, late])] : [];
    });
    const [here, others] = await Promise.all([this.here.request(method, params), Promise.all(far)]);
    return gather(here, others.filter((each) => each !== null), params);
  }

  private found({ place: { info } }: Guest, method: string, result: ResponseResult): ResponseResult {
    const shaped = nameAll(info, FOUND[method]!(result));
    for (const rows of Object.values(shaped)) if (Array.isArray(rows)) for (const row of rows as Params[]) row.machine = { id: info.id, name: info.name };
    return { ...shaped, type: result.type };
  }

  close(): void {
    this.leave();
    this.here.close();
  }

  private leave(): void {
    if (this.closed) return;
    this.closed = true;
    this.places.off("changed", this.onPlaces);
    for (const guest of this.guests.values()) guest.peer?.close();
    this.guests.clear();
  }

  private async joined(method: string, params: Params): Promise<ResponseResult> {
    const here = (await this.here.request(method, params)) as unknown as JoinedState;
    this.localWorkspaces = here.snapshot.workspaces.length;
    if (method === "client.attach" && !this.attached) {
      this.attached = true;
      this.places.on("changed", this.onPlaces);
      this.follow();
    }
    const guests = [...this.guests.values()].filter((guest) => guest.state !== null);
    const answer = joinStates(
      here,
      guests.map((guest) => ({ place: guest.place.info, state: guest.state! })),
      this.active,
    );
    for (const guest of guests) this.release(guest, panesIn(guest.state!));
    return answer as unknown as ResponseResult;
  }

  private release(guest: Guest, panes: string[]): void {
    setTimeout(() => {
      if (this.closed) return;
      guest.known = new Set([...panes, ...guest.popups]);
      const waiting = guest.held;
      guest.held = [];
      for (const event of waiting) this.pass(guest, event);
    });
  }

  private pass(guest: Guest, event: EventEnvelope): void {
    const pane = event.data.pane_id;
    if (typeof pane !== "string") return;
    if (guest.known.has(pane)) this.emit("event", event);
    else if (guest.held.length < HELD_EVENTS) guest.held.push(event);
  }

  private tell(event: string, data: Params = {}, from?: string): void {
    if (!this.closed) this.emit("event", { event, data: { type: event, ...data }, ...(from ? { from } : {}) });
  }

  private follow(): void {
    if (this.closed) return;
    const listed = this.places.list();
    const ids = new Set(listed.map(({ info }) => info.id));
    if (this.active && !ids.has(this.active)) this.active = null;
    if (listed.length === 0 && this.guests.size === 0) return;
    for (const [id, guest] of this.guests) {
      if (ids.has(id)) continue;
      this.guests.delete(id);
      this.seat.states.delete(id);
      guest.peer?.close();
    }
    for (const place of listed) {
      this.seat.labels.set(place.info.id, place.info.label);
      const known = this.guests.get(place.info.id);
      const guest = known?.place === place ? known : new Guest(place, this.seat);
      this.guests.set(guest.id, guest);
      if (known !== guest) known?.peer?.close();
      guest.renamed();
      if (place.info.status === "online") void this.enter(guest);
    }
    this.tell("machine_updated");
  }

  private async enter(guest: Guest): Promise<void> {
    if (guest.peer || guest.opening) return;
    guest.opening = true;
    let peer: Peer | null = null;
    try {
      peer = await guest.place.open();
      const opened = peer;
      const gone = () => {
        if (guest.peer !== opened) return;
        guest.peer = null;
        this.tell("machine_updated");
        this.retry(guest);
      };
      opened.on("close", gone);
      opened.on("event", (event) => this.fromFar(guest, opened, event));
      const again = guest.state !== null;
      guest.known.clear();
      guest.held = [];
      guest.peer = opened;
      const state = shapeState(await opened.request("client.attach"));
      if (this.closed || this.guests.get(guest.id) !== guest) return opened.close();
      guest.take(state);
      this.tell("machine_updated");
      if (again) this.tell("machine_reconnected", { machine: guest.id });
    } catch {
      if (guest.peer === peer) guest.peer = null;
      peer?.close();
      this.retry(guest);
    } finally {
      guest.opening = false;
    }
  }

  private retry(guest: Guest): void {
    setTimeout(() => {
      if (!this.closed && this.guests.get(guest.id) === guest && guest.place.info.status === "online") void this.enter(guest);
    }, RETRY_MS).unref();
  }

  private fromFar(guest: Guest, peer: Peer, event: EventEnvelope): void {
    if (this.closed || guest.peer !== peer) return;
    const { info } = guest.place;
    const { id } = info;
    const kind = String(event.event);
    const data = shapeEvent(kind, event.data);
    if (!data) return;
    if (OUTPUT.has(kind) || kind.startsWith("agent_")) return this.pass(guest, { event: kind, data: nameTop(info, data), from: id });
    if (CALLS.has(kind)) {
      const call = String(data.call_id);
      if (!guest.calls.has(call)) return;
      if (kind === "plugin_pane_call_finished") guest.calls.delete(call);
      return this.tell(kind, data, id);
    }
    if (kind === "notification") return this.tell(kind, { ...nameAll(info, data), title: `${info.label}: ${String(data.title)}` }, id);
    if (kind === "popup_opened") {
      if (this.active !== id) return;
      const popup = data.popup as PopupInfo;
      if (popup.plugin) {
        const asked = guest.asked.shift();
        if (!asked) return;
        return this.settle(guest, kind, () => ({ popup: { ...nameAll(info, { ...popup, plugin: null }), plugin: asked.plugin } }));
      }
      if (!popup.pane_id) return;
      guest.popups.add(nameId(info, popup.pane_id));
    }
    if (kind === "pane_closed") {
      const pane = nameId(info, String(data.pane_id));
      guest.popups.delete(pane);
      guest.held = guest.held.filter((held) => held.data.pane_id !== pane);
    }
    this.settle(guest, kind, () => nameAll(info, data));
  }

  private settle(guest: Guest, kind: string, data: () => Params): void {
    void guest
      .refresh()
      .then(() => this.tell(kind, data(), guest.id))
      .catch(() => undefined);
  }

  private tellShown(panes: string[]): void {
    const here: string[] = [];
    const far = new Map([...this.guests.keys()].map((id) => [id, [] as string[]]));
    for (const pane of panes) (far.get(placeOfId(pane) ?? "") ?? (placeOfId(pane) ? [] : here)).push(pane);
    this.here.notify(SHOWN, { pane_ids: here });
    for (const [id, own] of far) {
      const guest = this.guests.get(id)!;
      guest.peer?.notify(SHOWN, { pane_ids: ownAll(guest.place.info, own) });
    }
  }

  private guestFor(method: string, params: Params): Guest | null {
    const given = params[FOR_PANE];
    if (given === HERE) return null;
    const { ids, names, here, herePath } = placesIn(params);
    for (const guest of this.guests.values()) if (names.has(guest.place.info.name)) ids.add(guest.id);
    if (ids.size > 1 || (ids.size === 1 && here && given === undefined)) throw new ApiError("different_machines", this.words.mixed());
    const [id] = ids;
    if (id) {
      const guest = this.guests.get(id);
      if (!guest) throw new ApiError("machine_offline", this.words.offline(this.seat.labels.get(id) ?? id));
      return guest;
    }
    return !here && !herePath && this.active && FOLLOWS_FOCUS.test(method) ? (this.guests.get(this.active) ?? null) : null;
  }

  private peerOf(guest: Guest): Peer {
    if (!guest.peer) throw new ApiError("machine_offline", this.words.offline(guest.place.info.label));
    return guest.peer;
  }

  private sent(guest: Guest | null, method: string, params: Params): Params {
    const { [FOR_PANE]: _, ...given } = params;
    const own = guest ? ownAll(guest.place.info, given) : given;
    if ((method !== "workspace.move" && method !== "workspace.move_block") || typeof own.insert_index !== "number") return own;
    if (!guest) return { ...own, insert_index: Math.min(own.insert_index, this.localWorkspaces) };
    let before = this.localWorkspaces;
    for (const other of this.guests.values()) {
      if (other === guest) break;
      before += other.state?.snapshot.workspaces.length ?? 0;
    }
    const next = guest.state?.snapshot.workspaces[Math.max(0, own.insert_index - before)]?.workspace_id;
    return { ...own, insert_index: next ? guest.order.indexOf(next) : guest.order.length };
  }
}
