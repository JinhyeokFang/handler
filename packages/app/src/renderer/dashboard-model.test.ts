import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaneInfo, SessionSnapshot } from "@handler/shared";
import type { PluginTeams, PluginWaitings } from "./plugin-host.js";
import type { PluginTeamMember } from "@handler/shared/plugin-api";

Object.assign(globalThis, { window: { handler: { home: "/home/t" } } });
const { buildIdle, buildNeeds, buildTeams, buildWorking, groupStatus, NO_TEAMS, sessionsOf, skipRemains, starterHears, helpersWork, tabMark, teamStatus } = await import("./dashboard-model.js");

const tab = (id: string, workspace: string, label: string) => ({ tab_id: id, workspace_id: workspace, label, ...(label === "대표" ? { role: { rank: "lead", name: label } } : label.startsWith("+") ? { role: { rank: "member", name: label.slice(1) } } : {}) });
const pane = (id: string, tabId: string, workspace: string) => ({ pane_id: id, tab_id: tabId, workspace_id: workspace, kind: "agent", agent: "claude", agent_status: "working" });
const snapshot = {
  workspaces: [{ workspace_id: "w1", label: "할 일 앱" }, { workspace_id: "w2", label: "다른 팀" }],
  tabs: [tab("t1", "w1", "대표"), tab("t2", "w1", "+그림"), tab("t3", "w1", "+글"), tab("t4", "w1", "+시험"), tab("t5", "w2", "대표")],
  panes: [pane("p1", "t1", "w1"), pane("p2", "t2", "w1"), pane("p3", "t3", "w1"), pane("p4", "t4", "w1"), pane("p5", "t5", "w2")],
} as unknown as SessionSnapshot;

test("what a plugin reports goes on the pane's row, and work without a pane shows as a cut-off row", () => {
  const told: PluginTeams = {
    member: (tabId) => (tabId === "t2" ? { text: "1단계", since: 1000, moved_at: 10, owes: true, file: "/r.md", menu: [{ label: "탭 닫기" }] } : null),
    missing: (workspaceId) => (workspaceId === "w1" ? [{ key: "gone:w1:사라진", paneId: null, tab: "사라진", text: "3단계", at: 5 }] : []),
  };
  const [block, other] = buildTeams(snapshot, null, 0, () => false, told);
  const row = block!.rows.find(({ paneId }) => paneId === "p2")!;
  assert.deepEqual([row.text, row.since, row.at, row.file, row.menu.length], ["1단계", 1000, 10, "/r.md", 1]);
  assert.deepEqual(block!.rows.filter(({ tab }) => tab === "사라진").map(({ warning, status, text }) => [warning, status, text]), [["끊김", "unknown", "3단계"]]);
  assert.equal(other!.rows.length, 1);
});

test("a quiet pane with work left counts as stuck, and a reason the plugin gave is shown", () => {
  const still = { ...snapshot, panes: snapshot.panes.map((item) => ({ ...item, agent_status: "idle" })) } as SessionSnapshot;
  const warned = (member: PluginTeamMember) => buildTeams(still, null, 3_600_000, () => false, { member: (tabId) => (tabId === "t2" ? member : null), missing: () => [] })[0]!.rows.find(({ paneId }) => paneId === "p2")!;
  assert.equal(warned({ moved_at: 1, owes: true }).warning, "오래 멈춤");
  assert.equal(warned({ moved_at: 1, owes: false }).warning, null);
  const check = warned({ moved_at: 1, owes: true, text: "1단계", warning: { while: "resting", label: "확인 필요", text: "답을 기다립니다" } });
  assert.deepEqual([check.warning, check.text], ["확인 필요", "답을 기다립니다"]);
});

test("a workspace is working if any pane works, and waiting for approval comes first", () => {
  assert.equal(groupStatus(["done", "limit", "working"]), "working");
  assert.equal(groupStatus(["working", "blocked"]), "blocked");
  assert.equal(groupStatus(["idle", "done", "limit"]), "limit");
  assert.equal(groupStatus([]), "unknown");
  const one = { ...snapshot, panes: snapshot.panes.map((item) => ({ ...item, agent_status: item.pane_id === "p1" ? "working" : "idle" })) } as SessionSnapshot;
  assert.equal(teamStatus(one, () => false, one.workspaces[0]!), "working");
  assert.equal(teamStatus(one, (id) => id === "p1", one.workspaces[0]!), "idle");
});

test("the menu bar shows workspace and tab names and what they are doing now", () => {
  const busy = { ...snapshot, panes: [{ ...snapshot.panes[0]!, agent_gist: "표를 고치는 중" }, { ...snapshot.panes[1]!, agent_background: [{ name: "CI 보기", kind: "shell" }] }] } as unknown as SessionSnapshot;
  assert.deepEqual(buildWorking(busy, () => false).map(({ text }) => text), ["할 일 앱 · 표를 고치는 중", "할 일 앱 · +그림 · 명령 실행 중 · CI 보기"]);
  assert.deepEqual(buildWorking(busy, () => true), []);
});

