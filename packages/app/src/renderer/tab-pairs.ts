import type { LayoutNode, TabInfo } from "@handler/shared";
import { bridge } from "./bridge.js";
import { prefs } from "./prefs.js";
import { isAwaited } from "./saved-machines.js";
import { store } from "./store.js";
import { seatKey } from "./windows.js";

const KEY = seatKey("handler.tabPairs");
const MIN_PANE = { right: 240, down: 300 };
const CENTER = 0.28;
const KEEP_SIDE = 0.04;
const DIVIDER_PX = 13;

export type Side = "left" | "right" | "up" | "down";
export type TileDirection = "right" | "down";

export interface TileSplit {
  first: Tile;
  second: Tile;
  direction: TileDirection;
  ratio: number;
}

export type Tile = string | TileSplit;

type SavedGroup = TileSplit | { left: string; right: string; ratio: number };

const read = (): TileSplit[] =>
  (JSON.parse(prefs.getItem(KEY) ?? "[]") as SavedGroup[]).map((group) => ("left" in group ? { first: group.left, second: group.right, direction: "right", ratio: group.ratio } : group));
const save = (next: TileSplit[]) => prefs.setItem(KEY, JSON.stringify(next));

let groups = read();
let changed: () => void = () => undefined;
let room: Record<TileDirection, number> = { right: Infinity, down: Infinity };

prefs.watch(KEY, () => {
  groups = read();
  changed();
});

export function initTabPairs(render: () => void): void {
  changed = render;
}

export function tabsIn(tile: Tile): string[] {
  return typeof tile === "string" ? [tile] : [...tabsIn(tile.first), ...tabsIn(tile.second)];
}

export function shapeOf(tile: Tile): string {
  return typeof tile === "string" ? tile : `(${shapeOf(tile.first)} ${tile.direction} ${shapeOf(tile.second)})`;
}

function mapTabs(tile: Tile, change: (tabId: string) => Tile): Tile {
  return typeof tile === "string" ? change(tile) : { ...tile, first: mapTabs(tile.first, change), second: mapTabs(tile.second, change) };
}

function keepTabs(tile: Tile, keep: (tabId: string) => boolean): Tile | null {
  if (typeof tile === "string") return keep(tile) ? tile : null;
  const [first, second] = [keepTabs(tile.first, keep), keepTabs(tile.second, keep)];
  return first && second ? { ...tile, first, second } : (first ?? second);
}

function keepGroups(keep: (tabId: string) => boolean): TileSplit[] {
  return groups.map((group) => keepTabs(group, keep)).filter((tile): tile is TileSplit => tile !== null && typeof tile !== "string");
}

export function groupOf(tabId: string | null | undefined): TileSplit | null {
  if (!tabId || !store.tab(tabId)) return null;
  const group = groups.find((each) => tabsIn(each).includes(tabId));
  const live = group ? keepTabs(group, (each) => !!store.tab(each)) : null;
  return live && typeof live !== "string" ? live : null;
}

function nodeNeeds(node: LayoutNode, along: TileDirection): number {
  if (node.type === "pane") return MIN_PANE[along];
  const [first, second] = [nodeNeeds(node.first, along), nodeNeeds(node.second, along)];
  return node.direction === along ? first + second : Math.max(first, second);
}

export function roomNeeded(tile: Tile, along: TileDirection): number {
  if (typeof tile === "string") {
    const layout = store.layout(tile);
    return layout && !layout.zoomed ? nodeNeeds(layout.root, along) : MIN_PANE[along];
  }
  const [first, second] = [roomNeeded(tile.first, along), roomNeeded(tile.second, along)];
  return tile.direction === along ? first + second + DIVIDER_PX : Math.max(first, second);
}

function splitsAlong(tile: Tile, along: TileDirection): boolean {
  return typeof tile !== "string" && (tile.direction === along || splitsAlong(tile.first, along) || splitsAlong(tile.second, along));
}

