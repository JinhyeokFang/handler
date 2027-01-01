import assert from "node:assert/strict";
import { before, test } from "node:test";
import type { MachineState, SessionSnapshot } from "@handler/shared";

const KEY = "handler.tabPairs";
const FAR = "0123abcd~w1:t1";
const saved = new Map<string, string>();
const pair = JSON.stringify([{ first: "w1:t1", second: FAR, direction: "right", ratio: 0.5 }]);

let pairs: typeof import("./tab-pairs.js");
let machines: typeof import("./saved-machines.js");
let store: (typeof import("./store.js"))["store"];

before(async () => {
  const handler = { home: "/", onPref: () => undefined, readPref: (key: string) => saved.get(key) ?? null, writePref: (key: string, value: string) => saved.set(key, value) };
  const quiet = () => undefined;
  Object.assign(globalThis, { window: { handler, addEventListener: quiet, location: { search: "" } }, location: { search: "" }, localStorage: { getItem: () => null }, document: { body: { classList: { contains: () => false } }, addEventListener: quiet, createElement: () => ({ style: {}, classList: { add: quiet } }) } });
  saved.set(KEY, pair);
  pairs = await import("./tab-pairs.js");
  machines = await import("./saved-machines.js");
  ({ store } = await import("./store.js"));
});

const show = (tabs: string[], far: boolean) => {
  store.snapshot = { workspaces: [{ workspace_id: "w1" }, ...(far ? [{ workspace_id: "0123abcd~w1", machine: { id: "0123abcd" } }] : [])], tabs: tabs.map((tab_id) => ({ tab_id, workspace_id: tab_id.replace(/:.*/, "") })), panes: [] } as unknown as SessionSnapshot;
};

test("tabs of two computers side by side stay so until the other computer has answered", () => {
  show(["w1:t1"], false);
  pairs.dropClosedPairs(undefined);
  machines.setSavedMachines([{ place: "0123abcd" } as MachineState]);
  pairs.dropClosedPairs(undefined);
  assert.equal(saved.get(KEY), pair);
  show(["w1:t1", FAR], true);
  assert.deepEqual(pairs.tabsIn(pairs.groupOf("w1:t1")!), ["w1:t1", FAR]);
});

test("a tab the other computer no longer has, or a computer taken off the list, ends the pair", () => {
  show(["w1:t1"], true);
  pairs.dropClosedPairs(undefined);
  assert.equal(saved.get(KEY), "[]");
  assert.equal(machines.isAwaited("ffffffff~w1:t1"), false);
  assert.equal(machines.isAwaited("w1:t1"), false);
});
