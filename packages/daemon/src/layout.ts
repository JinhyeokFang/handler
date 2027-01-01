import type { LayoutNode, PaneDirection, PaneLayoutRect, SplitDirection } from "@handler/shared";

export interface PaneRect {
  paneId: string;
  rect: PaneLayoutRect;
}

export interface SplitBorder {
  pos: number;
  direction: SplitDirection;
  ratio: number;
  area: PaneLayoutRect;
  path: boolean[];
}

export const MIN_SPLIT_RATIO = 0.1;
export const MAX_SPLIT_RATIO = 0.9;

export function f32(value: number): number {
  const rounded = Math.fround(value);
  for (let precision = 1; precision <= 9; precision++) {
    const candidate = Number(rounded.toPrecision(precision));
    if (Math.fround(candidate) === rounded) return candidate;
  }
  return rounded;
}

export function validSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return f32(Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio)));
}

function roundHalfAway(value: number): number {
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

export function splitRect(area: PaneLayoutRect, direction: SplitDirection, ratio: number): [PaneLayoutRect, PaneLayoutRect] {
  if (direction === "right") {
    const firstWidth = Math.max(0, roundHalfAway(Math.fround(Math.fround(area.width) * Math.fround(ratio))));
    const secondWidth = Math.max(0, area.width - firstWidth);
    return [
      { x: area.x, y: area.y, width: firstWidth, height: area.height },
      { x: area.x + firstWidth, y: area.y, width: secondWidth, height: area.height },
    ];
  }
  const firstHeight = Math.max(0, roundHalfAway(Math.fround(Math.fround(area.height) * Math.fround(ratio))));
  const secondHeight = Math.max(0, area.height - firstHeight);
  return [
    { x: area.x, y: area.y, width: area.width, height: firstHeight },
    { x: area.x, y: area.y + firstHeight, width: area.width, height: secondHeight },
  ];
}

export function paneRects(root: LayoutNode, area: PaneLayoutRect): PaneRect[] {
  const result: PaneRect[] = [];
  const walk = (node: LayoutNode, rect: PaneLayoutRect) => {
    if (node.type === "pane") {
      if (node.pane_id) result.push({ paneId: node.pane_id, rect });
      return;
    }
    const [first, second] = splitRect(rect, node.direction, node.ratio);
    walk(node.first, first);
    walk(node.second, second);
  };
  walk(root, area);
  return result;
}

export function splitBorders(root: LayoutNode, area: PaneLayoutRect): SplitBorder[] {
  const result: SplitBorder[] = [];
  const walk = (node: LayoutNode, rect: PaneLayoutRect, path: boolean[]) => {
    if (node.type === "pane") return;
    const [first, second] = splitRect(rect, node.direction, node.ratio);
    const pos = node.direction === "right" ? first.x + first.width : first.y + first.height;
    result.push({ pos, direction: node.direction, ratio: node.ratio, area: rect, path: [...path] });
    walk(node.first, first, [...path, false]);
    walk(node.second, second, [...path, true]);
  };
  walk(root, area, []);
  return result;
}

export function splitPathId(index: number, path: boolean[]): string {
  if (path.length === 0) return `split_${index}_root`;
  return `split_${index}_${path.map((right) => (right ? "1" : "0")).join("")}`;
}

function rangesOverlap(aStart: number, aLen: number, bStart: number, bLen: number): boolean {
  return aStart < bStart + bLen && aStart + aLen > bStart;
}

export interface PaneChrome {
  borders: "auto" | "always" | "off";
  outerBorders: boolean;
  gaps: boolean;
  scrollbars: boolean;
}

export function programSize(panes: PaneRect[], paneId: string, chrome: PaneChrome, several: boolean): { cols: number; rows: number } | null {
  const rect = panes.find((pane) => pane.paneId === paneId)?.rect;
  if (!rect) return null;
  const others = panes.filter((pane) => pane.paneId !== paneId).map((pane) => pane.rect);
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const hasRight = others.some((other) => other.x === right && rangesOverlap(rect.y, rect.height, other.y, other.height));
  const hasBelow = others.some((other) => other.y === bottom && rangesOverlap(rect.x, rect.width, other.x, other.width));
  let cols = rect.width;
  let rows = rect.height;
  if (chrome.borders === "always" || (chrome.borders === "auto" && several)) {
    const edge = (inner: boolean, shared: boolean) => ((inner || chrome.outerBorders) && (chrome.gaps || !shared) ? 1 : 0);
    cols -= edge(others.some((other) => other.x < rect.x), false) + edge(others.some((other) => other.x + other.width > right), hasRight);
    rows -= edge(others.some((other) => other.y < rect.y), false) + edge(others.some((other) => other.y + other.height > bottom), hasBelow);
  } else if (several && chrome.gaps && chrome.borders === "off") {
    cols -= hasRight && cols > 1 ? 1 : 0;
    rows -= hasBelow && rows > 1 ? 1 : 0;
  }
  if (chrome.scrollbars && cols > 4) cols -= 1;
  return { cols, rows };
}

function rangeOverlapAmount(aStart: number, aLen: number, bStart: number, bLen: number): number {
  return Math.max(0, Math.min(aStart + aLen, bStart + bLen) - Math.max(aStart, bStart));
}

function rangeCenterDistance(aStart: number, aLen: number, bStart: number, bLen: number): number {
  return Math.abs(aStart * 2 + aLen - (bStart * 2 + bLen));
}

export function findInDirection(sourceId: string, direction: PaneDirection, panes: PaneRect[]): string | null {
  const source = panes.find((p) => p.paneId === sourceId);
  if (!source) return null;
  const fr = source.rect;
  let best: { key: number[]; id: string } | null = null;
  panes.forEach((pane, index) => {
    if (pane.paneId === sourceId) return;
    const r = pane.rect;
    const inDirection =
      direction === "left"
        ? r.x + r.width <= fr.x && rangesOverlap(r.y, r.height, fr.y, fr.height)
        : direction === "right"
          ? r.x >= fr.x + fr.width && rangesOverlap(r.y, r.height, fr.y, fr.height)
          : direction === "up"
            ? r.y + r.height <= fr.y && rangesOverlap(r.x, r.width, fr.x, fr.width)
            : r.y >= fr.y + fr.height && rangesOverlap(r.x, r.width, fr.x, fr.width);
    if (!inDirection) return;
    const edgeDistance =
      direction === "left"
        ? Math.max(0, fr.x - (r.x + r.width))
        : direction === "right"
          ? Math.max(0, r.x - (fr.x + fr.width))
          : direction === "up"
            ? Math.max(0, fr.y - (r.y + r.height))
            : Math.max(0, r.y - (fr.y + fr.height));
    const horizontal = direction === "left" || direction === "right";
    const overlap = horizontal ? rangeOverlapAmount(r.y, r.height, fr.y, fr.height) : rangeOverlapAmount(r.x, r.width, fr.x, fr.width);
    const center = horizontal ? rangeCenterDistance(r.y, r.height, fr.y, fr.height) : rangeCenterDistance(r.x, r.width, fr.x, fr.width);
    const key = [edgeDistance, -overlap, center, index];
    if (!best || compareKeys(key, best.key) < 0) best = { key, id: pane.paneId };
  });
  return (best as { key: number[]; id: string } | null)?.id ?? null;
}

function compareKeys(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!;
  }
  return 0;
}