function fits(tile: Tile): boolean {
  return (["right", "down"] as const).every((along) => !splitsAlong(tile, along) || roomNeeded(tile, along) <= room[along]);
}

export function shownTile(): { tile: Tile; path: string } | null {
  const tabId = store.focusedTab()?.tab_id;
  if (!tabId) return null;
  let tile: Tile = (document.body.classList.contains("mobile") ? null : groupOf(tabId)) ?? tabId;
  let path = "";
  while (typeof tile !== "string" && !fits(tile)) {
    const inFirst = tabsIn(tile.first).includes(tabId);
    tile = inFirst ? tile.first : tile.second;
    path += inFirst ? "0" : "1";
  }
  return { tile, path };
}

export function shownTabs(): string[] {
  const shown = shownTile();
  return shown ? tabsIn(shown.tile) : [];
}

export function setRoom({ width, height }: { width: number; height: number }): void {
  if (width === 0 || height === 0) return;
  const before = shownTabs().join(" ");
  room = { right: width, down: height };
  if (shownTabs().join(" ") !== before) changed();
}

export function tabUnits(tabs: TabInfo[]): TabInfo[][] {
  const units: TabInfo[][] = [];
  for (const tab of tabs) {
    if (units.some((unit) => unit.includes(tab))) continue;
    const group = groupOf(tab.tab_id);
    units.push(group ? tabsIn(group).map((tabId) => store.tab(tabId)!) : [tab]);
  }
  return units;
}

export function sideAt(x: number, y: number, last: Side | "center" | null, center: boolean): Side | "center" {
  const away: Record<Side | "center", number> = { left: x, right: 1 - x, up: y, down: 1 - y, center: center ? CENTER : Infinity };
  const nearest = (Object.keys(away) as (Side | "center")[]).reduce((a, b) => (away[b] < away[a] ? b : a));
  return last && away[last] - away[nearest] < KEEP_SIDE ? last : nearest;
}

export function moveTabs(given: string[], before: string | null, workspaceId = store.tab(given[0])?.workspace_id): void {
  const { snapshot } = store;
  const tabIds = given.filter((tabId) => store.tab(tabId)?.workspace_id === workspaceId);
  if (!snapshot || !workspaceId) return;
  const order = store.tabsOf(workspaceId).map((tab) => tab.tab_id);
  let next = before;
  for (const tabId of [...tabIds].reverse()) {
    const from = order.indexOf(tabId);
    const to = next === null ? order.length : order.indexOf(next);
    next = tabId;
    if (to === from || to === from + 1) continue;
    void bridge.request("tab.move", { tab_id: tabId, insert_index: to }).catch(() => undefined);
    order.splice(from, 1);
    order.splice(from < to ? to - 1 : to, 0, tabId);
  }
  store.snapshot = { ...snapshot, tabs: [...snapshot.tabs.filter((tab) => tab.workspace_id !== workspaceId), ...order.map((tabId) => store.tab(tabId)!)] };
  changed();
}

function focusTab(tabId: string): void {
  void bridge.request("tab.focus", { tab_id: tabId }).catch(() => undefined);
}

export function joinPlan(tabId: string, base: string, side: Side, whole = false): (() => void) | null {
  const before = groupOf(base) ?? base;
  const rest = keepTabs(before, (each) => each !== tabId);
  if (!rest || (!whole && base === tabId)) return null;
  const direction: TileDirection = side === "up" || side === "down" ? "down" : "right";
  const beside = (tile: Tile): TileSplit => (side === "left" || side === "up" ? { first: tabId, second: tile, direction, ratio: 0.5 } : { first: tile, second: tabId, direction, ratio: 0.5 });
  const after = (whole ? beside(rest) : mapTabs(rest, (each) => (each === base ? beside(each) : each))) as TileSplit;
  if (shapeOf(after) === shapeOf(before) || !fits(after)) return null;
  return () => {
    const joined = tabsIn(after);
    const team = store.tab(base)?.workspace_id;
    const order = store.tabsOf(team).map((tab) => tab.tab_id);
    moveTabs(joined, order.slice(order.indexOf(base) + 1).find((each) => !joined.includes(each)) ?? null, team);
    save([...keepGroups((each) => !joined.includes(each)), after]);
    focusTab(tabId);
  };
}

