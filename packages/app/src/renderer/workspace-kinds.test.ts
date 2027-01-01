import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionSnapshot } from "@handler/shared";

Object.assign(globalThis, { window: { handler: { home: "/home/t" } } });
const { store } = await import("./store.js");
const { kindScreen, registerWorkspaceKind, teamInView } = await import("./workspace-kinds.js");

const texts = { rename: "", close: "", newTab: "" };
const shared = { title: "", words: [], texts, bar: () => [], open: () => undefined };
const workspace = (id: string, kind: string) => ({ workspace_id: id, kind, label: id, active_tab_id: `${id}:t1` });

function view(focused: string): void {
  store.snapshot = {
    focused_workspace_id: focused,
    workspaces: [workspace("w1", "team"), workspace("w2", "team"), workspace("w3", "servers"), workspace("w4", "notes")],
    tabs: ["w1", "w2", "w3", "w4"].map((id) => ({ tab_id: `${id}:t1`, workspace_id: id })),
    panes: [],
  } as unknown as SessionSnapshot;
}

test("a tab opened while servers are in view goes to the workspace that kind answers in", () => {
  let reply: string | null = "w2:t1";
  const offs = [registerWorkspaceKind({ ...shared, kind: "servers", replyTab: () => reply }), registerWorkspaceKind({ ...shared, kind: "notes", screen: "some.plugin/notes" })];
  view("w1");
  assert.equal(teamInView()?.workspace_id, "w1");
  view("w3");
  assert.equal(teamInView()?.workspace_id, "w2");
  reply = null;
  assert.equal(teamInView()?.workspace_id, "w1");
  view("w4");
  assert.equal(teamInView()?.workspace_id, "w4");
  for (const off of offs) off();
});

test("a kind without a screen has none to light up in the menu", () => {
  const off = registerWorkspaceKind({ ...shared, kind: "servers" });
  view("w3");
  assert.equal(kindScreen(store.focusedWorkspace()), null);
  off();
});
