import { tr } from "@handler/shared/i18n";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sessionDataDir, type AgentUiTodo, type AgentUiTodoList, type AgentUiTodoOp } from "@handler/shared";

export interface StoredTodo extends AgentUiTodo {
  message_uuid?: string;
  typed?: boolean;
}

export interface StoredTodoList {
  items: StoredTodo[];
  auto: boolean;
}

export type TodoEdit = Exclude<AgentUiTodoOp, { send_next: true } | { send_now: string }>;

const normalized = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();

export function emptyTodos(): StoredTodoList {
  return { items: [], auto: false };
}

export function parseTodoOp(value: unknown): AgentUiTodoOp | null {
  if (!value || typeof value !== "object") return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length !== 1) return null;
  const [name, arg] = entries[0]!;
  const record = (arg && typeof arg === "object" ? arg : {}) as Record<string, unknown>;
  if (name === "add" && typeof arg === "string" && arg.trim().length > 0) return { add: arg };
  if ((name === "remove" || name === "approve" || name === "done" || name === "send_now") && typeof arg === "string") return { [name]: arg } as AgentUiTodoOp;
  if (name === "edit" && typeof record.id === "string" && typeof record.text === "string" && record.text.trim().length > 0) return { edit: { id: record.id, text: record.text } };
  if (name === "move" && typeof record.id === "string" && Number.isInteger(record.to)) return { move: { id: record.id, to: record.to as number } };
  if (name === "send_next" && arg === true) return { send_next: true };
  if (name === "auto" && typeof arg === "boolean") return { auto: arg };
  return null;
}

export function todoTarget(op: AgentUiTodoOp): string | null {
  if ("remove" in op) return op.remove;
  if ("approve" in op) return op.approve;
  if ("done" in op) return op.done;
  if ("send_now" in op) return op.send_now;
  if ("edit" in op) return op.edit.id;
  if ("move" in op) return op.move.id;
  return null;
}

export function applyTodo(list: StoredTodoList, op: TodoEdit, now = new Date().toISOString(), typed = false): StoredTodoList {
  if ("auto" in op) return { ...list, auto: op.auto };
  if ("add" in op) return { ...list, items: [...list.items, { id: randomUUID(), text: op.add.trim(), status: "todo", source: "user", created_at: now, typed }] };
  if ("remove" in op) return { ...list, items: list.items.filter((item) => item.id !== op.remove) };
  if ("move" in op) {
    const items = list.items.filter((item) => item.id !== op.move.id);
    const moved = list.items.find((item) => item.id === op.move.id)!;
    items.splice(Math.max(0, Math.min(op.move.to, items.length)), 0, moved);
    return { ...list, items };
  }
  const change = (id: string, patch: (item: StoredTodo) => StoredTodo): StoredTodoList => ({ ...list, items: list.items.map((item) => (item.id === id ? patch(item) : item)) });
  if ("edit" in op) return change(op.edit.id, (item) => ({ ...item, text: op.edit.text.trim(), typed }));
  if ("approve" in op) return change(op.approve, (item) => (item.status === "proposed" ? { ...item, status: "todo" } : item));
  return change(op.done, (item) => ({ ...item, status: "done", done_at: now }));
}

export function parseMarkers(text: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const marker = /^\s*(?:[-*]\s+)?(?:\*\*)?\[(?:todo|proposal)\](?:\*\*)?\s*(.+)$/i.exec(line);
    if (marker && marker[1]!.trim().length > 0) out.push(marker[1]!.trim());
  }
  return out;
}

export function propose(list: StoredTodoList, texts: string[], now = new Date().toISOString()): StoredTodoList {
  const seen = new Set(list.items.map((item) => normalized(item.text)));
  const added: StoredTodo[] = [];
  for (const text of texts) {
    if (seen.has(normalized(text))) continue;
    seen.add(normalized(text));
    added.push({ id: randomUUID(), text, status: "proposed", source: "agent", created_at: now });
  }
  return added.length > 0 ? { ...list, items: [...list.items, ...added] } : list;
}

export function markSent(list: StoredTodoList, id: string, messageUuid: string, now = new Date().toISOString()): StoredTodoList {
  return { ...list, items: list.items.map((item) => (item.id === id ? { ...item, status: "sent", sent_at: now, message_uuid: messageUuid } : item)) };
}

export function finishSent(list: StoredTodoList, open: Set<string>, now = new Date().toISOString()): StoredTodoList {
  if (!list.items.some((item) => item.status === "sent" && !open.has(item.message_uuid ?? ""))) return list;
  return { ...list, items: list.items.map((item) => (item.status === "sent" && !open.has(item.message_uuid ?? "") ? { ...item, status: "done", done_at: now } : item)) };
}

export function reopenSent(list: StoredTodoList, messageUuid: string): StoredTodoList {
  if (!list.items.some((item) => item.status === "sent" && item.message_uuid === messageUuid)) return list;
  return {
    ...list,
    items: list.items.map((item) => {
      if (item.status !== "sent" || item.message_uuid !== messageUuid) return item;
      const { sent_at: _sentAt, message_uuid: _uuid, ...rest } = item;
      return { ...rest, status: "todo" };
    }),
  };
}

export function rebindSent(list: StoredTodoList, from: string, to: string): StoredTodoList {
  if (!list.items.some((item) => item.message_uuid === from)) return list;
  return { ...list, items: list.items.map((item) => (item.message_uuid === from ? { ...item, message_uuid: to } : item)) };
}

export function deliveryText(text: string): string {
  return /^[/!]/.test(text) ? text : `${text}\n\n${tr("agent.todo_hint")}`;
}

export function publicTodos(list: StoredTodoList): AgentUiTodoList {
  return { auto: list.auto, items: list.items.map(({ message_uuid: _uuid, ...item }) => item) };
}

function todoPath(sessionId: string): string {
  return join(sessionDataDir(), "agent-todos", `${sessionId}.json`);
}

export function loadTodos(sessionId: string): StoredTodoList {
  let raw: string;
  try {
    raw = readFileSync(todoPath(sessionId), "utf8");
  } catch {
    return emptyTodos();
  }
  try {
    return JSON.parse(raw) as StoredTodoList;
  } catch (err) {
    console.error(`todos ${sessionId}: ${(err as Error).message}`);
    return emptyTodos();
  }
}

export function saveTodos(sessionId: string, list: StoredTodoList): void {
  const path = todoPath(sessionId);
  mkdirSync(join(sessionDataDir(), "agent-todos"), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

export function moveTodos(from: string, to: string): StoredTodoList {
  const target = loadTodos(to);
  if (target.items.length > 0) return target;
  const list = loadTodos(from);
  if (list.items.length === 0 && !list.auto) return target;
  saveTodos(to, list);
  unlinkSync(todoPath(from));
  return list;
}
