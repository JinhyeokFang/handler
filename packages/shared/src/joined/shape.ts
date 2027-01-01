import type { AgentUiAsk, AgentUiBackground, AgentUiEnd, AgentUiHelper, AgentUiLimit, AgentUiStuck, AgentSessionInfo, LayoutNode, PaneInfo, PaneLayoutSnapshot, PaneRequest, PluginPaneBadge, PluginPaneInfo, PopupInfo, TabInfo, TabLayoutEvent, TabRole, TabSideInfo, TeamSettings, WorkspaceInfo, WorkspaceWorktreeInfo } from "../index.js";
import type { JoinedState } from "./state.js";

type Params = Record<string, unknown>;
type Check<T = unknown> = (value: unknown) => T;
type Fields<T> = { [K in keyof Required<T>]: Check };

class Refused extends Error {}

const LABEL = 1_000;
const LINE = 20_000;
const PATH = 4_096;
const OUTPUT = 32 * 1024 * 1024;
const MOST_TEAMS = 1_000;
const MOST_PANES = 5_000;
const MOST_ITEMS = 500;
const DEEPEST = 60;
const MOST_CELLS = 10_000;
const ID = /^[^\s\p{C}]{1,200}$/u;
const SIZE = /^\d{1,3}(?:\.\d+)?%$/;

function refuse(): never {
  throw new Refused();
}

const isObject = (value: unknown): value is Params => typeof value === "object" && value !== null && !Array.isArray(value);
const object: Check<Params> = (value) => (isObject(value) ? value : refuse());
const id: Check<string> = (value) => (typeof value === "string" && ID.test(value) ? value : refuse());
const text = (most: number): Check<string> => (value) => (typeof value === "string" ? value.slice(0, most) : refuse());
const whole = (most: number): Check<string> => (value) => (typeof value === "string" && value.length > 0 && value.length <= most ? value : refuse());
const path: Check<string> = (value) => (typeof value === "string" && value.startsWith("/") && value.length <= PATH && !/[\0\r\n]/.test(value) ? value : refuse());
const number: Check<number> = (value) => (typeof value === "number" && Number.isFinite(value) ? value : refuse());
const flag: Check<boolean> = (value) => (typeof value === "boolean" ? value : refuse());
const cells: Check<number> = (value) => (Number.isInteger(value) && (value as number) > 0 && (value as number) <= MOST_CELLS ? (value as number) : refuse());
const oneOf = <T extends string>(...allowed: T[]): Check<T> => (value) => (allowed.includes(value as T) ? (value as T) : refuse());
const nothing: Check<undefined> = () => undefined;

function attempt<T, F>(check: Check<T>, value: unknown, fallback: F): T | F {
  try {
    return check(value);
  } catch (error) {
    if (error instanceof Refused) return fallback;
    throw error;
  }
}

const or = <T, F>(check: Check<T>, fallback: F): Check<T | F> => (value) => attempt(check, value, fallback);
const orNull = <T>(check: Check<T>): Check<T | null | undefined> => (value) => (value === undefined ? undefined : attempt(check, value, null));
const orNone = <T>(check: Check<T>): Check<T | undefined> => (value) => (value === undefined || value === null ? undefined : attempt(check, value, undefined));
const maybeId: Check<string | null | undefined> = (value) => (value === undefined || value === null ? value : id(value));
const nullId: Check<string | null> = (value) => maybeId(value) ?? null;

function listOf<T>(check: Check<T>, most: number): Check<T[]> {
  return (value) => {
    if (!Array.isArray(value)) return refuse();
    return value.slice(0, most).flatMap((each) => {
      const kept = attempt(check, each, undefined);
      return kept === undefined ? [] : [kept];
    });
  };
}

function shaped<T extends object>(fields: Fields<T>): Check<T> {
  return (value) => {
    const given = object(value);
    const kept = Object.entries<Check>(fields).flatMap(([name, check]) => {
      const answer = check(Object.hasOwn(given, name) ? given[name] : undefined);
      return answer === undefined ? [] : [[name, answer] as const];
    });
    return Object.fromEntries(kept) as T;
  };
}

const words: Check<Record<string, string>> = (value) =>
  Object.fromEntries(
    Object.entries(object(value))
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .slice(0, MOST_ITEMS)
      .map(([name, each]) => [name.slice(0, LABEL), each.slice(0, LABEL)]),
  );

const label = text(LABEL);
const line = text(LINE);
const count = or(number, 0);
const no = or(flag, false);
const status = or(oneOf("idle", "working", "blocked", "done", "unknown"), "unknown" as const);

