import assert from "node:assert/strict";
import { test } from "node:test";
import { planParts, type Placed } from "./part-order.js";

const placed = (owner: string, place: Placed["place"], order = 50): Placed => ({ owner, place, order });

test("the last replacement wins and wraps go from the inside out", () => {
  const plan = planParts([placed("b", "replace"), placed("a", "replace"), placed("c", "wrap", 90), placed("d", "wrap", 10), placed("e", "before"), placed("f", "end")]);
  assert.equal(plan.base?.owner, "b");
  assert.deepEqual(plan.wraps.map(({ owner }) => owner), ["d", "c"]);
  assert.deepEqual([plan.before.length, plan.after.length, plan.start.length, plan.end.length], [1, 0, 0, 1]);
  assert.equal(planParts([placed("a", "replace", 90), placed("b", "replace", 10)]).base?.owner, "a");
  assert.equal(planParts([]).base, null);
});
