import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { PluginPaneInfo } from "@handler/shared";
import type { HostApi, PluginViewContext } from "@handler/shared/plugin-api";
import { answers, BOX, calls, made, snapshotOf, textOf } from "../test-window.js";

const { bridge } = await import("./bridge.js");
const { store } = await import("./store.js");
const { activateLink, openLink, setLinkActions } = await import("./link-click.js");
const { loadAgents } = await import("./agents.js");
const { createPluginView, registerPluginView, setHostApi } = await import("./plugin-host.js");
const { configureTabBarStatus } = await import("./tabbar.js");
const { statusLineOf } = await import("./panes/agent/claude-settings.js");
const { chatRow } = await import("./search.js");
const { placeFor } = await import("./chat-place.js");
const { bridgeOf } = await import("./far-panes.js");
const { findItems, placeItems } = await import("./search-items.js");
const { joinStates, namedState } = await import("@handler/shared/joined/state");
const { shapeState } = await import("@handler/shared/joined/shape");

const FAR = `${BOX}~w1:p1`;
const layout = (mark = "") => ({ workspace_id: `${mark}w1`, tab_id: `${mark}w1:t1`, root: { type: "pane" as const, pane_id: `${mark}w1:p1` }, focused_pane_id: `${mark}w1:p1`, zoomed: false });

beforeEach(() => {
  calls.length = 0;
  answers.request = async () => ({ providers: [] });
  answers.runStatus = async () => null;
  store.setState(snapshotOf(), [layout(), layout(`${BOX}~`)]);
});

test("the list of agents is asked of the computer the team is on", async () => {
  await loadAgents(`${BOX}~w1`);
  await loadAgents("w1");
  assert.deepEqual(made("request").map(([, params]) => (params as { for_pane_id?: string }).for_pane_id ?? null), [`${BOX}~w1`, null]);
});

test("a plugin view gets the bridge of the computer its pane or popup is on, and never this Mac's by default", () => {
  setHostApi({ bridge } as unknown as HostApi);
  const seen: unknown[] = [];
  registerPluginView("test", "view", ({ host }: PluginViewContext) => (seen.push(host.bridge), { element: document.createElement("div"), focus() {}, dispose() {} }));
  const plugin = { plugin_id: "test", entrypoint_id: "view", placement: "popup" } as PluginPaneInfo;
  const open = (paneId: string | null, popupId: string | null) => createPluginView(plugin, { paneId, popupId }, () => undefined);
  open("w1:p1", null);
  open(FAR, null);
  open(null, `${BOX}~popup-1`);
  for (const id of ["", undefined, 7]) open(null, id as string);
  assert.equal(seen.length, 6);
  assert.deepEqual(seen.map((each) => each === bridge), [true, false, false, false, false, false]);
});

test("a link in another computer's pane runs no action of this Mac", async () => {
  answers.request = async (_method: string, { defer }: { defer?: boolean }) => (defer ? { handled: true, action_id: "side.open" } : {});
  const ran: string[] = [];
  const actions = { has: () => true, run: async (id: string) => void ran.push(id) };
  for (const id of [FAR, "", "w1:p77"]) await activateLink(id, "https://a.b", actions, () => ran.push("open"));
  assert.equal(ran.length, 0);
  await activateLink("w1:p1", "https://a.b", actions, () => ran.push("open"));
  assert.deepEqual(ran, ["side.open"]);
});

test("a link no plugin takes opens in the browser, one a plugin takes doesn't", async () => {
  const ran: string[] = [];
  setLinkActions({ has: () => true, run: async (id: string) => void ran.push(id) });
  answers.request = async (_method: string, { url }: { url?: string }) => (url === "https://taken.example" ? { handled: false, action_id: "ticket.show" } : { handled: false });
  for (const url of ["https://taken.example", "https://plain.example"]) openLink("w1:p1", url);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(ran, ["ticket.show"]);
  assert.deepEqual(made("openExternal"), [["https://plain.example"]]);
});