function splitEdgeDistance(split: SplitBorder, focused: PaneLayoutRect, nav: PaneDirection): number {
  switch (nav) {
    case "left":
      return Math.abs(split.pos - focused.x);
    case "right":
      return Math.abs(split.pos - (focused.x + focused.width));
    case "up":
      return Math.abs(split.pos - focused.y);
    case "down":
      return Math.abs(split.pos - (focused.y + focused.height));
  }
}

function splitAreaOverlapsFocused(split: SplitBorder, focused: PaneLayoutRect, nav: PaneDirection): boolean {
  return nav === "left" || nav === "right"
    ? rangesOverlap(split.area.y, split.area.height, focused.y, focused.height)
    : rangesOverlap(split.area.x, split.area.width, focused.x, focused.width);
}

const OPPOSITE: Record<PaneDirection, PaneDirection> = { left: "right", right: "left", up: "down", down: "up" };

function nearestResizeSplit(splits: SplitBorder[], target: SplitDirection, focused: PaneLayoutRect, nav: PaneDirection): SplitBorder | null {
  let best: SplitBorder | null = null;
  let bestDistance = Infinity;
  for (const split of splits) {
    if (split.direction !== target) continue;
    if (!splitAreaOverlapsFocused(split, focused, nav)) continue;
    const distance = splitEdgeDistance(split, focused, nav);
    if (distance > 1) continue;
    if (distance < bestDistance) {
      best = split;
      bestDistance = distance;
    }
  }
  return best;
}

