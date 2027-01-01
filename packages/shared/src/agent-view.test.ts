import assert from "node:assert/strict";
import { test } from "node:test";
import { agentViewProblem, compareInAgentView, inAgentView, type AgentViewEntry } from "./agent-view.js";

const entry = (over: Partial<AgentViewEntry>): AgentViewEntry => ({ status: "idle", workspace_id: "w1", tab_id: "w1:t1", pane_id: "w1:p1", agent: "codex", state_change_seq: 1, tokens: {}, workspace_order: 0, tab_order: 1, pane_order: 1, attention: 1, ...over });
const place = { workspace_id: "w1", tab_id: "w1:t1" };

test("a view keeps the agents its filter names", () => {
  assert.ok(inAgentView(entry({}), { op: "eq", field: "workspace_id", value: { context: "current_workspace_id" } }, place));
  assert.ok(!inAgentView(entry({ workspace_id: "w2" }), { op: "eq", field: "workspace_id", value: { context: "current_workspace_id" } }, place));
  assert.ok(inAgentView(entry({ status: "done" }), { op: "eq", field: "seen", value: false }, place));
  assert.ok(inAgentView(entry({ tokens: { pr: "12" } }), { op: "all", filters: [{ op: "exists", field: { token: "pr" } }, { op: "not", filter: { op: "in", field: "agent", values: ["claude"] } }] }, place));
});

test("agents without the sorted value come last in both orders", () => {
  const list = [entry({ pane_id: "a" }), entry({ pane_id: "b", tokens: { n: "1" } }), entry({ pane_id: "c", tokens: { n: "2" } })];
  const ids = (order: "asc" | "desc") => [...list].sort((a, b) => compareInAgentView(a, b, [{ field: { token: "n" }, order }])).map((each) => each.pane_id);
  assert.deepEqual(ids("asc"), ["b", "c", "a"]);
  assert.deepEqual(ids("desc"), ["c", "b", "a"]);
});

test("a view that cannot work is refused", () => {
  const view = { source: "x", label: null, sort: [] };
  assert.equal(agentViewProblem({ ...view, filter: { op: "all", filters: [] } }), "agent view all/any filters must not be empty");
  assert.equal(agentViewProblem({ ...view, filter: { op: "eq", field: "status", value: "nope" } }), "unknown agent status `nope`");
  assert.equal(agentViewProblem({ ...view, filter: { op: "eq", field: "seen", value: "yes" } }), "agent view value type does not match the selected field");
  assert.equal(agentViewProblem({ ...view, filter: null }), null);
});
