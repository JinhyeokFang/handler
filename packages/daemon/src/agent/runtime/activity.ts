import type { AgentUiBackground, AgentUiBackgroundKind, AgentUiHelper, AgentUiRequest, AgentUiStuck, AgentUiTask } from "@handler/shared";
import { keepsWatch, waitsForInbox } from "@handler/shared/agent-pane";
import { talkPatterns } from "@handler/shared/talk-patterns";
import type { BackgroundTask } from "../../state.js";
import { toolSummary } from "./render.js";

export const GIST_MAX = 140;
export const REPEAT_LIMIT = 5;
export const QUIET_MS = 30 * 60_000;

const SHELL_TASK = "local_bash";
const MONITOR_TOOL = "Monitor";
const RECENT_TASKS = 10;
const LAST_TEXT_MAX = 2000;

const TABLE_LINE = /^[ \t]*\|.*$|^(?=.*---)[-:| \t]+$/gm;
const RESULT_LINE = /^[ \t]*\[[^\]\n]+\][ \t]+[/~]\S+[ \t]*$/gm;

type Block = { type?: string; text?: string; name?: string; input?: unknown };

export function gist(text: string | null | undefined, max = GIST_MAX): string | null {
  const flat = (text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(TABLE_LINE, " ")
    .replace(RESULT_LINE, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|>)\s+/gm, " ")
    .replace(/^[ \t]*(?:[-*•]|\d+[.)])[ \t]+/gm, " ")
    .replace(/\*+|`+|~~|\|/g, " ")
    .split(/\n|(?<=[.?!。])\s/)
    .filter((sentence) => !talkPatterns.routine.test(sentence))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length === 0) return null;
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function questionOf(request: AgentUiRequest): string | null {
  const questions = request.input.questions as { question?: unknown }[] | undefined;
  const question = Array.isArray(questions) ? questions[0]?.question : null;
  if (typeof question === "string" && question.length > 0) return question;
  if (request.kind === "elicitation") return request.description ?? request.title;
  if (request.title) return request.title;
  return [request.display_name ?? request.tool_name, request.description].filter(Boolean).join(" · ") || null;
}

export function answerText(message: unknown): string | null {
  const { type, parent_tool_use_id: parent, message: inner } = message as { type?: string; parent_tool_use_id?: string | null; message?: { content?: unknown } };
  if (type !== "assistant" || parent || !Array.isArray(inner?.content)) return null;
  const text = (inner.content as Block[])
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
  return text.trim().length > 0 ? text : null;
}

export const ABORTED: ReadonlySet<string> = new Set(["aborted_streaming", "aborted_tools"]);

export function startsWork(message: unknown): boolean {
  const { type, subtype, status, parent_tool_use_id: parent, event } = message as { type?: string; subtype?: string; status?: string | null; parent_tool_use_id?: string | null; event?: { type?: string } };
  if (type === "stream_event") return !parent && event?.type === "message_start";
  return type === "system" && subtype === "status" && (status === "compacting" || status === "requesting");
}

export interface TaskCall {
  name: string;
  command: string | null;
  prompt: string | null;
  at: string | null;
}

export function taskCallOf(messages: { message: unknown }[], toolUseId: string | null, description: string): TaskCall | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const { type, message, timestamp } = messages[i]!.message as { type?: string; message?: { content?: unknown }; timestamp?: string };
    if (type !== "assistant" || !Array.isArray(message?.content)) continue;
    for (const block of message.content as (Block & { id?: string })[]) {
      if (block.type !== "tool_use") continue;
      const input = block.input as { command?: unknown; description?: unknown; prompt?: unknown } | undefined;
      const command = typeof input?.command === "string" ? input.command : null;
      if (toolUseId ? block.id !== toolUseId : command === null || (input!.description !== description && command !== description)) continue;
      return { name: block.name ?? "", command, prompt: typeof input?.prompt === "string" ? input.prompt : null, at: timestamp ?? null };
    }
  }
  return null;
}

function backgroundKind(entry: TaskEntry): AgentUiBackgroundKind {
  if (entry.type === SHELL_TASK) return "shell";
  if (entry.type === "local_agent") return "agent";
  if (entry.type === "local_workflow") return "workflow";
  return entry.type?.includes("monitor") ? "monitor" : "other";
}

interface TaskEntry extends AgentUiHelper {
  type: string | null;
  waits: boolean;
  past: boolean;
  toolUseId: string | null;
  command: string | null;
  prompt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  exitCode: number | null;
  tool: string | null;
  target: string | null;
  toolUses: number | null;
  text: string | null;
  note: string | null;
}

const waitsNow = (entry: TaskEntry) => entry.waits || (entry.type === SHELL_TASK && waitsForInbox(entry.command));

const FRESH = { past: false, endedAt: null, exitCode: null, tool: null, target: null, toolUses: null, text: null, note: null };

const SAVED_ID = "saved:";

export class HelperTracker {
  private readonly tasks = new Map<string, TaskEntry>();
  private readonly restored = new Map<string, TaskEntry>();

  constructor(private readonly callOf: (toolUseId: string | null, description: string) => TaskCall | null = () => null) {}

  work(): AgentUiBackground[] {
    return this.live()
      .filter((entry) => !waitsNow(entry) && !keepsWatch(entry.name, entry.command))
      .map((entry) => ({ name: entry.name, kind: backgroundKind(entry) }));
  }

  saved(): BackgroundTask[] {
    return this.live().map(({ id, name, kind, type, waits, toolUseId, command, startedAt }) => ({ id, name, kind, type, waits, tool_use_id: toolUseId, command, started_at: startedAt }));
  }

  restore(tasks: BackgroundTask[] | undefined, names: string[]): void {
    const known: BackgroundTask[] = tasks ?? names.map((name, index) => ({ id: `${SAVED_ID}${index}`, name, kind: null, type: null, waits: waitsForInbox(this.callOf(null, name)?.command ?? null) }));
    for (const { id, name, kind, type, waits, tool_use_id: toolUseId = null, command, started_at: startedAt } of known) {
      const call = this.callOf(toolUseId, name);
      const entry: TaskEntry = { ...FRESH, id, name, kind, type, waits, status: "working", background: true, toolUseId, command: command ?? call?.command ?? null, prompt: call?.prompt ?? null, startedAt: startedAt ?? call?.at ?? null };
      this.tasks.set(id, entry);
      this.restored.set(id, { ...entry });
    }
  }

  private live(): TaskEntry[] {
    return [...this.tasks.values()].filter((entry) => entry.background && entry.status === "working");
  }

  handle(message: { subtype?: string } & Record<string, unknown>): boolean {
    if (message.subtype === "task_started") return this.start(message);
    if (message.subtype === "task_notification") return this.settle(String(message.task_id), message.status, String(message.summary ?? ""));
    if (message.subtype === "task_progress") {
      const entry = this.tasks.get(String(message.task_id));
      if (!entry) return false;
      const tool = typeof message.last_tool_name === "string" ? message.last_tool_name : null;
      if (tool && tool !== entry.tool) {
        entry.tool = tool;
        entry.target = null;
      }
      entry.toolUses = (message.usage as { tool_uses?: number } | undefined)?.tool_uses ?? entry.toolUses;
      if (typeof message.summary === "string") entry.note = message.summary;
      else if (typeof message.description === "string" && message.description !== entry.name) entry.note = message.description;
      return false;
    }
    if (message.subtype === "task_updated") {
      const entry = this.tasks.get(String(message.task_id));
      const patch = message.patch as { status?: string; description?: string; is_backgrounded?: boolean } | undefined;
      if (!entry || !patch) return false;
      if (typeof patch.description === "string") entry.name = patch.description;
      if (typeof patch.is_backgrounded === "boolean") entry.background = patch.is_backgrounded;
      if (patch.status === "running") {
        entry.status = "working";
        entry.endedAt = null;
      }
      this.settle(entry.id, patch.status, "");
      return true;
    }
    if (message.subtype === "background_tasks_changed") return this.sync(message.tasks as Record<string, unknown>[]);
    return false;
  }

  follow(message: unknown): void {
    const { type, parent_tool_use_id: parent, message: inner } = message as { type?: string; parent_tool_use_id?: string | null; message?: { content?: unknown } };
    if (type !== "assistant" || !parent || !Array.isArray(inner?.content)) return;
    const entry = [...this.tasks.values()].find((task) => task.toolUseId === parent);
    if (!entry) return;
    for (const block of inner.content as Block[]) {
      if (block.type === "tool_use") {
        entry.tool = block.name ?? null;
        entry.target = toolSummary(block.input) || null;
      } else if (block.type === "text" && block.text?.trim()) {
        entry.text = block.text.trim().slice(0, LAST_TEXT_MAX);
      }
    }
  }

  private start(message: Record<string, unknown>): boolean {
    if (message.ambient === true || message.skip_transcript === true) return false;
    const id = String(message.task_id);
    const before = this.tasks.get(id);
    this.tasks.delete(id);
    const name = String(message.description ?? "");
    const toolUseId = typeof message.tool_use_id === "string" ? message.tool_use_id : null;
    const call = this.callOf(toolUseId, name);
    const kept = this.restored.get(id);
    const command = call?.command ?? kept?.command ?? null;
    this.tasks.set(id, {
      ...FRESH,
      id,
      name,
      kind: (message.subagent_type ?? message.task_type ?? null) as string | null,
      status: "working",
      background: message.is_backgrounded === true,
      type: call?.name === MONITOR_TOOL || kept?.type === "monitor" ? "monitor" : typeof message.task_type === "string" ? message.task_type : null,
      waits: message.task_type === SHELL_TASK && waitsForInbox(command),
      toolUseId,
      command,
      prompt: typeof message.prompt === "string" ? message.prompt : (call?.prompt ?? null),
      startedAt: call?.at ?? kept?.startedAt ?? (before?.status === "working" ? before.startedAt : null) ?? new Date().toISOString(),
    });
    return true;
  }

  private settle(id: string, status: unknown, summary: string): boolean {
    const entry = this.tasks.get(id);
    if (!entry) return false;
    const live = entry.status === "working";
    if (status === "completed") entry.status = "done";
    else if (status === "failed") entry.status = "error";
    else if (status === "stopped" || status === "killed") entry.status = "stopped";
    else return false;
    const code = /exit code (\d+)/.exec(summary)?.[1];
    if (code) entry.exitCode = Number(code);
    entry.endedAt ??= new Date().toISOString();
    if (live) entry.note = null;
    if (entry.status === "error" && !code && summary) entry.note = summary;
    return true;
  }

  private sync(live: Record<string, unknown>[]): boolean {
    const ids = new Set<string>();
    for (const task of live) {
      if (task.ambient === true) continue;
      const id = String(task.task_id);
      ids.add(id);
      const known = this.tasks.get(id);
      if (known) known.background = true;
      else this.start({ ...task, is_backgrounded: true });
    }
    for (const entry of this.live()) {
      if (ids.has(entry.id)) continue;
      if (entry.id.startsWith(SAVED_ID)) this.tasks.delete(entry.id);
      else this.settle(entry.id, "completed", "");
    }
    return true;
  }

  dropFinished(): void {
    for (const entry of this.tasks.values()) if (entry.status !== "working") entry.past = true;
    const past = [...this.tasks.values()].filter((entry) => entry.past).sort((a, b) => (a.endedAt ?? "").localeCompare(b.endedAt ?? ""));
    for (const entry of past.slice(0, -RECENT_TASKS)) this.tasks.delete(entry.id);
  }

  stopAll(): void {
    for (const entry of [...this.tasks.values()]) {
      if (entry.id.startsWith(SAVED_ID)) this.tasks.delete(entry.id);
      else if (entry.status === "working") this.settle(entry.id, "stopped", "");
    }
    this.dropFinished();
  }

  clear(): void {
    this.tasks.clear();
    this.restored.clear();
  }

  view(requests: AgentUiRequest[]): AgentUiTask[] {
    const asking = new Set(requests.map((request) => request.agent_id));
    return [...this.tasks.values()]
      .filter((entry) => (entry.type !== SHELL_TASK || entry.background) && !waitsNow(entry))
      .map((entry) => {
        const kind = backgroundKind(entry);
        const known = !entry.id.startsWith(SAVED_ID);
        return {
          id: entry.id,
          name: entry.name,
          kind,
          helper: kind === "agent" ? entry.kind : null,
          status: entry.status !== "working" ? entry.status : asking.has(entry.id) ? "blocked" : "working",
          background: entry.background,
          command: entry.command,
          prompt: entry.prompt,
          started_at: entry.startedAt,
          ended_at: entry.endedAt,
          exit_code: entry.exitCode,
          tool: entry.tool,
          target: entry.target,
          tool_uses: entry.toolUses,
          text: entry.text,
          note: entry.note,
          has_output: known && (kind === "shell" || kind === "monitor"),
          can_stop: known && kind !== "other" && entry.status === "working",
        };
      });
  }

  list(requests: AgentUiRequest[]): AgentUiHelper[] {
    const asking = new Set(requests.map((request) => request.agent_id).filter((id) => id !== null));
    return [...this.tasks.values()]
      .filter((entry) => !entry.past && !waitsNow(entry) && (entry.type !== SHELL_TASK || entry.background))
      .map(({ id, name, kind, status, background }) => ({ id, name, kind, status: status === "working" && asking.has(id) ? "blocked" : status, background }));
  }
}

export class StuckTracker {
  private readonly runs = new Map<string, { tool: string; signature: string; count: number }>();
  private lastAt = Date.now();

  handle(message: unknown, now = Date.now()): void {
    this.lastAt = now;
    const { type, parent_tool_use_id: parent, message: inner } = message as { type?: string; parent_tool_use_id?: string | null; message?: { content?: unknown } };
    if (type !== "assistant" || !Array.isArray(inner?.content)) return;
    const key = parent ?? "";
    for (const block of inner.content as Block[]) {
      if (block.type !== "tool_use") continue;
      const tool = block.name ?? "";
      const signature = `${tool} ${JSON.stringify(block.input)}`;
      const run = this.runs.get(key);
      if (run?.signature === signature) run.count += 1;
      else this.runs.set(key, { tool, signature, count: 1 });
    }
  }

  touch(now = Date.now()): void {
    this.lastAt = now;
  }

  reset(now = Date.now()): void {
    this.runs.clear();
    this.touch(now);
  }

  current(now = Date.now()): AgentUiStuck | null {
    for (const { tool, count } of this.runs.values()) if (count >= REPEAT_LIMIT) return { kind: "repeat", tool, count, since: null };
    return now - this.lastAt >= QUIET_MS ? { kind: "quiet", tool: null, count: null, since: new Date(this.lastAt).toISOString() } : null;
  }
}