const limit = shaped<AgentUiLimit>({ kind: or(label, null), resets_at: or(number, null), resume: no, unfinished: orNone(flag) });
const settings = shaped<TeamSettings>({
  color: orNone(label),
  icon: orNone(label),
  cwd: orNone(path),
  model: orNone(label),
  effort: orNone(oneOf("low", "medium", "high", "xhigh", "max")),
  permission_mode: orNone(oneOf("default", "acceptEdits", "bypassPermissions", "plan", "dontAsk", "auto")),
  instructions: orNone(line),
  muted: orNone(flag),
  theme: orNone(listOf(label, MOST_ITEMS)),
});
const worktree = shaped<WorkspaceWorktreeInfo>({ repo_key: whole(PATH), repo_name: label, repo_root: path, checkout_path: path, is_linked_worktree: no });
const workspace = shaped<WorkspaceInfo>({
  workspace_id: id,
  kind: or(label, "team"),
  number: count,
  label: or(label, ""),
  focused: no,
  pane_count: count,
  tab_count: count,
  active_tab_id: id,
  agent_status: status,
  agent_limit: orNone(limit),
  tokens: orNone(words),
  worktree: orNull(worktree),
  settings: orNone(settings),
  work_line: orNull(line),
  machine: nothing,
});
const tab = shaped<TabInfo>({
  tab_id: id,
  workspace_id: id,
  number: count,
  label: or(label, ""),
  auto_label: orNone(label),
  role: orNone(shaped<TabRole>({ rank: oneOf("lead", "member"), name: label })),
  focused: no,
  pane_count: count,
  agent_status: status,
  agent_limit: orNone(limit),
  side: (value) => (value === undefined || value === null ? undefined : shaped<TabSideInfo>({ view: or(label, ""), folder: or(path, null), console_pane_id: nullId, console_cwd: or(path, null), console_busy: no })(value)),
});
const badge = shaped<PluginPaneBadge>({ text: label, tone: or(oneOf("plain", "warning", "danger"), "plain" as const) });
const plugin = shaped<PluginPaneInfo>({ plugin_id: whole(LABEL), entrypoint_id: whole(LABEL), placement: oneOf("overlay", "popup", "split", "tab", "zoomed"), params: orNone(object), title: orNone(label), badge: orNone(badge), kept: orNone(object) });
const paneFields: Fields<PaneInfo> = {
  pane_id: id,
  terminal_id: or(id, ""),
  workspace_id: id,
  tab_id: id,
  focused: no,
  agent_status: status,
  revision: count,
  kind: or(oneOf("terminal", "agent", "plugin"), "terminal" as const),
  agent: orNull(label),
  cwd: orNull(path),
  foreground_cwd: orNull(path),
  foreground_program: orNull(label),
  label: orNull(label),
  title: orNull(label),
  terminal_title: orNull(label),
  terminal_title_stripped: orNull(label),
  scroll: orNull(shaped<NonNullable<PaneInfo["scroll"]>>({ offset_from_bottom: number, max_offset_from_bottom: number, viewport_rows: number })),
  restore_error: orNull(line),
  agent_session: orNull(shaped<AgentSessionInfo>({ source: label, agent: label, kind: oneOf("id", "path"), value: text(PATH) })),
  display_agent: orNull(label),
  tokens: orNone(words),
  state_labels: orNone(words),
  plugin: orNull(plugin),
  side_of_tab_id: orNone(id),
  popup_id: maybeId,
  agent_helpers: orNone(listOf(shaped<AgentUiHelper>({ id: label, name: label, kind: or(label, null), status: oneOf("working", "blocked", "done", "error", "stopped"), background: no }), MOST_ITEMS)),
  agent_background: orNone(listOf(shaped<AgentUiBackground>({ name: label, kind: or(oneOf("shell", "agent", "workflow", "monitor"), "other") }), MOST_ITEMS)),
  agent_gist: orNull(line),
  agent_asks: orNone(listOf(shaped<AgentUiAsk>({ id: label, uuid: label, text: line, line, at: or(label, null) }), MOST_ITEMS)),
  agent_requests: orNone(listOf(shaped<PaneRequest>({ id: label, tool: label, text: line, reason: orNone(line) }), MOST_ITEMS)),
  agent_since: orNone(label),
  agent_step: orNone(line),
  agent_stuck: orNull(shaped<AgentUiStuck>({ kind: oneOf("repeat", "quiet"), tool: or(label, null), count: or(number, null), since: or(label, null) })),
  agent_limit: orNone(limit),
  agent_end: orNone(shaped<AgentUiEnd>({ failed: no, typed: no })),
  parent_pane_id: maybeId,
};
const pane = shaped<PaneInfo>(paneFields);
const agent = shaped<PaneInfo & { name?: string | null }>({ ...paneFields, name: orNull(label) });