for (const [name, first] of [["another computer", `${BOX}~`], ["this Mac", ""]] as const) {
  test(`the tab bar's command stays on this Mac, looking at ${name} first`, async (t) => {
    const look = (mark: string) => {
      store.view = { workspaceId: `${mark}w1`, tabId: `${mark}w1:t1` };
    };
    const configure = (command: string) => {
      store.configPayload = { config: { ui: { tab_bar_right: [{ type: "command", command, interval_seconds: 30, timeout_seconds: 5 }], tab_bar_right_separator: "" } } } as unknown as typeof store.configPayload;
      configureTabBarStatus();
    };
    t.after(() => configure(""));
    for (const [index, mark] of [first, first ? "" : `${BOX}~`].entries()) {
      look(mark);
      configure(`bash '/Users/me/usage' ${name} ${index}`);
    }
    const ran = made("runStatus").map(([, , active]) => active as { pane_id: string | null; pane_cwd: string | null; workspace_id: string | null });
    assert.equal(ran.length, 2);
    for (const active of ran) assert.doesNotMatch(JSON.stringify(active), new RegExp(`${BOX}|/box:`));
    assert.equal(ran.filter(({ pane_id }) => pane_id === "w1:p1").length, 1);
  });
}

test("a status line of this Mac never runs for a pane that says nothing of where it is", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const asked = statusLineOf(bridgeOf(""));
  for (let at = 0; at < 120; at += 1) {
    t.mock.timers.tick(50);
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
  }
  assert.equal(await asked, null);
  assert.deepEqual(calls.filter(([name]) => name !== "readPref"), []);
});

test("a past conversation names its computer, and opens there even when its folder is not known", () => {
  const chat = { session_id: "s", project: "work", title: "t", pane_id: null, last_at: "2027-01-01T00:00:00Z", count: null, hits: [] };
  const box = { id: BOX, name: "box" };
  const shown = (cwd: string | null, machine?: typeof box) => chatRow({ ...chat, cwd, ...(machine ? { machine } : {}) }, "", 0).meta.filter(Boolean).slice(0, 2).map(textOf);
  assert.deepEqual(shown("/box:/home/me/work", box), ["box", "/home/me/work"]);
  assert.deepEqual(shown(null, box), ["box", "work"]);
  assert.equal(shown("/Users/me/work").includes("box"), false);
  const [own, far] = [store.workspace("w1"), store.workspace(`${BOX}~w1`)];
  assert.deepEqual(placeFor({ cwd: null, machine: box }, own), { workspace_id: null, for_pane_id: `${BOX}~chat` });
  assert.deepEqual(placeFor({ cwd: null, machine: box }, far), { workspace_id: `${BOX}~w1` });
  assert.deepEqual(placeFor({ cwd: "/Users/me/work" }, far), { workspace_id: null, for_pane_id: "here" });
  assert.deepEqual(placeFor({ cwd: null }, own), { workspace_id: "w1" });
});

for (const [name, own] of [["this Mac has an agent too", ["이 맥"]], ["this Mac has none", []]] as const) {
  test(`agents of another computer are found by name when ${name}`, () => {
    const made = (agents: readonly string[]) => {
      const panes = agents.map((label, index) => ({ pane_id: `w1:p${index + 1}`, workspace_id: "w1", tab_id: `w1:t${index + 1}`, kind: "agent", agent: "claude", agent_status: "idle", title: label, cwd: "/work" }));
      const snapshot = { ...snapshotOf({}, false), panes, tabs: panes.map(({ tab_id, workspace_id }, index) => ({ tab_id, workspace_id, label: String(index + 1), number: index + 1 })), agents: panes };
      return { snapshot, tab_layouts: [] } as unknown as Parameters<typeof joinStates>[0];
    };
    const info = { id: BOX, name: "box", label: "Box", profile: "", target: "box", home: null, program: "handler", status: "online", error: null } as const;
    const { snapshot } = joinStates(made(own), [{ place: info, state: namedState(info, shapeState(made(["날씨 첫째", "날씨 둘째"]))) }], null);
    const found = findItems(placeItems(snapshot), ["날씨"], null).filter(({ kind }) => kind === "agent");
    assert.deepEqual(found.map(({ paneId }) => paneId).sort(), [`${BOX}~w1:p1`, `${BOX}~w1:p2`]);
  });
}
