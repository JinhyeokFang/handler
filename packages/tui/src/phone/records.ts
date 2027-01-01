import type { LayoutNode, PaneInfo } from "@handler/shared";
import { shownStatus } from "@handler/shared/status";
import { oneLine } from "../talk/markdown.js";
import type { Store } from "../store.js";

const AGENT_APPS: Record<string, string> = { claude: "claude-code" };

export interface Status {
  state: "idle" | "working" | "done" | "blocked" | "error";
  app: string;
  msg?: string;
  title?: string;
  kind?: "permission" | "question";
}

export interface Terminal {
  address: string;
  argv: string[];
  cols: number;
  rows: number;
  created_ms: number;
  cwd: string;
  state: "live" | "finished";
  screen: "exact";
  labels: Record<string, string>;
  foreground: { pid: number; name: string; argv: string[]; cwd: string } | null;
  identity: string;
  keep: boolean;
  name: string | null;
  parent: string | null;
  pid: number | null;
  reported: boolean;
  records: Record<string, unknown>;
  status: Status | null;
  status_ms: number | null;
  title: string;
  turn: number;
  reason?: string | null;
  exit_code?: number | null;
  signal?: number | null;
  finished_ms?: number | null;
}

export interface Kept {
  created: number;
  turn: number;
  statusAt: number | null;
  state: Status["state"] | null;
}

export interface Names {
  addressOf(paneId: string): string | null;
  shownId(id: string): string;
}

export function statusOf(pane: PaneInfo): Status | null {
  if (!pane.agent && pane.kind !== "agent") return null;
  const agent = pane.agent ?? "agent";
  const shown = shownStatus(pane);
  const request = pane.agent_requests?.[0];
  const said = request?.text ?? pane.agent_gist ?? "";
  return {
    state: shown === "limit" || shown === "unknown" ? "idle" : shown,
    app: AGENT_APPS[agent] ?? agent,
    ...(said ? { msg: oneLine(said, 200) } : {}),
    ...(shown === "blocked" ? { kind: request && request.tool !== "AskUserQuestion" ? ("permission" as const) : ("question" as const) } : {}),
  };
}

export function titleOf(store: Store, pane: PaneInfo): string {
  const tab = store.tab(pane.tab_id);
  if (pane.label) return pane.label;
  if (tab && tab.pane_count <= 1) return store.tabName(tab);
  return (pane.title ?? pane.terminal_title_stripped ?? pane.agent ?? pane.foreground_program ?? "").trim() || store.tabName(tab);
}

export function terminalOf(store: Store, names: Names, pane: PaneInfo, kept: Kept, labels: Record<string, string>, size: { cols: number; rows: number }, identity: string): Terminal | null {
  const address = names.addressOf(pane.pane_id);
  if (!address) return null;
  const space = store.workspace(pane.workspace_id);
  const cwd = pane.cwd ?? pane.foreground_cwd ?? "/";
  const program = pane.kind === "agent" ? (pane.agent ?? "agent") : pane.foreground_program;
  return {
    address,
    argv: [program ?? "sh"],
    cols: size.cols,
    rows: size.rows,
    created_ms: kept.created,
    cwd,
    state: "live",
    screen: "exact",
    labels: {
      ...labels,
      where: `${space?.label ?? ""} / ${store.tabName(store.tab(pane.tab_id))}`,
      "herdr.space": names.shownId(pane.workspace_id),
      "herdr.tab": names.shownId(pane.tab_id),
      "herdr.seen": String(kept.state === "done" ? kept.turn - 1 : kept.turn),
    },
    foreground: program ? { pid: 0, name: program, argv: [program], cwd: pane.foreground_cwd ?? cwd } : null,
    identity,
    keep: true,
    name: null,
    parent: null,
    pid: null,
    reported: kept.state !== null,
    records: {},
    status: statusOf(pane),
    status_ms: kept.statusAt,
    title: titleOf(store, pane),
    turn: kept.turn,
  };
}

interface Node {
  id: string;
  type: "row" | "column" | "block";
  children?: Node[];
  content?: { terminal: string };
}

function nodeOf(node: LayoutNode, id: string, names: Names): Node | null {
  if (node.type === "pane") {
    const address = node.pane_id ? names.addressOf(node.pane_id) : null;
    return address ? { id: `p${address}`, type: "block", content: { terminal: address } } : null;
  }
  const children = [nodeOf(node.first, `${id}.1`, names), nodeOf(node.second, `${id}.2`, names)].filter((each): each is Node => each !== null);
  return children.length === 0 ? null : { id, type: node.direction === "right" ? "row" : "column", children };
}

export interface SharedTab {
  id: string;
  name: string;
  root: unknown;
}

export interface SharedSpace {
  id: string;
  name: string;
  folder: string;
  tabs: SharedTab[];
}

export function spacesOf(store: Store, names: Names): { spaces: SharedSpace[] } {
  return {
    spaces: store.workspaces().map((space) => ({
      id: names.shownId(space.workspace_id),
      name: space.label,
      folder: space.settings?.cwd ?? store.cwdOf(store.paneOfWorkspace(space.workspace_id)) ?? "",
      tabs: store.tabsOf(space.workspace_id).flatMap((tab) => {
        const id = names.shownId(tab.tab_id);
        const layout = store.layout(tab.tab_id);
        const node = layout ? nodeOf(layout.root, `${id}.0`, names) : null;
        return node ? [{ id, name: store.tabName(tab), root: node.type === "block" ? { id, type: "row", children: [node] } : node }] : [];
      }),
    })),
  };
}

export function terminalsIn(node: unknown): string[] {
  if (typeof node !== "object" || node === null) return [];
  const { content, children } = node as { content?: { terminal?: unknown }; children?: unknown };
  return [...(typeof content?.terminal === "string" ? [content.terminal] : []), ...(Array.isArray(children) ? children.flatMap(terminalsIn) : [])];
}