const rect = shaped<PaneLayoutSnapshot["area"]>({ x: count, y: count, width: count, height: count });
const direction = oneOf("right", "down");
const arrangement = shaped<PaneLayoutSnapshot>({
  workspace_id: id,
  tab_id: id,
  zoomed: no,
  area: or(rect, { x: 0, y: 0, width: 0, height: 0 }),
  focused_pane_id: id,
  panes: or(listOf(shaped<PaneLayoutSnapshot["panes"][number]>({ pane_id: id, focused: no, rect }), MOST_PANES), []),
  splits: or(listOf(shaped<PaneLayoutSnapshot["splits"][number]>({ id: label, direction, ratio: number, rect }), MOST_PANES), []),
});

function tree(value: unknown, panes: Set<string>, depth = 0): LayoutNode | null {
  if (!isObject(value) || depth > DEEPEST) return null;
  if (value.type === "pane") {
    if (typeof value.pane_id !== "string" || !panes.has(value.pane_id)) return null;
    panes.delete(value.pane_id);
    return { type: "pane", pane_id: value.pane_id };
  }
  if (value.type !== "split") return null;
  const first = tree(value.first, panes, depth + 1);
  const second = tree(value.second, panes, depth + 1);
  if (!first || !second) return first ?? second;
  const ratio = attempt(number, value.ratio, 0.5);
  return { type: "split", direction: attempt(direction, value.direction, "right" as const), ratio: Math.min(0.95, Math.max(0.05, ratio)), first, second };
}

const leaves = (node: LayoutNode): string[] => (node.type === "pane" ? [node.pane_id!] : [...leaves(node.first), ...leaves(node.second)]);

function once<T>(items: T[], key: (item: T) => string): T[] {
  return [...new Map(items.map((item) => [key(item), item] as const).reverse()).values()].reverse();
}

export function shapeState(answer: unknown): JoinedState {
  const { snapshot, tab_layouts: layouts } = object(answer);
  const given = object(snapshot);
  const read = <T>(check: Check<T>, value: unknown, most: number) => attempt(listOf(check, most), value, [] as T[]);
  const named = once(read(workspace, given.workspaces, MOST_TEAMS), (each) => each.workspace_id);
  const teams = new Set(named.map((each) => each.workspace_id));
  const tabs = once(read(tab, given.tabs, MOST_PANES), (each) => each.tab_id).filter((each) => teams.has(each.workspace_id));
  const teamOf = new Map(tabs.map((each) => [each.tab_id, each.workspace_id]));
  const inTab = (each: { tab_id: string; workspace_id: string }) => teamOf.get(each.tab_id) === each.workspace_id;
  const panes = once(read(pane, given.panes, MOST_PANES), (each) => each.pane_id).filter(inTab);
  const panesOf = (tabId: string) => new Set(panes.filter((each) => each.tab_id === tabId).map((each) => each.pane_id));
  const workspaces = named.flatMap((each) => {
    const own = tabs.filter((other) => other.workspace_id === each.workspace_id);
    const active = own.find((other) => other.tab_id === each.active_tab_id) ?? own[0];
    return active ? [{ ...each, active_tab_id: active.tab_id }] : [];
  });
  const trees = once(
    read((value): TabLayoutEvent => {
      const each = object(value);
      const [tabId, workspaceId] = [id(each.tab_id), id(each.workspace_id)];
      if (teamOf.get(tabId) !== workspaceId) return refuse();
      const root = tree(each.root, panesOf(tabId)) ?? refuse();
      const shown = leaves(root);
      return { workspace_id: workspaceId, tab_id: tabId, root, focused_pane_id: shown.includes(each.focused_pane_id as string) ? (each.focused_pane_id as string) : shown[0]!, zoomed: each.zoomed === true };
    }, layouts, MOST_PANES),
    (each) => each.tab_id,
  );
  const live = new Set(panes.map((each) => each.pane_id));
  return {
    type: "client_state",
    snapshot: {
      version: attempt(label, given.version, ""),
      handler_version: attempt(label, given.handler_version, ""),
      protocol: attempt(number, given.protocol, 0),
      focused_workspace_id: attempt(id, given.focused_workspace_id, null),
      focused_tab_id: attempt(id, given.focused_tab_id, null),
      focused_pane_id: attempt(id, given.focused_pane_id, null),
      workspaces,
      tabs,
      panes,
      layouts: read(arrangement, given.layouts, MOST_PANES).filter((each) => inTab(each) && live.has(each.focused_pane_id)),
      agents: once(read(agent, given.agents, MOST_PANES), (each) => each.pane_id).filter((each) => inTab(each) && live.has(each.pane_id)),
    },
    tab_layouts: trees,
  };
}

