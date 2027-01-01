export type AgentViewField = string | { token: string };
export type AgentViewValue = string | boolean | number | { context: "current_workspace_id" | "current_tab_id" };
export type AgentViewFilter =
  | { op: "all" | "any"; filters: AgentViewFilter[] }
  | { op: "not"; filter: AgentViewFilter }
  | { op: "eq"; field: AgentViewField; value: AgentViewValue }
  | { op: "in"; field: AgentViewField; values: AgentViewValue[] }
  | { op: "exists"; field: AgentViewField };

export interface AgentView {
  source: string;
  label: string | null;
  filter: AgentViewFilter | null;
  sort: { field: AgentViewField; order?: "asc" | "desc" }[];
}

export interface AgentViewEntry {
  status: string;
  workspace_id: string;
  tab_id: string;
  pane_id: string;
  agent: string | null;
  state_change_seq: number;
  tokens: Record<string, string>;
  workspace_order: number;
  tab_order: number;
  pane_order: number;
  attention: number;
}

export interface AgentViewPlace {
  workspace_id: string | null;
  tab_id: string | null;
}

const MAX_DEPTH = 8;
const MAX_NODES = 64;
const MAX_VALUES = 32;
const MAX_SORTS = 8;
const STATUSES = ["idle", "working", "blocked", "done", "unknown"];

type Plain = string | boolean | number | null;

function valueOf(entry: AgentViewEntry, field: AgentViewField): Plain {
  if (typeof field !== "string") return entry.tokens[field.token] ?? null;
  if (field === "seen") return entry.status !== "done";
  return (entry as unknown as Record<string, Plain | undefined>)[field] ?? null;
}

function wanted(value: AgentViewValue, place: AgentViewPlace): Plain {
  return typeof value === "object" ? (value.context === "current_tab_id" ? place.tab_id : place.workspace_id) : value;
}

export function inAgentView(entry: AgentViewEntry, filter: AgentViewFilter | null, place: AgentViewPlace): boolean {
  if (!filter) return true;
  switch (filter.op) {
    case "all":
      return filter.filters.every((each) => inAgentView(entry, each, place));
    case "any":
      return filter.filters.some((each) => inAgentView(entry, each, place));
    case "not":
      return !inAgentView(entry, filter.filter, place);
    case "eq":
      return valueOf(entry, filter.field) === wanted(filter.value, place);
    case "in":
      return filter.values.some((value) => valueOf(entry, filter.field) === wanted(value, place));
    case "exists":
      return valueOf(entry, filter.field) !== null;
  }
}

export function compareInAgentView(left: AgentViewEntry, right: AgentViewEntry, sort: AgentView["sort"]): number {
  for (const { field, order } of sort) {
    const [a, b] = [valueOf(left, field), valueOf(right, field)];
    if (a === b) continue;
    if (a === null) return 1;
    if (b === null) return -1;
    return (a < b ? -1 : 1) * (order === "desc" ? -1 : 1);
  }
  return 0;
}

export function viewSourceProblem(source: string): string | null {
  return /^[A-Za-z0-9:._-]{1,120}$/.test(source) ? null : "agent view source must be non-empty, at most 120 characters, and contain only ASCII letters, digits, colon, dot, underscore, or hyphen";
}

function fieldProblem(field: AgentViewField): string | null {
  return typeof field === "string" || /^[A-Za-z0-9_-]{1,32}$/.test(field.token) ? null : `invalid agent view token \`${field.token}\``;
}

function valueProblem(field: AgentViewField, value: AgentViewValue): string | null {
  const problem = fieldProblem(field);
  if (problem) return problem;
  if (typeof value === "object") return (field === "workspace_id" && value.context === "current_workspace_id") || (field === "tab_id" && value.context === "current_tab_id") ? null : "agent view context type does not match the selected field";
  const type = field === "seen" ? "boolean" : field === "state_change_seq" ? "number" : "string";
  if (typeof value !== type) return "agent view value type does not match the selected field";
  return field === "status" && !STATUSES.includes(String(value)) ? `unknown agent status \`${String(value)}\`` : null;
}

export function agentViewProblem(view: AgentView): string | null {
  let nodes = 0;
  const check = (filter: AgentViewFilter, depth: number): string | null => {
    if (depth > MAX_DEPTH) return `agent view filter may be nested at most ${MAX_DEPTH} levels`;
    if (++nodes > MAX_NODES) return `agent view filter may contain at most ${MAX_NODES} nodes`;
    const first = (problems: (string | null)[]) => problems.find((problem) => problem !== null) ?? null;
    if ("filters" in filter) return filter.filters.length === 0 ? "agent view all/any filters must not be empty" : first(filter.filters.map((each) => check(each, depth + 1)));
    if (filter.op === "not") return check(filter.filter, depth + 1);
    if (filter.op === "eq") return valueProblem(filter.field, filter.value);
    if (filter.op === "in") return filter.values.length === 0 || filter.values.length > MAX_VALUES ? `agent view in filters require 1 to ${MAX_VALUES} values` : first(filter.values.map((value) => valueProblem(filter.field, value)));
    return fieldProblem(filter.field);
  };
  const label = view.label;
  if (label !== null && (label.length === 0 || [...label].length > 32)) return "agent view label must be non-empty and at most 32 characters";
  if (view.filter) {
    const problem = check(view.filter, 1);
    if (problem) return problem;
  }
  if (view.sort.length > MAX_SORTS) return `agent view sort may contain at most ${MAX_SORTS} fields`;
  return view.sort.map(({ field }) => fieldProblem(field)).find((problem) => problem !== null) ?? null;
}
