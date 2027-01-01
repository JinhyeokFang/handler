import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore, SessionWriter } from "./persist.js";
import { SessionState } from "./state.js";

const DEBOUNCE_MS = 20;

function setup() {
  const path = join(mkdtempSync(join(tmpdir(), "handler-checkpoint-")), "session.json");
  const state = new SessionState();
  const first = state.createWorkspace("one", { cwd: "/tmp" }, true);
  const second = state.createWorkspace("two", { cwd: "/tmp" }, true);
  const store = new SessionStore({ state, terminals: new Map(), paneCwdChanged: () => undefined }, new SessionWriter(path, false), { paneHistory: () => false, debounceMs: DEBOUNCE_MS });
  const saved = () => (JSON.parse(readFileSync(path, "utf8")) as { workspaces: unknown[] }).workspaces.length;
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, DEBOUNCE_MS * 5));
    await store.saveNow();
  };
  const exit = (paneId: string, interrupted: boolean) => {
    if (interrupted) store.checkpointPaneExit();
    state.removePane(paneId);
    store.schedule();
    if (interrupted) store.finishPaneExit();
  };
  return { state, store, first, second, saved, settle, exit };
}

test("interrupted shells keep the saved layout", async () => {
  const { store, first, second, saved, settle, exit } = setup();
  await store.saveNow();
  exit(first.pane.id, true);
  exit(second.pane.id, true);
  await settle();
  assert.equal(saved(), 2);
});

test("a shell the user exits is removed from the saved layout", async () => {
  const { store, first, second, saved, settle, exit } = setup();
  await store.saveNow();
  exit(first.pane.id, false);
  await settle();
  assert.equal(saved(), 1);
  exit(second.pane.id, false);
  await settle();
  assert.equal(saved(), 0);
});

test("automatic changes keep the checkpoint and user changes replace it", async () => {
  const { state, store, first, second, saved, settle, exit } = setup();
  exit(first.pane.id, true);
  exit(second.pane.id, true);
  state.createWorkspace(null, { cwd: "/tmp" }, true);
  store.scheduleAutomatic();
  await settle();
  assert.equal(saved(), 2);
  store.schedule();
  await settle();
  assert.equal(saved(), 1);
});

test("a save already waiting on cwds cannot overwrite the checkpoint", async () => {
  const { store, first, second, saved, settle, exit } = setup();
  store.schedule();
  const running = store.saveNow();
  exit(first.pane.id, true);
  exit(second.pane.id, true);
  await running;
  await settle();
  assert.equal(saved(), 2);
});
