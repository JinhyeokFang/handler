import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { answers, BOX, calls, made, snapshotOf, textOf } from "../test-window.js";

const { bridge } = await import("./bridge.js");
const { bridgeOf, hereOnly } = await import("./far-panes.js");
const { isHere, learnFrom } = await import("./origin.js");
const { initToasts } = await import("./layers.js");
const { store } = await import("./store.js");

const FAR = `${BOX}~w1:p1`;
const show = (snapshot: ReturnType<typeof snapshotOf>) => store.setState(snapshot, [{ workspace_id: "w1", tab_id: "w1:t1", root: { type: "pane", pane_id: "w1:p1" }, focused_pane_id: "w1:p1", zoomed: false }]);

beforeEach(() => {
  calls.length = 0;
  for (const name of ["request", "runStatus"]) answers[name] = async () => null;
  show(snapshotOf());
});

test("only what came from this Mac's daemon gets this Mac's bridge", () => {
  for (const id of ["w1", "w1:t1", "w1:p1", "w1:p9"]) assert.equal(bridgeOf(id), bridge, id);
  for (const id of [FAR, "", null, undefined, "w1:p2", 5 as unknown as string, "popup-1", "ffffffff~w1:p1", `${BOX}~`]) assert.notEqual(bridgeOf(id), bridge, String(id));
});

test("a pane without a mark in another computer's team is not of this Mac", () => {
  show(snapshotOf({ panes: [{ pane_id: "w1:p5", workspace_id: `${BOX}~w1`, tab_id: `${BOX}~w1:t1` }, { pane_id: "w1:p6", workspace_id: "w7" }], workspaces: [{ workspace_id: "w8", machine: { id: BOX } }], tabs: [{ tab_id: "w8:t1", workspace_id: "w8", side: { console_pane_id: "w8:p1" } }] }));
  for (const id of ["w1:p5", "w1:p6", "w8", "w8:t1", "w8:p1"]) assert.equal(isHere(id), false, id);
});

test("without another computer everything named is of this Mac, and before the first list nothing is", () => {
  show(snapshotOf({}, false));
  assert.deepEqual(["w1:p1", "w1:p77", "popup-1", "", FAR].map(isHere), [true, true, true, false, false]);
  store.snapshot = null;
  assert.equal(isHere("w1:p1"), false);
});

test("a popup is of this Mac only when this Mac's daemon opened it", () => {
  const popup = { popup_id: "popup-1", pane_id: "w1:p30" };
  for (const from of [undefined, BOX, ""]) {
    learnFrom({ event: "popup_opened", data: { popup }, ...(from === undefined ? {} : { from }) });
    assert.equal(isHere("popup-1"), false);
  }
  learnFrom({ event: "popup_opened", data: { popup }, from: "here" });
  assert.deepEqual(["popup-1", "w1:p30"].map((id) => bridgeOf(id) === bridge), [true, true]);
});

test("a request of a pane nobody vouches for is held, sent when this Mac names it, and refused if it never does", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const pass = async (ms: number) => {
    for (let at = 0; at < ms; at += 50) {
      t.mock.timers.tick(50);
      for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    }
  };
  const soon = bridgeOf("w1:p40");
  const never = bridgeOf("");
  soon.notify("pane.write", { data: "a" });
  soon.notify("pane.write", { data: "b" });
  const asked = never.runStatus("whoami", 5, { workspace_id: null, tab_id: null, pane_id: "", pane_cwd: null }).then(() => "ran", (error: Error) => error.message);
  never.openExternal("file:///Users/me/a");
  never.runShell("id", { workspace_id: null, tab_id: null, pane_id: "", pane_cwd: null });
  await pass(200);
  assert.deepEqual(calls, []);
  show(snapshotOf({ panes: [{ pane_id: "w1:p40", workspace_id: "w1", tab_id: "w1:t1" }] }));
  await pass(100);
  assert.deepEqual(made("notify").map(([, params]) => (params as { data: string }).data), ["a", "b"]);
  await pass(6_000);
  assert.equal(await asked, "이 칸이 어느 컴퓨터의 것인지 확인하지 못했습니다");
  assert.deepEqual([made("runStatus"), made("runShell"), made("openExternal")], [[], [], []]);
  assert.equal(bridgeOf("w1:p40"), bridge);
});

test("a command of this Mac's settings keeps this Mac's place, and has none while another computer is looked at", () => {
  const own = { workspace_id: "w1", tab_id: "w1:t1", pane_id: "w1:p1", pane_cwd: "/Users/me/work" };
  assert.equal(hereOnly(own), own);
  const none = { workspace_id: null, tab_id: null, pane_id: null, pane_cwd: null };
  for (const pane_id of [FAR, "", null]) assert.deepEqual(hereOnly({ workspace_id: `${BOX}~w1`, tab_id: `${BOX}~w1:t1`, pane_id, pane_cwd: "/box:/work" }), none);
});

test("text typed into a pane nobody vouches for is not lost without a word", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const shown = document.createElement("div");
  initToasts(shown);
  store.configPayload = { config: { ui: { toast: { handler: { position: "bottom-right" } } } } } as unknown as typeof store.configPayload;
  const wait = async () => {
    for (let at = 0; at < 6_000; at += 50) {
      t.mock.timers.tick(50);
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    }
  };
  const pane = bridgeOf("w1:p50");
  pane.notify("pane.set_size", { pane_id: "w1:p50", cols: 80, rows: 24 });
  await wait();
  assert.equal(textOf(shown), "");
  for (const data of ["l", "s", "\r"]) pane.notify("pane.write", { pane_id: "w1:p50", data });
  await wait();
  assert.equal(textOf(shown).split("친 글을 보내지 못해 버렸습니다").length - 1, 1);
  assert.deepEqual(made("notify"), []);
});
