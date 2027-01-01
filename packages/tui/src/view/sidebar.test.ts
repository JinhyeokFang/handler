import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig, type MachineState, type SessionSnapshot } from "@handler/shared";
import { Grid } from "../grid.js";
import { Store } from "../store.js";
import { Theme } from "../theme.js";
import { drawSidebar, type SidebarState } from "./sidebar.js";

function shown(change: (config: ReturnType<typeof defaultConfig>) => void): string[] {
  const config = defaultConfig();
  change(config);
  const store = new Store(config);
  const snapshot = {
    focused_workspace_id: "w1",
    focused_tab_id: "w1:t1",
    focused_pane_id: "w1:p1",
    workspaces: [{ workspace_id: "w1", kind: "team", label: "alpha", active_tab_id: "w1:t1", agent_status: "idle", tokens: { note: "ready" } }],
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "talk" }],
    panes: [{ pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", kind: "agent", agent: "claude", agent_status: "idle", tokens: { cost: "12" } }],
  } as unknown as SessionSnapshot;
  store.take({ snapshot, tab_layouts: [{ workspace_id: "w1", tab_id: "w1:t1", root: { type: "pane", pane_id: "w1:p1" }, focused_pane_id: "w1:p1", zoomed: false }], clients: 1 });
  const state: SidebarState = { chosen: null, scroll: { spaces: 0, agents: 0 }, git: new Map([["w1", { branch: "main", status: "↑2" }]]), machines: [], folded: new Set() };
  const grid = new Grid(30, 16);
  drawSidebar(grid, { x: 0, y: 0, width: 30, height: 16 }, store, new Theme(config), state);
  return Array.from({ length: 16 }, (_, y) => grid.line(y).replace(/│\s*$/, "").trimEnd());
}

test("the default rows show the branch with its state, the team with its tab, and the agent", () => {
  const lines = shown(() => undefined);
  assert.ok(lines.some((line) => /main ↑2/.test(line)), lines.join("\n"));
  assert.ok(lines.some((line) => /○ alpha · talk/.test(line)), lines.join("\n"));
  assert.ok(lines.some((line) => /Claude/.test(line)), lines.join("\n"));
});

test("rows, gaps, rules and values from plugins follow the settings", () => {
  const lines = shown((config) => {
    config.ui.sidebar.spaces.rows = [["workspace", "$note"]];
    config.ui.sidebar.agents.rows_by_agent = { claude: [["tab"], [{ token: "$cost", rules: [{ gt: 100, hide: true }] }]] };
  });
  assert.ok(lines.some((line) => /alpha · ready/.test(line)), lines.join("\n"));
  assert.ok(!lines.some((line) => /main/.test(line)));
  assert.ok(lines.some((line) => /^ +12$/.test(line)), lines.join("\n"));
  const hidden = shown((config) => {
    config.ui.sidebar.agents.rows = [["tab"], [{ token: "$cost", rules: [{ gt: 5, hide: true }] }]];
  });
  assert.ok(!hidden.some((line) => /12/.test(line)));
});

const PLACE = "0123abcd";

function joined(online: boolean, folded: string[] = [], view = "w1:p1", width = 40) {
  const config = defaultConfig();
  const store = new Store(config);
  const team = (mark: string, label: string) => ({ workspace_id: `${mark}w1`, kind: "team", label, active_tab_id: `${mark}w1:t1`, agent_status: "idle", ...(mark ? { machine: { id: PLACE, name: "box", label: "box", home: "/home/me", online } } : {}) });
  const tab = (mark: string) => ({ tab_id: `${mark}w1:t1`, workspace_id: `${mark}w1`, number: 1, label: "a long name of a tab" });
  const pane = (mark: string) => ({ pane_id: `${mark}w1:p1`, tab_id: `${mark}w1:t1`, workspace_id: `${mark}w1`, kind: "agent", agent: "claude", agent_status: "idle" });
  const far = `${PLACE}~`;
  const snapshot = (focus: string) => ({ focused_workspace_id: `${focus}w1`, focused_tab_id: `${focus}w1:t1`, focused_pane_id: `${focus}w1:p1`, workspaces: [team("", "alpha"), { ...team("", "other"), workspace_id: "w2", kind: "service", active_tab_id: "w2:t1" }, team(far, "beta")], tabs: [tab(""), tab(far)], panes: [pane(""), pane(far)] }) as unknown as SessionSnapshot;
  const layouts = ["", far].map((mark) => ({ workspace_id: `${mark}w1`, tab_id: `${mark}w1:t1`, root: { type: "pane" as const, pane_id: `${mark}w1:p1` }, focused_pane_id: `${mark}w1:p1`, zoomed: false }));
  const take = (focus: string) => store.take({ snapshot: snapshot(focus), tab_layouts: layouts, clients: 1 });
  take("");
  store.show(view);
  const machine: MachineState = { id: PLACE.repeat(4), label: "box", target: "me@box", session: "default", enabled: true, place: PLACE, program: "handler", status: online ? "reachable" : "reconnecting", error: null };
  const state: SidebarState = { chosen: null, scroll: { spaces: 0, agents: 0 }, git: new Map(), machines: [machine], folded: new Set(folded) };
  const grid = new Grid(width, 24);
  const hits = drawSidebar(grid, { x: 0, y: 0, width, height: 24 }, store, new Theme(config), state);
  return { store, take, hits, lines: Array.from({ length: 24 }, (_, y) => grid.line(y).replace(/│\s*$/, "").trimEnd()) };
}

test("teams of another computer stand under its name, after everything of this one", () => {
  const { lines, hits } = joined(true);
  const at = (pattern: RegExp) => lines.findIndex((line) => pattern.test(line));
  assert.ok(at(/alpha/) < at(/other/) && at(/other/) < at(/▾ box$/) && at(/▾ box$/) < at(/beta/), lines.join("\n"));
  assert.ok(lines.some((line) => /box · beta/.test(line)), lines.join("\n"));
  assert.ok(hits.some(({ hit }) => hit.kind === "machine" && hit.id === PLACE));
});

test("a computer that is away says so, and its teams fold", () => {
  assert.ok(joined(false).lines.some((line) => /▾ box 끊김/.test(line)));
  const folded = joined(true, [PLACE]).lines.join("\n");
  assert.match(folded, /▸ box/);
  assert.doesNotMatch(folded.slice(0, folded.indexOf("Agents")), /beta/);
  const seen = joined(true, [PLACE], `${PLACE}~w1:p1`).lines.join("\n");
  assert.match(seen.slice(0, seen.indexOf("Agents")), /beta/);
});

test("looking at another computer does not follow its focus, nor lead it", () => {
  const { store, take } = joined(true, [], `${PLACE}~w1:p1`);
  take(`${PLACE}~`);
  assert.equal(store.focusedPaneId(), `${PLACE}~w1:p1`);
  assert.deepEqual([store.leads("w1:p1"), store.leads(`${PLACE}~w1:p1`), store.offline("w1:p1"), store.offline(`${PLACE}~w1:p1`)], [true, false, false, false]);
  store.show("w1:p1");
  take("");
  assert.equal(store.focusedPaneId(), "w1:p1");
  assert.equal(joined(false).store.offline(`${PLACE}~w1:p1`), true);
});

test("in a narrow sidebar the tab gives way before the name of the computer", () => {
  const { lines } = joined(true, [], "w1:p1", 26);
  assert.ok(lines.some((line) => /box · beta · a/.test(line) && line.includes("…")), lines.join("\n"));
});