test("a pane stopped by a limit looks different from a finished one and isn't offered for cleanup", () => {
  const limit = { kind: "seven_day", resets_at: 4_102_444_800, resume: false };
  const team = { ...snapshot, workspaces: [{ workspace_id: "w1", label: "할 일 앱", agent_status: "done" }], panes: [{ ...pane("p1", "t1", "w1"), agent_status: "done" }, { ...pane("p2", "t2", "w1"), agent_status: "done", agent_limit: limit, agent_gist: "You've hit your weekly limit" }] } as unknown as SessionSnapshot;
  const none = () => false;
  const activity = { p1: { moved_at: 1, status_at: 1, request: null }, p2: { moved_at: 1, status_at: 1, request: null } };
  const rows = buildTeams(team, null, 0, none, NO_TEAMS)[0]!.rows.map((row) => [row.paneId, row.status, row.warning]);
  assert.deepEqual(rows, [["p1", "done", null], ["p2", "limit", "한도로 멈춤"]]);
  assert.match(buildTeams(team, activity, 0, none, NO_TEAMS)[0]!.rows.find((row) => row.paneId === "p2")!.text, /^주간 한도를 다 썼습니다 · /);
  assert.equal(teamStatus(team, none, team.workspaces[0]!), "limit");
  assert.equal(teamStatus(team, (id) => id === "p2", team.workspaces[0]!), "done");
  assert.deepEqual([tabMark(team, none, "t1"), tabMark(team, none, "t2")], ["done", "limit"]);
  assert.deepEqual(buildIdle(team, activity, 30 * 3_600_000, none).map((row) => row.paneId), ["p1"]);
});

test("tabs mark waiting, working, and finished panes but not idle ones", () => {
  const with_ = (status: string) => ({ ...snapshot, panes: [{ ...snapshot.panes[0]!, agent_status: status }] }) as unknown as SessionSnapshot;
  const none = () => false;
  assert.deepEqual(["blocked", "done", "working", "idle"].map((status) => tabMark(with_(status), none, "t1")), ["blocked", "done", "working", null]);
  assert.equal(tabMark(with_("blocked"), () => true, "t1"), null);
});

test("sessions that can receive a message are grouped by workspace", () => {
  assert.deepEqual(sessionsOf(snapshot).map(({ label, sessions }) => [label, sessions.length]), [["할 일 앱", 4], ["다른 팀", 1]]);
});

test("an open starter session hears that its session finished, and the user hears answers to their own messages", () => {
  const child = { ...snapshot.panes[1]!, parent_pane_id: "p1" };
  assert.equal(starterHears(snapshot, child), true);
  assert.equal(starterHears(snapshot, { ...child, agent_end: { failed: false, typed: false } }), true);
  assert.equal(starterHears(snapshot, { ...child, agent_end: { failed: false, typed: true } }), false);
  assert.equal(starterHears(snapshot, { ...child, parent_pane_id: "p9" }), false);
  assert.equal(starterHears(snapshot, snapshot.panes[1]!), false);
  const left = { ...snapshot, panes: snapshot.panes.map((item) => (item.pane_id === "p1" ? { ...item, agent: null } : item)) } as SessionSnapshot;
  assert.equal(starterHears(left, child), false);
});

test("while a started session works, turns its starter ran by itself aren't announced", () => {
  const lead = { ...snapshot.panes[0]!, agent_end: { failed: false, typed: false } } as PaneInfo;
  const withChild = (child: Partial<PaneInfo>) => ({ ...snapshot, panes: snapshot.panes.map((item) => (item.pane_id === "p2" ? { ...item, parent_pane_id: "p1", ...child } : item)) }) as SessionSnapshot;
  assert.equal(helpersWork(withChild({}), lead), true);
  assert.equal(helpersWork(withChild({}), { ...lead, agent_end: { failed: false, typed: true } }), false);
  assert.equal(helpersWork(withChild({}), { ...lead, agent_end: undefined }), false);
  assert.equal(helpersWork(withChild({ agent_status: "done" }), lead), false);
  assert.equal(helpersWork(withChild({ agent_status: "idle", agent_background: [{ name: "빌드", kind: "shell" }] }), lead), true);
  assert.equal(helpersWork(snapshot, lead), false);
});

