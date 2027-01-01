import assert from "node:assert/strict";
import { test } from "node:test";
import { FOREGROUND_TICK_MS, ForegroundWatch, movedSince } from "./foreground-watch.js";

const START = 1_000_000;

function reads(seconds: number, move: (now: number, terminal: { activeAt: number; lastInputAt: number }) => void): number[] {
  const terminal = { activeAt: START - 120_000, lastInputAt: 0, exited: false };
  const watch = new ForegroundWatch();
  watch.due([["p", terminal]], START - 60_000);
  watch.due([["p", terminal]], START - 2_000);
  const at: number[] = [];
  for (let now = START; now < START + seconds * 1000; now += FOREGROUND_TICK_MS) {
    move(now, terminal);
    if (watch.due([["p", terminal]], now)) at.push((now - START) / 1000);
  }
  return at;
}

test("a terminal that doesn't move is read only once a minute", () => {
  assert.equal(reads(180, () => undefined).length, 3);
});

test("it is read right after typing", () => {
  const at = reads(40, (now, terminal) => {
    if (now === START + 20_000) terminal.activeAt = terminal.lastInputAt = now;
  });
  assert.deepEqual(at.filter((second) => second >= 20 && second < 26), [20, 22, 24]);
});

test("it is read every 10 seconds while a log runs, and right away when it stops", () => {
  const at = reads(60, (now, terminal) => {
    if (now < START + 41_000) terminal.activeAt = now - 1;
  });
  assert.deepEqual(at.filter((second) => second < 42), [0, 2, 4, 14, 24, 34]);
  assert.ok(at.includes(42));
});

test("a folder read right after typing is read again if there is output later", () => {
  const typed = { lastInputAt: START, activeAt: START, exited: false };
  assert.equal(movedSince(typed, START - 1), true);
  assert.equal(movedSince(typed, START + 10), false);
  assert.equal(movedSince({ ...typed, activeAt: START + 200 }, START + 10), true);
  assert.equal(movedSince({ ...typed, activeAt: START + 60_000 }, START + 30_000), false);
  assert.equal(movedSince({ ...typed, exited: true }, START - 1), false);
});
