import type { MachineState } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import type { Grid, Rect } from "../grid.js";
import { panesOf, type Store } from "../store.js";
import type { Theme } from "../theme.js";
import { cut, textWidth } from "../width.js";
import { machineNote } from "./sidebar.js";
import { paneGist, statusColor, statusMark, statusText } from "./marks.js";

export interface MobileRow {
  kind: "heading" | "row";
  label: string;
  detail: string;
  mark: { text: string; color: Parameters<Theme["on"]>[0] } | null;
  current: boolean;
  run(): void;
}

export interface MobileActions {
  open(paneId: string): void;
  newTab(): void;
  newWorkspace(): void;
  menu(): void;
  reach(place: string): void;
}

export function mobileRows(store: Store, actions: MobileActions, machines: MachineState[] = []): MobileRow[] {
  const symbols = store.config.ui.status_indicators === "symbols";
  const heading = (label: string): MobileRow => ({ kind: "heading", label, detail: "", mark: null, current: false, run: () => undefined });
  const focused = store.focusedPaneId();
  const agents = store.agents(true).map(({ pane, workspace, tab }): MobileRow => {
    const status = store.statusOf(pane);
    return {
      kind: "row",
      label: `${store.tabName(tab)} · ${workspace.label}`,
      detail: [workspace.machine?.label, statusText(status), paneGist(pane, store.tabName(tab))].filter(Boolean).join(" · "),
      mark: { text: statusMark(status, symbols), color: statusColor(status) },
      current: pane.pane_id === focused,
      run: () => actions.open(pane.pane_id),
    };
  });
  const open = (paneId: string | null) => () => {
    if (paneId) actions.open(paneId);
  };
  const { workspace } = store.here;
  const tabs = store.tabsOf(workspace?.workspace_id).flatMap((tab): MobileRow[] => {
    const panes = panesOf(store.layout(tab.tab_id)?.root);
    const status = store.tabStatus(tab);
    const row: MobileRow = { kind: "row", label: store.tabName(tab), detail: "", mark: { text: statusMark(status, symbols), color: statusColor(status) }, current: tab.tab_id === store.view?.tabId, run: open(store.paneOfTab(tab.tab_id)) };
    if (panes.length < 2) return [row];
    return [row, ...panes.map((paneId): MobileRow => ({ kind: "row", label: `  └ ${store.pane(paneId)?.label ?? paneGist(store.pane(paneId)!)}`, detail: "", mark: null, current: paneId === focused, run: open(paneId) }))];
  });
  const waiting = new Map(machines.map((machine) => [machine.place, machine]));
  const machineRow = (machine: MachineState): MobileRow => {
    const state = machineNote(machine);
    if (!state) return heading(machine.label);
    return { kind: "row", label: machine.label, detail: state, mark: { text: "!", color: machine.status === "checking" || machine.status === "reconnecting" ? "yellow" : "red" }, current: false, run: () => actions.reach(machine.place) };
  };
  const spaces = store.workspaces().flatMap((space): MobileRow[] => {
    const machine = waiting.get(space.machine?.id ?? "");
    waiting.delete(space.machine?.id ?? "");
    const status = space.agent_limit ? "limit" : space.agent_status;
    const row: MobileRow = { kind: "row", label: space.label, detail: space.work_line ?? "", mark: { text: statusMark(status, symbols), color: space.machine?.online === false ? "overlay0" : statusColor(status) }, current: space.workspace_id === workspace?.workspace_id, run: open(store.paneOfWorkspace(space.workspace_id)) };
    return machine ? [machineRow(machine), row] : [row];
  });
  const action = (label: string, run: () => void): MobileRow => ({ kind: "row", label, detail: "", mark: { text: "+", color: "accent" }, current: false, run });
  return [
    heading(agents.length > 0 ? tr("window.agents") : tr("tui.no_agents")),
    ...agents,
    ...(workspace ? [heading(`${tr("tui.tabs")} · ${workspace.label}`), ...tabs, action(tr("window.new_tab"), actions.newTab)] : []),
    heading(tr("window.teams")),
    ...spaces,
    ...[...waiting.values()].map(machineRow),
    action(tr("window.new_workspace"), actions.newWorkspace),
    { ...action(tr("window.menu"), actions.menu), mark: { text: "≡", color: "accent" } },
  ];
}

export class MobileList {
  index = 1;
  private first = 0;
  private places: { rect: Rect; index: number }[] = [];
  private rows: MobileRow[] = [];

