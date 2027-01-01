import type { LayoutNode, SplitDirection } from "@handler/shared";
import type { Rect } from "../grid.js";

export interface PanePlace {
  paneId: string;
  outer: Rect;
  inner: Rect;
}

export interface Divider {
  rect: Rect;
  path: boolean[];
  direction: SplitDirection;
  area: Rect;
}

export function placePanes(root: LayoutNode, area: Rect, boxed: boolean): { panes: PanePlace[]; dividers: Divider[] } {
  const panes: PanePlace[] = [];
  const dividers: Divider[] = [];
  const gap = boxed ? 0 : 1;
  const walk = (node: LayoutNode, rect: Rect, path: boolean[]) => {
    if (node.type === "pane") {
      const inner = boxed ? { x: rect.x + 1, y: rect.y + 1, width: Math.max(0, rect.width - 2), height: Math.max(0, rect.height - 2) } : rect;
      if (node.pane_id) panes.push({ paneId: node.pane_id, outer: rect, inner });
      return;
    }
    const across = node.direction === "right";
    const total = (across ? rect.width : rect.height) - gap;
    const least = boxed ? 3 : 1;
    const first = Math.max(least, Math.min(total - least, Math.round(total * node.ratio)));
    const [a, b] = across
      ? [{ ...rect, width: first }, { ...rect, x: rect.x + first + gap, width: total - first }]
      : [{ ...rect, height: first }, { ...rect, y: rect.y + first + gap, height: total - first }];
    const line = across ? { x: rect.x + first - (boxed ? 1 : 0), y: rect.y, width: boxed ? 2 : 1, height: rect.height } : { x: rect.x, y: rect.y + first - (boxed ? 1 : 0), width: rect.width, height: boxed ? 2 : 1 };
    dividers.push({ rect: line, path, direction: node.direction, area: rect });
    walk(node.first, a!, [...path, false]);
    walk(node.second, b!, [...path, true]);
  };
  walk(root, area, []);
  return { panes, dividers };
}
