import { tr } from "@handler/shared/i18n";
import { resolveRows, type ResolvedToken } from "@handler/shared/sidebar-rows";
import type { ShownStatus } from "@handler/shared/status";
import type { Grid, Rect } from "../grid.js";
import type { Store } from "../store.js";
import { BOLD, DEFAULT, DIM, rgb, style, type Color } from "../style.js";
import type { Theme } from "../theme.js";
import { cut, textWidth } from "../width.js";
import { paneGist, statusColor, statusMark, statusText } from "./marks.js";

export type SidebarHit = { kind: "workspace"; id: string } | { kind: "agent"; id: string } | { kind: "new" } | { kind: "menu" };

export interface SidebarState {
  chosen: string | null;
  scroll: { spaces: number; agents: number };
  git: Map<string, { branch: string | null; status: string | null }>;
}

interface Entry {
  hit: SidebarHit;
  rows: Row[];
  here: boolean;
  chosen: boolean;
  number: string;
}

type Row = { text: string; color: Color; attrs: number; flex: boolean; gap: string }[];

function tokenRow(tokens: ResolvedToken[], status: ShownStatus, theme: Theme, symbols: boolean, strong: boolean): Row {
  return tokens.map((token, index) => {
    const before = tokens[index - 1]?.kind;
    const gap = index === 0 ? "" : before === "state_icon" || token.kind === "git_status" || token.kind === "branch" ? " " : " · ";
    const icon = token.kind === "state_icon";
    const own = icon || token.kind === "state_text" ? theme.color(statusColor(status)) : theme.color(token.kind === "workspace" || token.kind === "agent" ? "text" : token.kind === "git_status" ? "accent" : "overlay1");
    const attrs = ((token.bold ?? (strong && token.kind === "workspace")) ? BOLD : 0) | (token.dim ? DIM : 0);
    return { text: icon ? statusMark(status, symbols) : token.text.replace(/\s+/g, " "), color: token.fg ? rgb(longHex(token.fg)) : own, attrs, flex: !icon && token.kind !== "state_text" && token.kind !== "git_status", gap };
  });
}

function longHex(hex: string): string {
  return hex.length === 4 ? `#${[...hex.slice(1)].map((char) => char + char).join("")}` : hex;
}

function drawRow(grid: Grid, x: number, y: number, row: Row, width: number, fill: Color, chosen: number | null): void {
  const sizes = row.map(({ text }) => textWidth(text));
  const gaps = row.reduce((sum, { gap }) => sum + textWidth(gap), 0);
  while (sizes.reduce((sum, size) => sum + size, gaps) > width) {
    const widest = row.reduce((best, { flex }, index) => (flex && sizes[index]! > (sizes[best] ?? 0) ? index : best), -1);
    if (widest < 0 || sizes[widest]! <= 2) break;
    sizes[widest]! -= 1;
  }
  let at = x;
  row.forEach(({ text, color, attrs, gap }, index) => {
    at = grid.put(at, y, gap, chosen ?? style(DEFAULT, fill), x + width - at);
    at = grid.put(at, y, cut(text, sizes[index]!), chosen ?? style(color, fill, attrs), x + width - at);
  });
}

function spaceEntries(store: Store, theme: Theme, state: SidebarState): Entry[] {
  const symbols = store.config.ui.status_indicators === "symbols";
  return store.workspaces().map((space, index) => {
    const status = space.agent_limit ? "limit" : space.agent_status;
    const git = state.git.get(space.workspace_id);
    const here = space.workspace_id === store.view?.workspaceId;
    const rows = resolveRows(store.config.ui.sidebar.spaces.rows, (name) => {
      switch (name) {
        case "state_text":
          return statusText(status);
        case "workspace":
          return space.settings?.icon ? `${space.settings.icon} ${space.label}` : space.label;
        case "branch":
          return git?.branch ?? null;
        case "git_status":
          return git?.status ?? null;
        default:
          return name.startsWith("$") ? (space.tokens?.[name.slice(1)] ?? null) : null;
      }
    }).map((row) => tokenRow(row, status, theme, symbols, here));
    if (space.work_line) rows.push([{ text: space.work_line.replace(/\s+/g, " "), color: theme.color("overlay1"), attrs: 0, flex: true, gap: "" }]);
    return { hit: { kind: "workspace", id: space.workspace_id }, rows, here, chosen: space.workspace_id === state.chosen, number: index < 9 ? String(index + 1) : "" };
  });
}

