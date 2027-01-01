import type { LayoutNode, SplitDirection } from "@handler/shared";
import type { Grid, Rect } from "../grid.js";

export interface Chrome {
  borders: "auto" | "always" | "off";
  gaps: boolean;
  outer: boolean;
}

export interface Edges {
  left: boolean;
  top: boolean;
  right: boolean;
  bottom: boolean;
}

export interface PanePlace {
  paneId: string;
  outer: Rect;
  inner: Rect;
  edges: Edges;
  bar: Rect | null;
}

export interface Divider {
  rect: Rect;
  path: boolean[];
  direction: SplitDirection;
  area: Rect;
}

const NO_EDGES: Edges = { left: false, top: false, right: false, bottom: false };
const [UP, DOWN, LEFT, RIGHT] = [1, 2, 4, 8];
const LINES = " ││││┘┐┤─└┌├─┴┬┼".split("");
LINES[LEFT] = "─";
LINES[RIGHT] = "─";

export function wholePlace(paneId: string, area: Rect): PanePlace {
  return { paneId, outer: area, inner: area, edges: NO_EDGES, bar: null };
}

export function withBar(place: PanePlace): PanePlace {
  const { inner } = place;
  if (inner.width <= 4) return place;
  return { ...place, inner: { ...inner, width: inner.width - 1 }, bar: { x: inner.x + inner.width - 1, y: inner.y, width: 1, height: inner.height } };
}

export function placePanes(root: LayoutNode, area: Rect, chrome: Chrome, many = root.type === "split"): { panes: PanePlace[]; dividers: Divider[] } {
  const panes: PanePlace[] = [];
  const dividers: Divider[] = [];
  const { gaps, outer } = chrome;
  const boxed = chrome.borders === "always" || (chrome.borders === "auto" && many);
  const spaced = many && gaps && chrome.borders === "off";
  const least = boxed ? 3 : spaced ? 2 : 1;
  const [end, floor] = [area.x + area.width, area.y + area.height];
  const walk = (node: LayoutNode, rect: Rect, path: boolean[]) => {
    if (node.type === "pane") {
      if (!node.pane_id) return;
      const [beside, below] = [rect.x + rect.width < end, rect.y + rect.height < floor];
      const own = { ...rect, width: rect.width - (spaced && beside ? 1 : 0), height: rect.height - (spaced && below ? 1 : 0) };
      const edges = boxed ? { left: outer || rect.x > area.x, top: outer || rect.y > area.y, right: beside ? gaps : outer, bottom: below ? gaps : outer } : NO_EDGES;
      const inner = { x: own.x + Number(edges.left), y: own.y + Number(edges.top), width: Math.max(0, own.width - Number(edges.left) - Number(edges.right)), height: Math.max(0, own.height - Number(edges.top) - Number(edges.bottom)) };
      panes.push({ paneId: node.pane_id, outer: own, inner, edges, bar: null });
      return;
    }
    const across = node.direction === "right";
    const total = across ? rect.width : rect.height;
    const first = Math.max(least, Math.min(total - least, Math.round(total * node.ratio)));
    const [a, b] = across ? [{ ...rect, width: first }, { ...rect, x: rect.x + first, width: total - first }] : [{ ...rect, height: first }, { ...rect, y: rect.y + first, height: total - first }];
    const [back, thick] = boxed ? (gaps ? [1, 2] : [0, 1]) : spaced ? [1, 1] : [0, 0];
    if (thick > 0) dividers.push({ rect: across ? { x: b!.x - back, y: rect.y, width: thick, height: rect.height } : { x: rect.x, y: b!.y - back, width: rect.width, height: thick }, path, direction: node.direction, area: rect });
    walk(node.first, a!, [...path, false]);
    walk(node.second, b!, [...path, true]);
  };
  walk(root, area, []);
  return { panes, dividers };
}

export function drawBorders(grid: Grid, panes: PanePlace[], focused: string | null, gaps: boolean, look: { focused: number; other: number }): void {
  const cells = new Map<number, number>();
  const add = (x: number, y: number, bits: number) => cells.set(y * grid.cols + x, (cells.get(y * grid.cols + x) ?? 0) | bits);
  for (const { outer: { x, y, width, height }, edges } of panes) {
    const [right, bottom] = [x + width - 1, y + height - 1];
    for (const [shown, row] of [[edges.top, y], [edges.bottom, bottom]] as const) if (shown) for (let col = x; col <= right; col += 1) add(col, row, (col > x ? LEFT : 0) | (col < right ? RIGHT : 0));
    for (const [shown, col] of [[edges.left, x], [edges.right, right]] as const) if (shown) for (let row = y; row <= bottom; row += 1) add(col, row, (row > y ? UP : 0) | (row < bottom ? DOWN : 0));
  }
  if (!gaps) {
    for (const [at, bits] of [...cells]) {
      for (const [step, lines, here, there] of [[1, LEFT | RIGHT, RIGHT, LEFT], [grid.cols, UP | DOWN, DOWN, UP]] as const) {
        const next = cells.get(at + step);
        if (next === undefined || !(bits & lines) || !(next & lines) || (step === 1 && (at + 1) % grid.cols === 0)) continue;
        cells.set(at, cells.get(at)! | here);
        cells.set(at + step, next | there);
      }
    }
  }
  const own = panes.find(({ paneId }) => paneId === focused)?.outer;
  const reach = gaps ? 0 : 1;
  for (const [at, bits] of cells) {
    const [x, y] = [at % grid.cols, Math.floor(at / grid.cols)];
    const near = !!own && x >= own.x && y >= own.y && x < own.x + own.width + reach && y < own.y + own.height + reach;
    grid.put(x, y, LINES[bits]!, near ? look.focused : look.other, 1);
  }
}

export interface Scrolled {
  most: number;
  offset: number;
  rows: number;
}

export function thumbOf({ most, offset, rows }: Scrolled, height: number): { top: number; length: number } | null {
  if (most <= 0 || height <= 0) return null;
  const length = Math.max(1, Math.min(height, Math.round((rows * height) / (most + rows))));
  return { top: Math.round(((most - offset) * (height - length)) / most), length };
}

export function offsetAt(scrolled: Scrolled, height: number, top: number): number {
  const thumb = thumbOf(scrolled, height);
  const room = height - (thumb?.length ?? height);
  if (room <= 0) return 0;
  return scrolled.most - Math.round((Math.max(0, Math.min(room, top)) * scrolled.most) / room);
}
