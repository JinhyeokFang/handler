import assert from "node:assert/strict";
import { test } from "node:test";
import headless from "@xterm/headless";
import unicode11 from "@xterm/addon-unicode11";
import { drawChanges, Grid } from "./grid.js";
import { rgb, style, to256 } from "./style.js";

function terminal(cols: number, rows: number) {
  const term = new headless.Terminal({ cols, rows, allowProposedApi: true });
  term.loadAddon(new unicode11.Unicode11Addon() as never);
  term.unicode.activeVersion = "11";
  return term;
}

async function shown(term: ReturnType<typeof terminal>, data: string): Promise<string[]> {
  await new Promise<void>((resolve) => term.write(data, resolve));
  return Array.from({ length: term.rows }, (_, y) => term.buffer.active.getLine(y)!.translateToString(true));
}

test("drawing only the changes leaves the same screen as drawing everything", async () => {
  const words = ["\uac00\ub098\ub2e4", "abc", "👍ok", "x", "", "\ub77c a \ub9c8", "●─│", "long text here"];
  const term = terminal(20, 6);
  let before: Grid | null = null;
  for (let round = 0; round < 60; round += 1) {
    const grid = new Grid(20, 6);
    for (let y = 0; y < 6; y += 1) grid.put((round * 7 + y * 3) % 12, y, words[(round * 5 + y) % words.length]!, style((round + y) % 8));
    const lines = await shown(term, drawChanges(before, grid, "256"));
    assert.deepEqual(lines.map((line) => line.trimEnd()), Array.from({ length: 6 }, (_, y) => grid.line(y).trimEnd()));
    before = grid;
  }
});

test("nothing is written when nothing changed", () => {
  const grid = new Grid(10, 2);
  grid.put(0, 0, "abc", 0);
  const same = new Grid(10, 2);
  same.put(0, 0, "abc", 0);
  assert.equal(drawChanges(grid, same, "true"), "");
});

test("covering half of a wide letter clears the other half", () => {
  const grid = new Grid(6, 1);
  grid.put(0, 0, "\uac00\ub098", 0);
  grid.put(1, 0, "x", 0);
  assert.equal(grid.line(0), " x\ub098  ");
});

test("true colors are brought down to the nearest of 256", () => {
  assert.equal(to256(rgb("#ff0000") - 0x1000000), 196);
  assert.equal(to256(rgb("#808080") - 0x1000000), 244);
});
