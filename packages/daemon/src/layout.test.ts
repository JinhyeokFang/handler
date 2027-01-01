import { test } from "node:test";
import assert from "node:assert/strict";
import type { LayoutNode } from "@handler/shared";
import { f32, findInDirection, paneRects, parseSplitPath, resizePane, setRatioClamped, splitBorders, splitPathId, swapPaneIds, validSplitRatio } from "./layout.js";

const area = { x: 0, y: 0, width: 193, height: 60 };
const pane = (id: string): LayoutNode => ({ type: "pane", pane_id: id });

test("split rects round half away from zero like herdr's f32 math", () => {
  const root: LayoutNode = { type: "split", direction: "right", ratio: 0.5, first: pane("a"), second: pane("b") };
  assert.deepEqual(
    paneRects(root, area).map((p) => p.rect),
    [
      { x: 0, y: 0, width: 97, height: 60 },
      { x: 97, y: 0, width: 96, height: 60 },
    ],
  );
  const borders = splitBorders(root, area);
  assert.equal(splitPathId(0, borders[0]!.path), "split_0_root");
  assert.equal(borders[0]!.pos, 97);
});

test("split path ids join first/second steps as 0 and 1", () => {
  assert.equal(splitPathId(2, [false, true]), "split_2_01");
  assert.deepEqual(parseSplitPath([true, false]), [true, false]);
  assert.deepEqual(parseSplitPath("10"), [true, false]);
  assert.equal(parseSplitPath(["x"]), null);
});

test("ratios clamp to 0.1..0.9 and print as the shortest f32", () => {
  assert.equal(validSplitRatio(0.95), 0.9);
  assert.equal(validSplitRatio(Number.NaN), 0.5);
  assert.equal(f32(0.3), 0.3);
  const root: LayoutNode = { type: "split", direction: "down", ratio: 0.5, first: pane("a"), second: pane("b") };
  const next = setRatioClamped(root, [], 0.01);
  assert.equal(next?.type === "split" ? next.ratio : null, 0.1);
  assert.equal(setRatioClamped(root, [true], 0.4), null);
});

test("directional neighbors prefer the closest edge then the widest overlap", () => {
  const root: LayoutNode = {
    type: "split",
    direction: "right",
    ratio: 0.5,
    first: pane("left"),
    second: { type: "split", direction: "down", ratio: 0.5, first: pane("top"), second: pane("bottom") },
  };
  const rects = paneRects(root, area);
  assert.equal(findInDirection("left", "right", rects), "top");
  assert.equal(findInDirection("bottom", "left", rects), "left");
  assert.equal(findInDirection("top", "down", rects), "bottom");
  assert.equal(findInDirection("left", "left", rects), null);
});

test("resize moves the nearest split on the requested edge", () => {
  const root: LayoutNode = { type: "split", direction: "right", ratio: 0.5, first: pane("a"), second: pane("b") };
  const grown = resizePane(root, "a", "right", 0.1, area);
  assert.equal(grown?.type === "split" ? grown.ratio : null, 0.6);
  const shrunk = resizePane(root, "b", "right", 0.1, area);
  assert.equal(shrunk?.type === "split" ? shrunk.ratio : null, 0.6);
  assert.equal(resizePane(root, "a", "up", 0.1, area), null);
});

test("swap keeps the tree shape and exchanges pane ids", () => {
  const root: LayoutNode = { type: "split", direction: "right", ratio: 0.3, first: pane("a"), second: pane("b") };
  assert.deepEqual(swapPaneIds(root, "a", "b"), { type: "split", direction: "right", ratio: 0.3, first: pane("b"), second: pane("a") });
});