function agentEntries(store: Store, theme: Theme): Entry[] {
  const { ui } = store.config;
  const symbols = ui.status_indicators === "symbols";
  const { show, rows: common, rows_by_agent: own } = ui.sidebar.agents;
  if (!show) return [];
  return store.agents(ui.agent_panel_sort === "priority").map(({ pane, workspace, tab }) => {
    const status = store.statusOf(pane);
    const here = pane.pane_id === store.focusedPaneId();
    const rows = resolveRows(own[pane.agent ?? ""] ?? common, (name) => {
      switch (name) {
        case "state_text":
          return pane.state_labels?.[pane.agent_status] ?? statusText(status);
        case "workspace":
          return workspace.label;
        case "tab":
          return tab && (tab.label !== String(tab.number) || store.tabsOf(workspace.workspace_id).length > 1) ? store.tabName(tab) : null;
        case "pane":
          return pane.label ?? null;
        case "agent":
          return paneGist(pane, store.tabName(tab));
        case "terminal_title":
          return pane.terminal_title ?? null;
        case "terminal_title_stripped":
          return pane.terminal_title_stripped ?? null;
        default:
          return name.startsWith("$") ? (pane.tokens?.[name.slice(1)] ?? null) : null;
      }
    }).map((row) => tokenRow(row, status, theme, symbols, here));
    return { hit: { kind: "agent", id: pane.pane_id }, rows, here, chosen: false, number: "" };
  });
}

function heightOf(entry: Entry, gap: number): number {
  return Math.max(1, entry.rows.length) + gap;
}

function drawEntries(grid: Grid, area: Rect, entries: Entry[], first: number, gap: number, theme: Theme): { rect: Rect; hit: SidebarHit }[] {
  const hits: { rect: Rect; hit: SidebarHit }[] = [];
  const bg = theme.color("sidebar_bg");
  let y = area.y;
  for (const entry of entries.slice(first)) {
    const height = Math.min(Math.max(1, entry.rows.length), area.y + area.height - y);
    if (height <= 0) break;
    const rect = { x: area.x, y, width: area.width, height };
    const fill = entry.here ? theme.color("active_row_bg") : bg;
    const chosen = entry.chosen ? theme.chosen() : null;
    grid.fill(rect, chosen ?? theme.on("text", fill));
    entry.rows.slice(0, height).forEach((row, index) => drawRow(grid, area.x + (index === 0 ? 1 : 3), y + index, row, area.width - (index === 0 ? 2 : 4) - (index === 0 && entry.number ? 2 : 0), fill, chosen));
    if (entry.number) grid.put(area.x + area.width - 2, y, entry.number, chosen ?? theme.on("overlay0", fill));
    hits.push({ rect, hit: entry.hit });
    y += height + gap;
  }
  return hits;
}

function firstShown(entries: Entry[], gap: number, room: number, wanted: number, reveal: number): number {
  const heights = entries.map((entry) => heightOf(entry, gap));
  const total = (from: number, to: number) => heights.slice(from, to).reduce((sum, height) => sum + height, 0) - gap;
  let last = 0;
  while (last < entries.length - 1 && total(last, entries.length) > room) last += 1;
  let first = Math.max(0, Math.min(last, wanted));
  if (reveal < 0) return first;
  if (reveal < first) first = reveal;
  while (first < reveal && total(first, reveal + 1) > room) first += 1;
  return first;
}