export function getRatioAt(node: LayoutNode, path: boolean[]): number | null {
  if (node.type === "pane") return null;
  if (path.length === 0) return node.ratio;
  return getRatioAt(path[0] ? node.second : node.first, path.slice(1));
}

export function setRatioAt(node: LayoutNode, path: boolean[], ratio: number): LayoutNode | null {
  if (node.type === "pane") return null;
  if (path.length === 0) return { ...node, ratio };
  if (path[0]) {
    const second = setRatioAt(node.second, path.slice(1), ratio);
    return second ? { ...node, second } : null;
  }
  const first = setRatioAt(node.first, path.slice(1), ratio);
  return first ? { ...node, first } : null;
}

export function setRatioClamped(node: LayoutNode, path: boolean[], ratio: number): LayoutNode | null {
  return setRatioAt(node, path, f32(Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio))));
}

export function resizePane(root: LayoutNode, paneId: string, nav: PaneDirection, delta: number, area: PaneLayoutRect): LayoutNode | null {
  const focused = paneRects(root, area).find((p) => p.paneId === paneId);
  if (!focused) return null;
  const splits = splitBorders(root, area);
  const target: SplitDirection = nav === "left" || nav === "right" ? "right" : "down";
  const grows = nav === "right" || nav === "down";
  const best = nearestResizeSplit(splits, target, focused.rect, nav) ?? nearestResizeSplit(splits, target, focused.rect, OPPOSITE[nav]);
  if (!best) return null;
  const current = getRatioAt(root, best.path) ?? 0.5;
  const next = setRatioClamped(root, best.path, Math.fround(Math.fround(current) + Math.fround(grows ? delta : -delta)));
  if (!next) return null;
  return getRatioAt(next, best.path) === current ? null : next;
}

export function swapPaneIds(node: LayoutNode, first: string, second: string): LayoutNode {
  if (node.type === "pane") {
    if (node.pane_id === first) return { ...node, pane_id: second };
    if (node.pane_id === second) return { ...node, pane_id: first };
    return node;
  }
  return { ...node, first: swapPaneIds(node.first, first, second), second: swapPaneIds(node.second, first, second) };
}

export function insertPaneNear(node: LayoutNode, target: string, moved: string, direction: SplitDirection, ratio: number): LayoutNode {
  if (node.type === "pane") {
    if (node.pane_id !== target) return node;
    return { type: "split", direction, ratio: validSplitRatio(ratio), first: { type: "pane", pane_id: target }, second: { type: "pane", pane_id: moved } };
  }
  return { ...node, first: insertPaneNear(node.first, target, moved, direction, ratio), second: insertPaneNear(node.second, target, moved, direction, ratio) };
}

export function layoutLeafCount(node: LayoutNode): number {
  return node.type === "pane" ? 1 : layoutLeafCount(node.first) + layoutLeafCount(node.second);
}

export function firstLayoutLeaf(node: LayoutNode): Extract<LayoutNode, { type: "pane" }> {
  return node.type === "pane" ? node : firstLayoutLeaf(node.first);
}

export function parseSplitPath(value: unknown): boolean[] | null {
  if (Array.isArray(value)) return value.every((v) => typeof v === "boolean") ? (value as boolean[]) : null;
  if (typeof value === "string" && /^[01]*$/.test(value)) return [...value].map((c) => c === "1");
  return null;
}