export function swapPlan(tabId: string, other: string): (() => void) | null {
  const before = groupOf(other);
  if (!before || tabId === other) return null;
  const swap = (each: string) => (each === tabId ? other : each === other ? tabId : each);
  if (fits(before) && !fits(mapTabs(before, swap))) return null;
  return () => {
    if (store.tab(other)?.workspace_id === store.tab(tabId)?.workspace_id) {
      const order = store.tabsOf(store.tab(other)?.workspace_id).map((tab) => swap(tab.tab_id));
      const [later, sooner] = [order.indexOf(tabId), order.indexOf(other)].sort((a, b) => b - a) as [number, number];
      for (const at of [later, sooner]) moveTabs([order[at]!], order[at + 1] ?? null);
    }
    save(groups.map((group) => mapTabs(group, swap) as TileSplit));
    focusTab(tabId);
  };
}

export function partTabs(tabId: string): void {
  save(groups.filter((group) => !tabsIn(group).includes(tabId)));
}

function editSplit(tile: Tile, path: string, edit: (split: TileSplit) => TileSplit): Tile {
  if (typeof tile === "string") return tile;
  if (path === "") return edit(tile);
  const at = path[0] === "0" ? "first" : "second";
  return { ...tile, [at]: editSplit(tile[at], path.slice(1), edit) };
}

function editGroup(tabId: string, path: string, edit: (split: TileSplit) => TileSplit): void {
  const live = groupOf(tabId);
  if (live) save(groups.map((group) => (tabsIn(group).includes(tabId) ? (editSplit(live, path, edit) as TileSplit) : group)));
}

export function setTileRatio(tabId: string, path: string, ratio: number): void {
  editGroup(tabId, path, (split) => ({ ...split, ratio }));
}

function countAlong(tile: Tile, along: TileDirection): number {
  return typeof tile === "string" || tile.direction !== along ? 1 : countAlong(tile.first, along) + countAlong(tile.second, along);
}

function evenSplit(split: TileSplit): TileSplit {
  const { direction } = split;
  const even = (tile: Tile) => (typeof tile === "string" || tile.direction !== direction ? tile : evenSplit(tile));
  return { ...split, first: even(split.first), second: even(split.second), ratio: countAlong(split.first, direction) / countAlong(split, direction) };
}

export function evenTiles(tabId: string, path: string): void {
  editGroup(tabId, path, evenSplit);
}

function nextTo(tile: Tile, tabId: string): string | undefined {
  if (typeof tile === "string") return undefined;
  const [own, other] = tabsIn(tile.first).includes(tabId) ? [tile.first, tile.second] : [tile.second, tile.first];
  return nextTo(own, tabId) ?? tabsIn(other).find((each) => store.tab(each));
}

export function takeOut(tabId: string): void {
  const group = groupOf(tabId);
  const next = group && nextTo(group, tabId);
  save(keepGroups((each) => each !== tabId));
  if (next && store.focusedTab()?.tab_id === tabId) focusTab(next);
}

export function dropClosedPairs(seen: string | undefined): void {
  const kept = (tabId: string) => !!store.tab(tabId) || isAwaited(tabId);
  if (groups.every((group) => tabsIn(group).every(kept))) return;
  const cut = seen !== undefined && !kept(seen) ? groups.find((group) => tabsIn(group).includes(seen)) : undefined;
  const next = cut && nextTo(cut, seen!);
  if (next && store.followDaemon) focusTab(next);
  save(keepGroups(kept));
}