export function drawSidebar(grid: Grid, area: Rect, store: Store, theme: Theme, state: SidebarState): { rect: Rect; hit: SidebarHit }[] {
  const bg = theme.color("sidebar_bg");
  const width = area.width - 1;
  const { spaces: spaceRows, agents: agentRows } = store.config.ui.sidebar;
  grid.fill(area, theme.on("text", bg));
  grid.fill({ x: area.x + width, y: area.y, width: 1, height: area.height }, theme.on("surface1", bg), "│");
  const spaces = spaceEntries(store, theme, state);
  const agents = agentEntries(store, theme);
  const tall = (entries: Entry[], gap: number) => entries.reduce((sum, entry) => sum + heightOf(entry, gap), 0);
  const total = area.height - 1;
  const agentHeight = agents.length > 0 ? Math.min(tall(agents, agentRows.row_gap) + 1, Math.max(Math.floor(total / 2), total - tall(spaces, spaceRows.row_gap) - 1)) : 0;
  const spaceArea = { x: area.x, y: area.y + 1, width, height: total - agentHeight - 1 };
  const agentArea = { x: area.x, y: area.y + total - agentHeight + 1, width, height: agentHeight - 1 };
  const heading = (y: number, text: string) => grid.put(area.x + 1, y, text, theme.on("overlay1", bg, BOLD), width - 2);

  heading(area.y, tr("window.teams"));
  state.scroll.spaces = firstShown(spaces, spaceRows.row_gap, spaceArea.height, state.scroll.spaces, spaces.findIndex(({ chosen }) => chosen));
  const hits = drawEntries(grid, spaceArea, spaces, state.scroll.spaces, spaceRows.row_gap, theme);
  if (agentHeight > 1) {
    heading(agentArea.y - 1, `${tr("window.agents")}${store.snapshot?.agent_view?.label ? ` · ${store.snapshot.agent_view.label}` : ""}`);
    state.scroll.agents = firstShown(agents, agentRows.row_gap, agentArea.height, state.scroll.agents, -1);
    hits.push(...drawEntries(grid, agentArea, agents, state.scroll.agents, agentRows.row_gap, theme));
  }

  const bottom = area.y + area.height - 1;
  grid.put(area.x + 1, bottom, `+ ${tr("window.new_workspace")}`, theme.on("accent", bg));
  hits.push({ rect: { x: area.x, y: bottom, width: Math.floor(width / 2), height: 1 }, hit: { kind: "new" } });
  const menu = tr("window.menu");
  grid.put(area.x + width - textWidth(menu) - 1, bottom, menu, theme.on("overlay1", bg));
  hits.push({ rect: { x: area.x + Math.floor(width / 2), y: bottom, width: width - Math.floor(width / 2), height: 1 }, hit: { kind: "menu" } });
  return hits;
}

export function drawThinSidebar(grid: Grid, area: Rect, store: Store, theme: Theme): { rect: Rect; hit: SidebarHit }[] {
  const symbols = store.config.ui.status_indicators === "symbols";
  grid.fill(area, theme.text);
  grid.fill({ x: area.x + area.width - 1, y: area.y, width: 1, height: area.height }, theme.on("surface1"), "│");
  return store.workspaces().slice(0, area.height).map((space, index) => {
    const rect = { x: area.x, y: area.y + index, width: area.width - 1, height: 1 };
    const here = space.workspace_id === store.view?.workspaceId;
    if (here) grid.fill(rect, theme.on("text", theme.color("active_row_bg")));
    const status = space.agent_limit ? "limit" : space.agent_status;
    grid.put(area.x, rect.y, String(index + 1), theme.on("overlay1", here ? theme.color("active_row_bg") : undefined));
    grid.put(area.x + 2, rect.y, statusMark(status, symbols), theme.on(statusColor(status), here ? theme.color("active_row_bg") : undefined));
    return { rect, hit: { kind: "workspace", id: space.workspace_id } };
  });
}
