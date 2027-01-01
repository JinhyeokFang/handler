import type { AgentUiPlanItem } from "@handler/shared";

interface Call {
  name: string;
  input: Record<string, unknown>;
}

interface Block {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}

interface Entry {
  type?: string;
  parent_tool_use_id?: string | null;
  message?: { content?: unknown };
  tool_use_result?: unknown;
  toolUseResult?: unknown;
}

type Row = Record<string, unknown>;

export const PLAN_CALL = /"name":\s*"(TodoWrite|TaskCreate|TaskUpdate)"/;

const LIST_TOOLS = new Set(["TaskCreate", "TaskUpdate", "TaskList"]);
export const PLAN_TOOLS = new Set([...LIST_TOOLS, "TodoWrite"]);
const STATUSES = new Set(["pending", "in_progress", "completed"]);

const statusOf = (value: unknown): AgentUiPlanItem["status"] => (STATUSES.has(String(value)) ? (value as AgentUiPlanItem["status"]) : "pending");

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? (content as { text?: string }[]).map((block) => block.text ?? "").join("\n") : "";
}

export class PlanTracker {
  private items: AgentUiPlanItem[] = [];
  private first: AgentUiPlanItem[] = [];
  private readonly calls = new Map<string, Call>();

  list(): AgentUiPlanItem[] {
    return this.items;
  }

  begin(earlier: unknown[]): void {
    this.clear();
    for (const message of earlier) this.apply(message);
    this.first = this.items;
  }

  rebuild(messages: unknown[]): void {
    this.items = this.first;
    this.calls.clear();
    for (const message of messages) this.apply(message);
  }

  clear(): void {
    this.items = [];
    this.first = [];
    this.calls.clear();
  }

  apply(message: unknown): void {
    const entry = message as Entry;
    if (entry.type === "conversation_reset") {
      this.items = [];
      this.calls.clear();
      return;
    }
    const content = entry.message?.content;
    if (entry.parent_tool_use_id || !Array.isArray(content)) return;
    if (entry.type === "assistant") for (const block of content as Block[]) this.call(block);
    if (entry.type === "user") for (const block of content as Block[]) this.settle(block, entry.tool_use_result ?? entry.toolUseResult);
  }

  private call(block: Block): void {
    if (block.type !== "tool_use" || !block.id || !block.name) return;
    const input = block.input ?? {};
    if (block.name === "TodoWrite" && Array.isArray(input.todos)) {
      this.items = (input.todos as Row[]).map((todo, index) => ({
        id: String(index + 1),
        text: String(todo.content ?? ""),
        active: String(todo.activeForm ?? todo.content ?? ""),
        status: statusOf(todo.status),
      }));
    } else if (LIST_TOOLS.has(block.name)) {
      this.calls.set(block.id, { name: block.name, input });
    }
  }

  private settle(block: Block, structured: unknown): void {
    const call = block.type === "tool_result" ? this.calls.get(block.tool_use_id ?? "") : undefined;
    if (!call) return;
    this.calls.delete(block.tool_use_id!);
    if (block.is_error) return;
    const result = structured && typeof structured === "object" ? (structured as Row) : null;
    if (call.name === "TaskCreate") this.create(call.input, result, resultText(block.content));
    else if (call.name === "TaskUpdate") this.update(call.input, result, resultText(block.content));
    else if (Array.isArray(result?.tasks)) this.replace(result.tasks as Row[]);
  }

  private create(input: Row, result: Row | null, text: string): void {
    const made = result?.task as Row | undefined;
    const id = made?.id ?? /^Task #(\S+) created successfully/.exec(text)?.[1];
    if (id === undefined) return;
    const subject = String(made?.subject ?? input.subject ?? "");
    this.items = [...this.items.filter((item) => item.id !== String(id)), { id: String(id), text: subject, active: String(input.activeForm ?? subject), status: "pending" }];
  }

  private update(input: Row, result: Row | null, text: string): void {
    if (result ? result.success === false : !text.startsWith("Updated task #")) return;
    const id = String(input.taskId);
    if (input.status === "deleted") {
      this.items = this.items.filter((item) => item.id !== id);
      return;
    }
    const known = this.items.find((item) => item.id === id);
    const before: AgentUiPlanItem = known ?? { id, text: `#${id}`, active: `#${id}`, status: "pending" };
    const subject = typeof input.subject === "string" ? input.subject : before.text;
    const active = typeof input.activeForm === "string" ? input.activeForm : before.active === before.text ? subject : before.active;
    const next: AgentUiPlanItem = { id, text: subject, active, status: input.status === undefined ? before.status : statusOf(input.status) };
    this.items = known ? this.items.map((item) => (item.id === id ? next : item)) : [...this.items, next];
  }

  private replace(tasks: Row[]): void {
    this.items = tasks.map((task) => {
      const id = String(task.id);
      const subject = String(task.subject ?? "");
      return { id, text: subject, active: this.items.find((item) => item.id === id)?.active ?? subject, status: statusOf(task.status) };
    });
  }
}