const paneSize = shaped<{ cols: number; rows: number }>({ cols: cells, rows: cells });
const SPOKEN: Record<string, Check<Params>> = {
  pane_output: shaped({ pane_id: id, data: text(OUTPUT) }),
  pane_screen: shaped({ pane_id: id, data: text(OUTPUT), cols: cells, rows: cells }),
  pane_limit: shaped({ pane_id: id, size: (value: unknown) => (value === null || value === undefined ? null : paneSize(value)) }),
  agent_message: shaped({ pane_id: id, seq: number, message: object }),
  agent_request: shaped({ pane_id: id, request: (value: unknown) => (whole(LABEL)(object(value).id), object(value)) }),
  agent_request_resolved: shaped({ pane_id: id, request_id: whole(LABEL), by: or(label, "") }),
  agent_state: shaped({ pane_id: id, state: object }),
  agent_draft: shaped({ pane_id: id, text: text(OUTPUT), mode: or(oneOf("replace", "append"), "replace") }),
  agent_todos: shaped({ pane_id: id, list: object }),
  agent_work: shaped({ pane_id: id, work: object }),
  plugin_pane_call_output: shaped({ call_id: whole(LABEL), stream: oneOf("stdout", "stderr"), data: text(OUTPUT) }),
  plugin_pane_call_finished: shaped({ call_id: whole(LABEL), exit_code: or(number, null), stdout: or(text(OUTPUT), ""), stderr: or(text(OUTPUT), ""), error: or(line, null) }),
  notification: shaped({
    title: label,
    body: or(line, null),
    position: or(oneOf("top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"), null),
    sound: or(oneOf("done", "request"), null),
    pane_id: nullId,
  }),
};

const size: Check<number | string | null> = (value) => (typeof value === "string" && SIZE.test(value) ? value : attempt(cells, value, null));
const popup = shaped<PopupInfo>({ popup_id: id, workspace_id: nullId, tab_id: nullId, width: size, height: size, pane_id: nullId, plugin: (value) => (value === undefined || value === null ? null : plugin(value)), title: or(label, null) });

const CHANGED = /^(workspace|tab|pane)_/;
const ABOUT_NONE = new Set(["workspace_reordered", "tab_roles_changed"]);

function change(kind: string, data: Params): Params {
  const about: Params = {};
  for (const name of ["workspace", "tab", "pane"]) {
    const key = `${name}_id`;
    const nested = data[name] === undefined || data[name] === null ? undefined : id(object(data[name])[key]);
    const own = maybeId(data[key]) ?? nested;
    if (own !== undefined) about[key] = own;
  }
  const subject = CHANGED.exec(kind)?.[1];
  if (subject && !ABOUT_NONE.has(kind) && about[`${subject}_id`] === undefined) return refuse();
  if (kind === "pane_agent_status_changed") about.agent_status = status(data.agent_status);
  return about;
}

export function shapeEvent(kind: string, data: unknown): Params | null {
  return attempt(
    (value) => {
      const given = object(value);
      if (Object.hasOwn(SPOKEN, kind)) return SPOKEN[kind]!(given);
      if (kind === "popup_opened") return { popup: popup(given.popup) };
      if (kind === "popup_closed") return { popup_id: id(given.popup_id) };
      if (CHANGED.test(kind) || /^worktree_(?:created|opened|removed)$/.test(kind) || kind === "layout_updated") return change(kind, given);
      return refuse();
    },
    data,
    null,
  );
}

const hit = shaped<{ at: string; who: string; text: string; uuid?: string; tool?: string }>({ at: or(label, ""), who: oneOf("user", "claude", "tool", "notice"), text: line, uuid: orNone(label), tool: orNone(label) });
const chat = shaped<{ agent?: string; opens?: boolean; path?: string; session_id: string; project: string; cwd: string | null; title: string; pane_id: string | null; last_at: string; count: number | null; hits: unknown[] }>({
  agent: orNone(label),
  opens: orNone(flag),
  path: orNone(path),
  session_id: id,
  project: or(label, ""),
  cwd: or(path, null),
  title: or(label, ""),
  pane_id: nullId,
  last_at: (value) => (Number.isNaN(Date.parse(label(value))) ? refuse() : value),
  count: or(number, null),
  hits: or(listOf(hit, MOST_ITEMS), []),
});
const time: Check<number> = (value) => (Math.abs(number(value)) <= 8.64e15 ? (value as number) : refuse());
const session = shaped<{ session_id: string; path: string; project: string; cwd: string | null; title: string; first_prompt: string; modified_ms: number }>({
  session_id: id,
  path: orNone(path),
  project: or(label, ""),
  cwd: or(path, null),
  title: or(label, ""),
  first_prompt: or(line, ""),
  modified_ms: time,
});

export const shapeChats = (value: unknown) => attempt(listOf(chat, MOST_PANES), value, []);
export const shapeSessions = (value: unknown) => attempt(listOf(session, MOST_PANES), value, []);
