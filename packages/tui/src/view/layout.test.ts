import assert from "node:assert/strict";
import { test } from "node:test";
import type { LayoutNode } from "@handler/shared";
import { Grid } from "../grid.js";
import { drawBorders, offsetAt, placePanes, thumbOf, type Chrome } from "./layout.js";

const pane = (id: string): LayoutNode => ({ type: "pane", pane_id: id });
const three: LayoutNode = { type: "split", direction: "right", ratio: 0.5, first: pane("a"), second: { type: "split", direction: "down", ratio: 0.5, first: pane("b"), second: pane("c") } };

function drawn(chrome: Chrome, root = three, many?: boolean): string[] {
  const grid = new Grid(12, 6);
  const { panes } = placePanes(root, { x: 0, y: 0, width: 12, height: 6 }, chrome, many);
  for (const { paneId, inner } of panes) grid.fill(inner, 0, paneId);
  drawBorders(grid, panes, "a", chrome.gaps, { focused: 0, other: 0 });
  return Array.from({ length: 6 }, (_, y) => grid.line(y));
}

test("with gaps each pane has its own box", () => {
  assert.deepEqual(drawn({ borders: "auto", gaps: true, outer: true }), ["┌────┐┌────┐", "│aaaa││bbbb│", "│aaaa│└────┘", "│aaaa│┌────┐", "│aaaa││cccc│", "└────┘└────┘"]);
});

test("without gaps panes share one line, joined where lines meet", () => {
  assert.deepEqual(drawn({ borders: "auto", gaps: false, outer: true }), ["┌─────┬────┐", "│aaaaa│bbbb│", "│aaaaa│bbbb│", "│aaaaa├────┤", "│aaaaa│cccc│", "└─────┴────┘"]);
});

test("without the outside frame only the lines between panes stay", () => {
  assert.deepEqual(drawn({ borders: "auto", gaps: false, outer: false }), ["aaaaaa│bbbbb", "aaaaaa│bbbbb", "aaaaaa│bbbbb", "aaaaaa├─────", "aaaaaa│ccccc", "aaaaaa│ccccc"]);
});

test("without borders a gap leaves one empty cell, and no gap leaves none", () => {
  assert.deepEqual(drawn({ borders: "off", gaps: true, outer: true }), ["aaaaa bbbbbb", "aaaaa bbbbbb", "aaaaa       ", "aaaaa cccccc", "aaaaa cccccc", "aaaaa cccccc"]);
  assert.deepEqual(drawn({ borders: "off", gaps: false, outer: true }), ["aaaaaabbbbbb", "aaaaaabbbbbb", "aaaaaabbbbbb", "aaaaaacccccc", "aaaaaacccccc", "aaaaaacccccc"]);
});

test("a lone pane has a frame only when it is asked for, and a zoomed one keeps it", () => {
  const framed = (lines: string[]) => lines[0]!.startsWith("┌");
  assert.equal(framed(drawn({ borders: "auto", gaps: true, outer: true }, pane("a"))), false);
  assert.equal(framed(drawn({ borders: "always", gaps: true, outer: true }, pane("a"))), true);
  assert.equal(framed(drawn({ borders: "always", gaps: true, outer: false }, pane("a"))), false);
  assert.equal(framed(drawn({ borders: "auto", gaps: true, outer: true }, pane("a"), true)), true);
});

test("the thumb of a scroll bar and the row under the mouse say the same place", () => {
  const scrolled = (offset: number) => ({ most: 180, offset, rows: 20 });
  assert.deepEqual(thumbOf(scrolled(0), 20), { top: 18, length: 2 });
  assert.deepEqual(thumbOf(scrolled(180), 20), { top: 0, length: 2 });
  assert.equal(thumbOf({ most: 0, offset: 0, rows: 20 }, 20), null);
  assert.equal(offsetAt(scrolled(0), 20, 0), 180);
  assert.equal(offsetAt(scrolled(0), 20, 18), 0);
  assert.equal(offsetAt(scrolled(0), 20, 99), 0);
  assert.equal(thumbOf(scrolled(offsetAt(scrolled(0), 20, 7)), 20)?.top, 7);
});
