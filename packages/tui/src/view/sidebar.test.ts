import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig, type SessionSnapshot } from "@handler/shared";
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
  const state: SidebarState = { chosen: null, scroll: { spaces: 0, agents: 0 }, git: new Map([["w1", { branch: "main", status: "↑2" }]]) };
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
