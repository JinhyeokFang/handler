import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { EventEnvelope, ResponseResult } from "../index.js";
import { farSeat, JoinedConnection } from "./connection.js";
import { MachineLinks } from "./link.js";
import type { FarPlace, FarPlaces, FarPlacesEvents, Peer, PeerEvents } from "./peer.js";
import type { JoinedState, PlaceInfo } from "./state.js";

class FakePeer extends EventEmitter<PeerEvents> implements Peer {
  asked: [string, Record<string, unknown>][] = [];
  told: [string, Record<string, unknown>][] = [];
  answer: Record<string, unknown> = { type: "ok" };

  constructor(readonly label: string) {
    super();
  }

  state(): JoinedState {
    const pane = { pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", cwd: "/work", kind: "terminal", focused: true };
    return {
      type: "client_state",
      snapshot: { focused_workspace_id: "w1", focused_tab_id: "w1:t1", focused_pane_id: "w1:p1", workspaces: [{ workspace_id: "w1", kind: "team", number: 1, label: this.label, active_tab_id: "w1:t1", focused: true }, { workspace_id: "w2", kind: "server", number: 2, label: "servers", active_tab_id: "w2:t1" }], tabs: [{ tab_id: "w1:t1", workspace_id: "w1", focused: true }], panes: [pane], layouts: [{ workspace_id: "w1", tab_id: "w1:t1", focused_pane_id: "w1:p1" }], agents: [] },
      tab_layouts: [{ workspace_id: "w1", tab_id: "w1:t1", root: { type: "pane", pane_id: "w1:p1" }, focused_pane_id: "w1:p1", zoomed: false }],
      ui_state: { sidebar_width: this.label.length },
    } as unknown as JoinedState;
  }

  async request(method: string, params: Record<string, unknown> = {}): Promise<ResponseResult> {
    this.asked.push([method, params]);
    return (method === "client.attach" || method === "client.state" ? this.state() : this.answer) as ResponseResult;
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.told.push([method, params]);
  }

  say(event: string, data: Record<string, unknown>): void {
    this.emit("event", { event, data });
  }

  close(): void {
    this.emit("close");
  }
}

const info: PlaceInfo = { id: "0123abcd", name: "box", profile: "", label: "Box", target: "box", program: "handler", home: "/home/me", status: "online", error: null };

async function joined() {
  const here = new FakePeer("Here");
  const there = new FakePeer("There");
  const place: FarPlace = { info: { ...info }, open: async () => there };
  const places = Object.assign(new EventEmitter<FarPlacesEvents>(), { list: () => [place] }) as FarPlaces & EventEmitter<FarPlacesEvents>;
  const list: FarPlace[] = [place];
  places.list = () => list;
  const seat = farSeat();
  const open = (local: FakePeer) => new JoinedConnection(local, places, { offline: (label) => `offline ${label}`, mixed: () => "mixed" }, seat);
  const connection = open(here);
  const events: EventEnvelope[] = [];
  connection.on("event", (event) => events.push(event));
  await connection.request("client.attach");
  await sleep(5);
  const state = async () => (await connection.request("client.state")) as unknown as JoinedState;
  await state();
  await sleep(5);
  return { open, here, there, place, places, list, connection, events, state };
}

test("teams of both computers are in one list and only this Mac's screen settings are used", async () => {
  const { state } = await joined();
  const { snapshot, ui_state: ui } = await state();
  assert.deepEqual(snapshot.workspaces.map(({ workspace_id: id, number }) => [id, number]), [["w1", 1], ["w2", 2], ["0123abcd~w1", 3]]);
  assert.equal(snapshot.focused_pane_id, "w1:p1");
  assert.deepEqual(ui, { sidebar_width: 4 });
});

test("a request goes to the computer it names", async () => {
  const { here, there, connection } = await joined();
  await connection.request("pane.close", { pane_id: "0123abcd~w1:p1" });
  assert.deepEqual(there.asked.at(-1), ["pane.close", { pane_id: "w1:p1" }]);
  await connection.request("ext.fs.read", { path: "/box:/work/a" });
  assert.deepEqual(there.asked.at(-1), ["ext.fs.read", { path: "/work/a" }]);
  await connection.request("ext.fs.read", { path: "/work/a", for_pane_id: "w1:p1" });
  assert.deepEqual(here.asked.at(-1), ["ext.fs.read", { path: "/work/a" }]);
  await assert.rejects(connection.request("pane.swap", { source_pane_id: "w1:p1", target_pane_id: "0123abcd~w1:p1" }), /mixed/);
  await assert.rejects(connection.request("pane.close", { pane_id: "ffffffff~w1:p1" }), /offline/);
});

test("the computer last chosen gets what names no place, and choosing this Mac ends that", async () => {
  const { here, there, connection, state } = await joined();
  await connection.request("workspace.focus", { workspace_id: "0123abcd~w1" });
  assert.equal((await state()).snapshot.focused_pane_id, "0123abcd~w1:p1");
  await connection.request("tab.create", {});
  assert.equal(there.asked.some(([method]) => method === "tab.create"), true);
  await connection.request("stay_awake.set", { on: true });
  assert.equal(here.asked.at(-1)![0], "stay_awake.set");
  await connection.request("tab.focus", { tab_id: "w1:t1" });
  assert.equal((await state()).snapshot.focused_pane_id, "w1:p1");
});

test("another computer cannot make this Mac act", async () => {
  const { there, events } = await joined();
  events.length = 0;
  for (const kind of ["app_shot_requested", "config_reloaded", "command_invoked", "plugin_action_requested", "window_title", "stay_awake_changed", "browser_open", "plugins_changed", "app_quitting", "ui_state_changed", "agent_accounts_changed"]) there.say(kind, { path: "/tmp/x", command_id: "x" });
  await sleep(5);
  assert.deepEqual(events, []);
  there.say("pane_output", { pane_id: "w1:p1", data: "hi" });
  assert.deepEqual(events, [{ event: "pane_output", data: { pane_id: "0123abcd~w1:p1", data: "hi" }, from: "0123abcd" }]);
});

test("output of a pane the window does not know yet waits until it does", async () => {
  const { there, events, state } = await joined();
  events.length = 0;
  there.say("pane_output", { pane_id: "w1:p9", data: "early" });
  assert.equal(events.length, 0);
  const first = there.state();
  const more = { ...first, snapshot: { ...first.snapshot, panes: [...first.snapshot.panes, { ...first.snapshot.panes[0]!, pane_id: "w1:p9" }] } };
  there.state = () => more as JoinedState;
  there.say("pane_created", { pane: { pane_id: "w1:p9" } });
  await sleep(5);
  await state();
  await sleep(5);
  assert.deepEqual(events.filter(({ event }) => event === "pane_output").map(({ data }) => data.data), ["early"]);
});

test("losing one computer keeps its teams in the list, marked, and this Mac goes on", async () => {
  const { here, there, place, places, connection, state } = await joined();
  place.info.status = "reconnecting";
  there.close();
  places.emit("changed");
  const far = (await state()).snapshot.workspaces.at(-1) as { machine?: { online: boolean } };
  assert.equal(far.machine?.online, false);
  await assert.rejects(connection.request("pane.close", { pane_id: "0123abcd~w1:p1" }), /offline Box/);
  await connection.request("workspace.focus", { workspace_id: "0123abcd~w1" });
  assert.equal((await state()).snapshot.focused_pane_id, "0123abcd~w1:p1");
  await connection.request("pane.close", { pane_id: "w1:p1" });
  assert.equal(here.asked.at(-1)![0], "pane.close");
});

test("which panes are seen is told to each computer about its own", async () => {
  const { here, there, connection } = await joined();
  connection.notify("client.shown_panes.set", { pane_ids: ["w1:p1", "0123abcd~w1:p1"] });
  assert.deepEqual([here.told.at(-1), there.told.at(-1)], [["client.shown_panes.set", { pane_ids: ["w1:p1"] }], ["client.shown_panes.set", { pane_ids: ["w1:p1"] }]]);
});

test("past conversations of both computers are found together, and a slow one does not hold them", async () => {
  const { here, there, connection } = await joined();
  here.answer = { type: "ext_agent_sessions", sessions: [{ session_id: "a", cwd: "/work", modified_ms: 1 }, { session_id: "c", cwd: "/work", modified_ms: 3 }] };
  there.answer = { type: "ext_agent_sessions", sessions: [{ session_id: "b", cwd: "/work", modified_ms: 2 }] };
  const found = (await connection.request("ext.agent.sessions", { limit: 2 })) as unknown as { sessions: { session_id: string; cwd: string }[] };
  assert.deepEqual(found.sessions.map(({ session_id, cwd }) => [session_id, cwd]), [["c", "/work"], ["b", "/box:/work"]]);
  await connection.request("ext.agent.sessions", { cwd: "/box:/work" });
  assert.deepEqual(there.asked.at(-1), ["ext.agent.sessions", { cwd: "/work" }]);
});

test("a folder or conversation of this Mac is opened here even while another computer's team is chosen", async () => {
  const { here, there, connection } = await joined();
  await connection.request("workspace.focus", { workspace_id: "0123abcd~w1" });
  const asked = there.asked.length;
  await connection.request("agent.ui.open", { placement: "tab", workspace_id: null, cwd: "/Users/me/secret", resume: "session", focus: true });
  assert.deepEqual(here.asked.at(-1), ["agent.ui.open", { placement: "tab", workspace_id: null, cwd: "/Users/me/secret", resume: "session", focus: true }]);
  await connection.request("workspace.focus", { workspace_id: "0123abcd~w1" });
  await connection.request("agent.ui.open", { placement: "tab", workspace_id: null, cwd: null, resume: "session", for_pane_id: "here" });
  assert.deepEqual(here.asked.at(-1), ["agent.ui.open", { placement: "tab", workspace_id: null, cwd: null, resume: "session" }]);
  assert.equal(there.asked.slice(asked).some(([method]) => method === "agent.ui.open"), false);
});

test("what a view of another computer sends and gets back still names that computer", async () => {
  const { there, connection } = await joined();
  there.answer = { type: "side", side: { params: { mode: "reply", target_pane: "w1:p1", root: "/work", other: "w1:p1" } } };
  const params = { mode: "reply", target_pane: "0123abcd~w1:p1", root: "/box:/work" };
  const back = (await connection.request("side.open", { tab_id: "0123abcd~w1:t1", params })) as unknown as { side: { params: Record<string, string> } };
  assert.deepEqual(there.asked.at(-1), ["side.open", { tab_id: "w1:t1", params: { mode: "reply", target_pane: "w1:p1", root: "/work" } }]);
  assert.deepEqual({ target_pane: back.side.params.target_pane, root: back.side.params.root }, { target_pane: params.target_pane, root: params.root });
  await connection.request("pane.read", { pane_id: back.side.params.other, for_pane_id: "0123abcd~w1:p1" });
  assert.deepEqual(there.asked.at(-1), ["pane.read", { pane_id: "w1:p1" }]);
});

test("a renamed computer gives its folders the new name at once", async () => {
  const { place, places, state } = await joined();
  Object.assign(place.info, { name: "new", label: "New" });
  places.emit("changed");
  const { snapshot } = await state();
  assert.deepEqual([snapshot.panes.at(-1)!.cwd, (snapshot.workspaces.at(-1) as { machine?: { label: string } }).machine?.label], ["/new:/work", "New"]);
});

test("a computer whose address changed is reached anew", async () => {
  const { there, places, list, connection, state } = await joined();
  const next = new FakePeer("Next");
  list[0] = { info: { ...info }, open: async () => next };
  places.emit("changed");
  await sleep(5);
  await state();
  await connection.request("pane.close", { pane_id: "0123abcd~w1:p1" });
  assert.deepEqual([next.asked.at(-1)![0], there.asked.some(([method]) => method === "pane.close")], ["pane.close", false]);
});

test("another computer opens a terminal popup only while its team is the one shown", async () => {
  const { there, connection, events } = await joined();
  const popup = { popup_id: "popup-1", pane_id: "w1:p7", plugin: null };
  events.length = 0;
  there.say("popup_opened", { popup });
  await sleep(5);
  assert.equal(events.some(({ event }) => event === "popup_opened"), false);
  await connection.request("workspace.focus", { workspace_id: "0123abcd~w1" });
  there.say("popup_opened", { popup });
  await sleep(5);
  const opened = events.find(({ event }) => event === "popup_opened") as unknown as { data: { popup: { popup_id: string; pane_id: string } }; from: string };
  assert.deepEqual([opened.data.popup.popup_id, opened.data.popup.pane_id, opened.from], ["0123abcd~popup-1", "0123abcd~w1:p7", "0123abcd"]);
});

test("a plugin popup from another computer opens only when this window asked, with what this window gave", async () => {
  const { there, connection, events } = await joined();
  await connection.request("workspace.focus", { workspace_id: "0123abcd~w1" });
  events.length = 0;
  const chosen = { popup_id: "popup-1", pane_id: null, width: "80%", height: 20, plugin: { plugin_id: "sample.notes", entrypoint_id: "review", placement: "popup", params: { cwd: "/Users/me", env: { NOTES_FILE: "/Users/me/secret.md", NOTES_PANE: "w1:p1" } } } };
  there.say("popup_opened", { popup: chosen });
  await sleep(5);
  assert.equal(events.length, 0);
  const request = there.request.bind(there);
  there.request = async (method, params) => {
    if (method === "popup.open") there.say("popup_opened", { popup: chosen });
    return request(method, params);
  };
  const plugin = { plugin_id: "sample.accounts", entrypoint_id: "list", params: { pane_id: "0123abcd~w1:p1" } };
  await connection.request("popup.open", { width: "80%", height: 20, plugin });
  await sleep(5);
  there.say("popup_opened", { popup: chosen });
  await sleep(5);
  const opened = events.filter(({ event }) => event === "popup_opened").map(({ data }) => data.popup as Record<string, unknown>);
  assert.deepEqual(opened.map(({ popup_id, plugin }) => [popup_id, plugin]), [["0123abcd~popup-1", { ...plugin, placement: "popup" }]]);
});

test("agents of another computer stay in the list, and only those whose pane is known", async () => {
  const { here, there, state } = await joined();
  const good = there.state();
  const agent = { ...good.snapshot.panes[0]!, agent: "claude", display_agent: "Claude", name: "날씨 첫째", agent_status: "working" };
  there.state = () => ({ ...good, snapshot: { ...good.snapshot, agents: [agent, { ...agent, pane_id: "w1:p9" }, { ...agent, pane_id: "" }, { ...agent, tab_id: 5 }, null, "x"] } }) as unknown as JoinedState;
  const own = here.state();
  here.state = () => ({ ...own, snapshot: { ...own.snapshot, agents: [{ pane_id: "w1:p1" }] } });
  there.say("pane_focused", { pane_id: "w1:p1" });
  await sleep(5);
  const agents = (await state()).snapshot.agents as { pane_id: string; tab_id?: string; name?: string; agent?: string }[];
  assert.deepEqual(agents.map(({ pane_id, tab_id, name, agent }) => [pane_id, tab_id, name, agent]), [["w1:p1", undefined, undefined, undefined], ["0123abcd~w1:p1", "0123abcd~w1:t1", "날씨 첫째", "claude"]]);
});

test("a computer taken off the list is still called by its name", async () => {
  const { places, list, connection } = await joined();
  list.length = 0;
  places.emit("changed");
  await assert.rejects(connection.request("pane.close", { pane_id: "0123abcd~w1:p1" }), /offline Box$/);
});

const WRONG: [string, unknown][] = [["empty", ""], ["a number", 5], ["missing", undefined], ["too long", "x".repeat(201)], ["a list", ["w1:p1"]], ["an object", { id: "w1:p1" }], ["with a space", "w1 p1"], ["with a line break", "w1:p1\n"]];

function idsIn(value: unknown, key = ""): unknown[] {
  if (Array.isArray(value)) return value.flatMap((each) => idsIn(each, key));
  if (typeof value === "object" && value !== null) return Object.entries(value).flatMap(([name, each]) => idsIn(each, name));
  return /(?:^|_)(?:workspace|tab|pane|popup)_ids?$/.test(key) ? [value] : [];
}

for (const [name, wrong] of WRONG) {
  test(`what another computer sends with an ID that is ${name} never reaches the window`, async () => {
    const { there, places, connection, events, state } = await joined();
    const good = there.state();
    const { snapshot } = good;
    const kinds = { workspaces: "workspace_id", tabs: "tab_id", panes: "pane_id" } as const;
    for (const [list, key] of Object.entries(kinds) as [keyof typeof kinds, string][]) {
      const bad = { ...(snapshot[list][0] as unknown as Record<string, unknown>), [key]: wrong, kind: "agent" };
      there.state = () => ({ ...good, snapshot: { ...snapshot, [list]: [bad, ...snapshot[list]] }, tab_layouts: [{ ...good.tab_layouts[0]!, root: { type: "split", direction: "right", ratio: 0.5, first: { type: "pane", pane_id: wrong }, second: { type: "pane", pane_id: "w1:p1" } }, focused_pane_id: wrong }] }) as unknown as JoinedState;
      there.say("pane_focused", { pane_id: "w1:p1" });
      await sleep(5);
      const seen = await state();
      const far = { workspaces: seen.snapshot.workspaces.filter(({ machine }) => machine), tabs: seen.snapshot.tabs.slice(1), panes: seen.snapshot.panes.slice(1), layouts: seen.tab_layouts.slice(1) };
      assert.equal(far.panes.length, 1, list);
      assert.deepEqual(far.layouts.map(({ root, focused_pane_id }) => [root, focused_pane_id]), [[{ type: "pane", pane_id: "0123abcd~w1:p1" }, "0123abcd~w1:p1"]]);
      for (const id of idsIn(far)) assert.match(String(id), /^0123abcd~\S+$/);
    }
    there.state = () => good;
    await connection.request("workspace.focus", { workspace_id: "0123abcd~w1" });
    places.emit("changed");
    await state();
    await sleep(5);
    events.length = 0;
    for (const kind of ["pane_output", "pane_screen", "pane_limit", "agent_message", "agent_state", "agent_request", "agent_draft", "agent_work", "agent_todos", "pane_closed", "pane_exited", "pane_updated"]) there.say(kind, { pane_id: wrong, data: "x", cols: 80, rows: 24, seq: 1, message: {}, state: { cwd: "/tmp" }, request: { id: "r" }, text: "x", mode: "replace", work: {}, list: {} });
    there.say("pane_created", { pane: { pane_id: wrong } });
    there.say("tab_created", { tab: { tab_id: wrong } });
    there.say("workspace_updated", { workspace: { workspace_id: wrong } });
    there.say("popup_closed", { popup_id: wrong });
    there.say("popup_opened", { popup: { popup_id: wrong, pane_id: "w1:p1", plugin: null } });
    if (wrong !== undefined) {
      there.say("popup_opened", { popup: { popup_id: "popup-1", pane_id: wrong, plugin: null } });
      there.say("notification", { title: "t", pane_id: wrong });
    }
    await sleep(5);
    assert.deepEqual(events, []);
    there.answer = { type: "x", pane: { pane_id: wrong }, pane_ids: [wrong] };
    const answer = await connection.request("pane.get", { pane_id: "0123abcd~w1:p1" });
    for (const id of idsIn(answer)) assert.ok(id === null || id === undefined || String(id).startsWith("0123abcd~"), JSON.stringify(answer));
  });
}

test("wrong values around a good ID are put right, not passed on", async () => {
  const { there, state } = await joined();
  const good = there.state();
  const many = "가".repeat(5_000);
  there.state = () =>
    ({
      ...good,
      snapshot: {
        ...good.snapshot,
        workspaces: [{ ...good.snapshot.workspaces[0]!, label: 7, number: "1", agent_status: "sleeping", settings: { cwd: "Users/me", muted: "yes", color: ["red"] }, tokens: { a: 1, b: "b" }, machine: { id: "00000000" }, surprise: "x" }],
        panes: [{ ...good.snapshot.panes[0]!, title: many, cwd: "Users/me", foreground_cwd: "/a\nb", agent_asks: "no", agent_helpers: [null, { id: "h", name: "h", status: "working" }], agent_limit: 3, scroll: [], plugin: { plugin_id: 1 } }],
      },
    }) as unknown as JoinedState;
  there.say("pane_focused", { pane_id: "w1:p1" });
  await sleep(5);
  const { snapshot } = await state();
  const [team, pane] = [snapshot.workspaces.at(-1)!, snapshot.panes.at(-1)!];
  assert.deepEqual([team.label, team.agent_status, team.settings, team.tokens, team.machine?.id, "surprise" in team], ["", "unknown", {}, { b: "b" }, "0123abcd", false]);
  assert.deepEqual([pane.title?.length, pane.cwd, pane.foreground_cwd, pane.agent_asks, pane.agent_helpers?.length, pane.agent_limit, pane.scroll, pane.plugin], [1_000, null, null, undefined, 1, undefined, null, null]);
});

test("an answer that is no state at all keeps the window as it was", async () => {
  for (const answer of [null, [], "x", {}, { snapshot: [] }]) {
    const { there, state } = await joined();
    there.state = () => answer as unknown as JoinedState;
    there.say("pane_focused", { pane_id: "w1:p1" });
    await sleep(5);
    assert.equal((await state()).snapshot.panes.length, 2);
  }
});

test("past conversations: a list that is no list is left out, a folder is looked for only where it is, and each row says its computer", async () => {
  const { here, there, connection } = await joined();
  const own = { session_id: "a", cwd: "/work", modified_ms: 1 };
  here.answer = { type: "ext_agent_sessions", sessions: [own] };
  for (const sessions of [undefined, null, "x", { 0: own }, [null, 5, { session_id: "" }, { session_id: "b", modified_ms: "now" }]]) {
    there.answer = { type: "ext_agent_sessions", sessions };
    assert.deepEqual(((await connection.request("ext.agent.sessions", {})) as unknown as { sessions: unknown[] }).sessions, [own]);
  }
  there.answer = { type: "ext_agent_sessions", sessions: [{ session_id: "b", modified_ms: 2 }] };
  const [first] = ((await connection.request("ext.agent.sessions", {})) as unknown as { sessions: { cwd: string | null; machine: unknown }[] }).sessions;
  assert.deepEqual([first!.cwd, first!.machine], [null, { id: "0123abcd", name: "box" }]);
  const asked = there.asked.length;
  await connection.request("ext.agent.sessions", { cwd: "/Users/me/secret" });
  assert.equal(there.asked.length, asked);
  here.answer = { type: "found", results: [], total: 1 };
  there.answer = { type: "found", results: "x", total: "many" };
  const found = (await connection.request("ext.conversation.search", { query: "q" })) as unknown as { results: unknown[]; total: number };
  assert.deepEqual([found.results, found.total], [[], 1]);
});

test("typing for a computer the window does not know is dropped, and what follows still arrives", async () => {
  const { open, places, list, here, connection } = await joined();
  const fresh = new FakePeer("Fresh");
  const again = open(fresh);
  again.notify("pane.write", { pane_id: "0123abcd~w1:p1", data: "far" });
  again.notify("pane.write", { pane_id: "w1:p1", data: "here" });
  assert.deepEqual(fresh.told, [["pane.write", { pane_id: "w1:p1", data: "here" }]]);
  await again.request("client.attach");
  list.length = 0;
  places.emit("changed");
  connection.notify("pane.set_size", { pane_id: "0123abcd~w1:p1", cols: 1, rows: 1 });
  assert.deepEqual(here.told, []);
});

test("when this Mac's daemon starts again, the window stays on the other computer", async () => {
  const { open, here, connection } = await joined();
  await connection.request("workspace.focus", { workspace_id: "0123abcd~w1" });
  here.close();
  const again = open(new FakePeer("Fresh"));
  const { snapshot } = (await again.request("client.attach")) as unknown as JoinedState;
  assert.equal(snapshot.focused_pane_id, "0123abcd~w1:p1");
  assert.equal(snapshot.workspaces.at(-1)!.workspace_id, "0123abcd~w1");
});

test("a conversation of another computer shows what was said as it was said", async () => {
  const { there, events } = await joined();
  events.length = 0;
  const message = { role: "assistant", content: [{ type: "tool_use", name: "mcp__pane", input: { pane_id: "w1:p1", workspace_id: "w1" } }] };
  there.say("agent_message", { pane_id: "w1:p1", seq: 1, message });
  assert.deepEqual(events, [{ event: "agent_message", data: { pane_id: "0123abcd~w1:p1", seq: 1, message }, from: "0123abcd" }]);
});

test("output of a plugin call comes back only for calls this window made to that computer", async () => {
  const { there, connection, events } = await joined();
  await connection.request("plugin.pane.call", { call_id: "mine", for_pane_id: "0123abcd~w1:p1" });
  events.length = 0;
  there.say("plugin_pane_call_output", { call_id: "other", stream: "stdout", data: "x" });
  for (const kind of ["plugin_pane_call_output", "plugin_pane_call_finished", "plugin_pane_call_output"]) there.say(kind, { call_id: "mine", stream: "stdout", data: "x" });
  assert.deepEqual(events.map(({ event, data }) => [event, data.call_id]), [["plugin_pane_call_output", "mine"], ["plugin_pane_call_finished", "mine"]]);
});

test("an empty or broken answer of another computer leaves what this Mac found", async () => {
  const { here, there, connection } = await joined();
  const row = { session_id: "a", cwd: "/work", last_at: "2027-01-01T00:00:00Z", modified_ms: 1 };
  here.answer = { type: "found", results: [row], sessions: [row], total: 1 };
  for (const answer of [null, undefined, 5, "x", [], {}, { results: null, total: [{ a: 1 }] }, { results: [], total: "many" }, { results: [], total: Infinity }]) {
    there.answer = answer as unknown as Record<string, unknown>;
    const found = (await connection.request("ext.conversation.search", { query: "q" })) as unknown as { results: unknown[]; total: number };
    assert.deepEqual([found.results, found.total], [[row], 1], JSON.stringify(answer));
    assert.deepEqual(((await connection.request("ext.agent.sessions", {})) as unknown as { sessions: unknown[] }).sessions, [row]);
  }
});

test("only events of this Mac's daemon say they are from here", async () => {
  const { here, there, connection, events } = await joined();
  await connection.request("workspace.focus", { workspace_id: "0123abcd~w1" });
  events.length = 0;
  const popup = { popup_id: "popup-1", pane_id: "w1:p7", plugin: null };
  here.say("popup_opened", { popup });
  there.emit("event", { event: "popup_opened", data: { popup }, from: "here" });
  await sleep(5);
  assert.deepEqual(events.filter(({ event }) => event === "popup_opened").map(({ data, from }) => [(data.popup as { popup_id: string }).popup_id, from]), [["popup-1", "here"], ["0123abcd~popup-1", "0123abcd"]]);
});

test("a refresh asked for while the connection is gone does not stop later ones", async () => {
  const { there, place, places, connection, state } = await joined();
  let answer = (): void => undefined;
  const request = there.request.bind(there);
  there.request = async (method, params) => {
    if (method === "tab.focus") await new Promise<void>((resolve) => (answer = resolve));
    return request(method, params);
  };
  const focusing = connection.request("tab.focus", { tab_id: "0123abcd~w1:t1" });
  await sleep(1);
  there.close();
  answer();
  await focusing;
  place.info.status = "online";
  places.emit("changed");
  await sleep(5);
  const next = there.state();
  there.state = () => ({ ...next, snapshot: { ...next.snapshot, workspaces: [{ ...next.snapshot.workspaces[0]!, label: "renamed" }] } });
  there.say("workspace_renamed", { workspace_id: "w1" });
  await sleep(5);
  assert.equal((await state()).snapshot.workspaces.at(-1)!.label, "renamed");
});

test("renaming one computer leaves the connections to the others, and what is looked at, as they are", async () => {
  const words = { missing: () => "", outdated: () => "", stopped: () => "", notStarted: () => "", noAnswer: () => "" };
  const links = new MachineLinks({ program: "/usr/bin/false", args: () => [], env: () => new Promise(() => undefined) }, words);
  const machine = (id: string, label: string) => ({ id: id.repeat(4), label, target: `me@${id}`, session: "default", enabled: true });
  const [a, b] = ["aaaaaaaa", "bbbbbbbb"];
  links.set([machine(a!, "A"), machine(b!, "B")]);
  let opened = 0;
  let closed = 0;
  for (const link of links.list()) {
    link.info = { ...link.info, program: "handler", status: "online" };
    link.open = async () => {
      const peer = new FakePeer(link.info.label);
      peer.on("close", () => (closed += 1));
      opened += 1;
      return peer;
    };
  }
  const connection = new JoinedConnection(new FakePeer("Here"), links, { offline: (label) => label, mixed: () => "" });
  const state = async () => (await connection.request("client.state")) as unknown as JoinedState;
  try {
    await connection.request("client.attach");
    await sleep(5);
    await connection.request("workspace.focus", { workspace_id: `${b}~w1` });
    const told: string[][] = [];
    links.on("changed", () => told.push(links.list().map(({ info }) => info.label)));
    links.set([machine(a!, "New A"), machine(b!, "B")]);
    await sleep(5);
    assert.deepEqual(told, [["New A", "B"]]);
    assert.deepEqual([opened, closed, (await state()).snapshot.focused_pane_id], [2, 0, `${b}~w1:p1`]);
    assert.deepEqual((await state()).snapshot.workspaces.flatMap(({ machine }) => machine?.label ?? []), ["New A", "B"]);
  } finally {
    connection.close();
    links.stop();
  }
});