  draw(grid: Grid, area: Rect, rows: MobileRow[], theme: Theme): void {
    this.rows = rows;
    this.settle(1);
    const heights = rows.map(({ kind, detail }) => (kind === "row" && detail ? 2 : 1));
    if (this.index < this.first || this.index <= 1) this.first = this.index <= 1 ? 0 : this.index;
    while (heights.slice(this.first, this.index + 1).reduce((sum, each) => sum + each, 0) > area.height && this.first < this.index) this.first += 1;
    this.places = [];
    let number = rows.slice(0, this.first).filter(({ kind }) => kind === "row").length;
    let y = area.y;
    for (let index = this.first; index < rows.length && y < area.y + area.height; index += 1) {
      const row = rows[index]!;
      if (row.kind === "heading") {
        grid.put(area.x, y, `─ ${cut(row.label, area.width - 4)} `, theme.on("overlay1", undefined, 1));
        y += 1;
        continue;
      }
      number += 1;
      const height = Math.min(heights[index]!, area.y + area.height - y);
      const rect = { x: area.x, y, width: area.width, height };
      const chosen = index === this.index;
      const look = chosen ? theme.chosen() : row.current ? theme.strong : theme.text;
      if (chosen) grid.fill(rect, look);
      grid.put(area.x, y, number <= 9 ? String(number) : " ", chosen ? look : theme.dim);
      if (row.mark) grid.put(area.x + 2, y, row.mark.text, chosen ? look : theme.on(row.mark.color));
      grid.put(area.x + 4, y, row.label, look, area.width - 4);
      if (height === 2) grid.put(area.x + 4, y + 1, row.detail, chosen ? look : theme.faint, area.width - 4);
      this.places.push({ rect, index });
      y += height;
    }
  }

  private settle(direction: 1 | -1): void {
    const { rows } = this;
    this.index = Math.max(0, Math.min(rows.length - 1, this.index));
    let at = this.index;
    while (rows[at]?.kind === "heading") at += direction;
    if (!rows[at]) for (at = this.index; rows[at]?.kind === "heading"; ) at -= direction;
    this.index = rows[at] ? at : 0;
  }

  move(delta: number): void {
    this.index += delta;
    if (this.index < 1) this.index = 1;
    this.settle(delta < 0 ? -1 : 1);
  }

  run(index = this.index): void {
    this.rows[index]?.run();
  }

  number(value: number): void {
    const rows = this.rows.filter(({ kind }) => kind === "row");
    rows[value - 1]?.run();
  }

  click(x: number, y: number): void {
    const hit = this.places.find(({ rect }) => y >= rect.y && y < rect.y + rect.height && x >= rect.x);
    if (!hit) return;
    this.index = hit.index;
    this.run();
  }
}

export function drawMobileHeader(grid: Grid, area: Rect, store: Store, theme: Theme, listed: boolean, toggle: () => void): { rect: Rect; run(): void } {
  const bg = theme.color("panel_bg");
  grid.fill(area, theme.on("text", bg));
  const symbols = store.config.ui.status_indicators === "symbols";
  const counts = store.counts();
  const button = listed ? ` ${tr("window.close")} ` : ` ≡ ${tr("tui.list")}${counts.blocked > 0 ? ` ${counts.blocked}` : ""} `;
  const width = textWidth(button);
  const rect = { x: area.x + area.width - width, y: area.y, width, height: area.height };
  grid.fill(rect, theme.on("text", theme.color("surface0")));
  grid.put(rect.x, area.y + (area.height > 1 ? 1 : 0), button, counts.blocked > 0 && !listed ? theme.on("red", theme.color("surface0"), 1) : theme.on("text", theme.color("surface0"), 1));
  const room = rect.x - area.x - 1;
  const { workspace, tab } = store.here;
  const pane = store.pane(store.focusedPaneId());
  const status = store.statusOf(pane);
  if (listed) grid.put(area.x + 1, area.y, "Handler", theme.on("text", bg, 1), room);
  else {
    grid.put(area.x, area.y, statusMark(status, symbols), theme.on(statusColor(status), bg));
    grid.put(area.x + 2, area.y, [store.tabName(tab), workspace?.label ?? "", workspace?.machine?.label].filter((each) => each !== undefined).join(" · "), theme.on("text", bg, 1), room - 1);
  }
  if (area.height > 1) {
    const parts = (["blocked", "done", "working"] as const).filter((each) => counts[each] > 0).map((each) => `${statusText(each)} ${counts[each]}`);
    grid.put(area.x + (listed ? 1 : 2), area.y + 1, parts.join(" · ") || statusText("idle"), theme.on("overlay1", bg), room);
  }
  return { rect, run: toggle };
}

export interface BarKey {
  label: string;
  on?: boolean;
  run(): void;
}

export function drawKeyBar(grid: Grid, area: Rect, keys: BarKey[], theme: Theme): { rect: Rect; run(): void }[] {
  grid.fill(area, theme.on("text", theme.color("panel_bg")));
  const total = keys.reduce((sum, { label }) => sum + textWidth(label), 0);
  const pad = Math.max(0, Math.min(3, Math.floor((area.width - total) / keys.length / 2)));
  let x = area.x;
  const hits: { rect: Rect; run(): void }[] = [];
  for (const { label, on, run } of keys) {
    const text = `${" ".repeat(pad)}${label}${" ".repeat(pad)}`;
    const width = textWidth(text);
    if (x + width > area.x + area.width) break;
    grid.put(x, area.y, text, on ? theme.filled : theme.on("subtext0", theme.color(hits.length % 2 === 0 ? "surface0" : "panel_bg")));
    hits.push({ rect: { x, y: area.y, width, height: area.height }, run });
    x += width;
  }
  return hits;
}