const asked = (id: string, at: string, uuid = id) => ({ id, uuid, text: `${id} 를 할까요?`, line: `${id} 를 할까요?`, at });
const request = (id: string) => ({ id, tool: "Bash", text: `명령 ${id}` });
const lead = (rest: Partial<PaneInfo>) => ({ ...snapshot, panes: [{ ...snapshot.panes[0]!, agent_status: "idle", ...rest }, { ...snapshot.panes[4]!, agent_status: "idle", agent_asks: [asked("다른 팀", "2026-12-26T03:00:00.000Z")] }] }) as SessionSnapshot;
const deciding: PluginWaitings = { items: [{ key: "decision:j:d1", title: "일", paneId: "p1", workspaceId: "w1", text: "양식을 지울까요?", at: Date.parse("2026-12-26T04:00:00.000Z") }], ready: true, hides: () => false };
const none: PluginWaitings = { items: [], ready: true, hides: () => false };
const texts = (value: SessionSnapshot, skipped: string[], more: PluginWaitings = none) => buildNeeds(value, null, () => false, (key) => skipped.includes(key), more).map(({ text }) => text);

test("only the skipped question leaves the list, and undoing puts it back in place", () => {
  const value = lead({ agent_asks: [asked("가", "2026-12-26T01:00:00.000Z"), asked("나", "2026-12-26T02:00:00.000Z")] });
  const needs = buildNeeds(value, null, () => false, () => false, deciding);
  assert.deepEqual(needs.map(({ text }) => text), ["가 를 할까요?", "나 를 할까요?", "다른 팀 를 할까요?", "양식을 지울까요?"]);
  for (const need of needs) assert.deepEqual(texts(value, [need.skip], deciding), needs.filter((item) => item !== need).map(({ text }) => text));
  assert.deepEqual(texts(value, needs.map(({ skip }) => skip), deciding), []);
});

test("asking the same question again keeps it skipped, and a new question appears", () => {
  const [need] = buildNeeds(lead({ agent_asks: [asked("가", "2026-12-26T01:00:00.000Z")] }), null, () => false, () => false, none);
  assert.deepEqual(texts(lead({ agent_asks: [asked("가", "2026-12-26T01:00:00.000Z", "다시 물은 답"), asked("새것", "2026-12-26T02:00:00.000Z")] }), [need!.skip]), ["새것 를 할까요?", "다른 팀 를 할까요?"]);
});

test("an approval request with a reason shows the reason before the command", () => {
  const text = (reason: string) => buildNeeds(lead({ agent_status: "blocked", agent_requests: [{ ...request("r1"), reason }] }), { panes: {} } as never, () => false, () => false, none).find(({ paneId }) => paneId === "p1")?.text;
  assert.equal(text("브랜치를 덮어씁니다.\n검사를 건너뜁니다."), "Bash 승인: 브랜치를 덮어씁니다. 검사를 건너뜁니다. · 명령 r1");
  assert.equal(text("This command requires approval"), "Bash 승인: 명령 r1");
});

test("only the skipped approval window goes away, and the ones behind and after it appear", () => {
  const first = lead({ agent_status: "blocked", agent_requests: [request("r1")] });
  const [need] = buildNeeds(first, null, () => false, () => false, none).filter(({ paneId }) => paneId === "p1");
  const own = (value: SessionSnapshot, skipped: string[]) => buildNeeds(value, null, () => false, (key) => skipped.includes(key), none).filter(({ paneId }) => paneId === "p1");
  assert.deepEqual(own(first, [need!.skip]), []);
  assert.deepEqual(own(lead({ agent_status: "blocked", agent_requests: [request("r1"), request("r2")] }), [need!.skip]).map(({ text }) => text), ["Bash 승인: 명령 r2"]);
  assert.equal(own(lead({ agent_status: "blocked", agent_requests: [request("r3")] }), [need!.skip]).length, 1);
  const unnamed = own(lead({ agent_status: "blocked" }), []);
  assert.deepEqual([unnamed.length, own(lead({ agent_status: "blocked" }), [unnamed[0]!.skip]).length, own(first, [unnamed[0]!.skip]).length], [1, 0, 1]);
});

test("only skip records of questions that are gone are removed, and unread ones stay", () => {
  const value = lead({ agent_status: "blocked", agent_requests: [request("r1")], agent_asks: [asked("가", "2026-12-26T01:00:00.000Z")] });
  const kept = (target: SessionSnapshot, more: PluginWaitings) => ["ask:p1:가", "ask:p1:지난 것", "ask:p1:가 배포할까요?", "ask:p1:지난 것 배포할까요?", "ask:p9:가", "request:p1:r1", "request:p1:r0", "decision:j:d1", "decision:j:d0"].filter((key) => skipRemains(key, target, more));
  assert.deepEqual(kept(value, deciding), ["ask:p1:가", "ask:p1:가 배포할까요?", "request:p1:r1", "decision:j:d1"]);
  assert.deepEqual(kept(lead({}), none), ["ask:p1:가", "ask:p1:지난 것", "ask:p1:가 배포할까요?", "ask:p1:지난 것 배포할까요?", "request:p1:r1", "request:p1:r0", "decision:j:d1", "decision:j:d0"]);
});
