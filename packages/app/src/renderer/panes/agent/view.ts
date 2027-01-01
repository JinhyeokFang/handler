import { nameOf } from "@handler/shared/talk/home";
import { tr } from "@handler/shared/i18n";
import type { AgentUiLimit } from "@handler/shared";
import { el } from "../../kit/call.js";
import { icon, spinner, toolIcon } from "./icons.js";
import { relativePath, toolDisplayName } from "./names.js";
import type { FileLinks } from "./file-links.js";
import { laterAsk } from "./later.js";
import { safeMarkdown } from "./sanitize.js";
import { OpenCode, openFence } from "./open-code.js";
import { settledLength } from "./settled.js";
import type { StopAction } from "./stops.js";
import { pluginAgentProfiles } from "../../plugin-host.js";
import { intercepting } from "../../intercepts.js";
import { morph, on, patch } from "../../patch.js";
import { letters, quoted, splitQuote } from "@handler/shared/quote";
import { lasted, timeMarks } from "./times.js";
import { waitingText } from "./limits.js";
import { copyable, dressBlocks } from "./rich.js";
import { renderTurnChanges, turnChanges } from "./turn-changes.js";
import type { Item, ShellItem, TextItem, ToolItem, Transcript, UserItem } from "./transcript.js";

type Json = Record<string, any>;

export { el, relativePath, toolDisplayName };

const COLLAPSED_LINES = 4;
const LONG_TOOL_SECONDS = 10;
const LONG_MESSAGE_LINES = 14;
const LONG_MESSAGE_CHARS = 1000;

function oneLine(text: string, max = 120): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function toolSummary(name: string, input: Json, cwd: string | null): string {
  switch (name) {
    case "Bash":
      return oneLine(String(input.command ?? ""));
    case "Read":
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return relativePath(String(input.file_path ?? input.notebook_path ?? ""), cwd);
    case "Grep":
      return `pattern: "${input.pattern ?? ""}"${input.path ? `, path: "${relativePath(String(input.path), cwd)}"` : ""}`;
    case "Glob":
      return `pattern: "${input.pattern ?? ""}"${input.path ? `, path: "${relativePath(String(input.path), cwd)}"` : ""}`;
    case "Task":
    case "Agent":
      return String(input.description ?? "");
    case "WebFetch":
      return String(input.url ?? "");
    case "WebSearch":
      return `"${input.query ?? ""}"`;
    case "TodoWrite":
      return "";
    case "Skill":
      return String(input.skill ?? "");
    case "TaskCreate":
      return String(input.subject ?? "");
    case "TaskUpdate":
      return `#${input.taskId ?? ""}${input.status ? ` → ${input.status}` : ""}${input.subject ? ` ${input.subject}` : ""}`;
    case "TaskGet":
      return `#${input.taskId ?? ""}`;
    case "TaskList":
      return "";
    case "AskUserQuestion":
      return Array.isArray(input.questions) ? input.questions.map((q: Json) => String(q.question ?? "")).join(" · ") : "";
    case "Plan":
    case "ExitPlanMode":
      return "";
    default: {
      const entries = Object.entries(input ?? {});
      return oneLine(entries.map(([k, v]) => `${k}: ${typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v)}`).join(", "), 160);
    }
  }
}

function tryParse(partial: string): Json | null {
  try {
    return JSON.parse(partial);
  } catch {
    return null;
  }
}

function linesBlock(text: string, className: string, expanded: boolean, hint = true): HTMLElement {
  const box = el("div", className);
  const lines = text.replace(/\n+$/, "").split("\n");
  const shown = expanded ? lines : lines.slice(0, COLLAPSED_LINES);
  const pre = el("pre", "ag-pre", shown.join("\n"));
  box.appendChild(pre);
  if (!expanded && lines.length > COLLAPSED_LINES && hint) box.appendChild(el("div", "ag-more", tr("chat.more_line_o_to_expand", { count: lines.length - COLLAPSED_LINES })));
  return box;
}

export interface Hunk {
  oldStart: number;
  newStart: number;
  lines: string[];
}

function diffFromStrings(oldText: string, newText: string): Hunk[] {
  const lines = [...oldText.split("\n").map((l) => `-${l}`), ...newText.split("\n").map((l) => `+${l}`)];
  return [{ oldStart: 1, newStart: 1, lines }];
}

export function renderDiff(hunks: Hunk[], expanded: boolean): HTMLElement {
  const box = el("div", "ag-diff");
  let count = 0;
  const limit = expanded ? Number.POSITIVE_INFINITY : 40;
  for (const hunk of hunks) {
    let oldNo = hunk.oldStart;
    let newNo = hunk.newStart;
    if (box.childElementCount > 0) box.appendChild(el("div", "ag-diff-gap", "…"));
    for (const line of hunk.lines) {
      if (count >= limit) {
        const rest = hunks.reduce((n, h) => n + h.lines.length, 0) - count;
        box.appendChild(el("div", "ag-more", tr("chat.more_line_o_to_expand_2", { rest })));
        return box;
      }
      const sign = line[0] ?? " ";
      const row = el("div", `ag-diff-row ${sign === "+" ? "add" : sign === "-" ? "del" : "ctx"}`);
      const number = sign === "-" ? oldNo : newNo;
      row.append(el("span", "ag-diff-no", String(number)), el("span", "ag-diff-sign", sign === " " ? " " : sign), el("span", "ag-diff-text", line.slice(1)));
      box.appendChild(row);
      if (sign !== "+") oldNo += 1;
      if (sign !== "-") newNo += 1;
      count += 1;
    }
  }
  return box;
}

export function countDiff(hunks: Hunk[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) for (const line of hunk.lines) {
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed };
}

export function editHunks(tool: ToolItem): Hunk[] | null {
  const structured = tool.result?.structured;
  if (structured && Array.isArray(structured.structuredPatch) && structured.structuredPatch.length) return structured.structuredPatch as Hunk[];
  const input = tool.input;
  if (tool.name === "Edit" && typeof input.old_string === "string") return diffFromStrings(input.old_string, String(input.new_string ?? ""));
  if (tool.name === "MultiEdit" && Array.isArray(input.edits)) return input.edits.flatMap((e: Json) => diffFromStrings(String(e.old_string ?? ""), String(e.new_string ?? "")));
  if (tool.name === "Write" && typeof input.content === "string") return [{ oldStart: 1, newStart: 1, lines: input.content.split("\n").map((l: string) => `+${l}`) }];
  return null;
}

export function renderTodos(todos: { content: string; status: string; activeForm?: string }[]): HTMLElement {
  const list = el("div", "ag-todos");
  for (const todo of todos) {
    const row = el("div", `ag-todo ${todo.status}`);
    const box = el("span", "ag-todo-box");
    if (todo.status === "completed") box.appendChild(icon("check"));
    else if (todo.status === "in_progress") box.appendChild(spinner());
    row.append(box, el("span", "ag-todo-text", todo.content));
    list.appendChild(row);
  }
  return list;
}

function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s >= 60 ? tr("chat.m_s_2", { minutes: Math.floor(s / 60), s: s % 60 }) : tr("chat.s_2", { s });
}

export interface RenderContext {
  show?(text: string): string;
  cwd: string | null;
  expanded: boolean;
  focus?: boolean;
  transcript: Transcript;
  loadImage?: (uuid: string) => Promise<string>;
  loadPicture?: (url: string) => Promise<string>;
  shellRuns?: (command: string) => boolean;
  asking?: (toolUseId: string) => boolean;
  links?: FileLinks;
  limit?: AgentUiLimit | null;
  working?: boolean;
  edits?: boolean;
  skipsEdit?: (text: string) => boolean;
  forks?: boolean;
  agent?: string;
  afterStop?: (action: StopAction) => void;
  resumeLimit?: (on: boolean) => void;
  copy?: (text: string) => void;
}

const BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";

function imageBox(urls: string[], boxClass: string, imageClass: string): HTMLElement {
  const box = el("div", boxClass);
  for (const url of urls) {
    const img = el("img", `ag-img ${imageClass}`);
    const later = laterAsk(url);
    if (later) {
      img.classList.add("coming");
      img.dataset.own = url;
      if (later.width && later.height) {
        img.classList.add("sized");
        img.style.setProperty("--w", String(later.width));
        img.style.setProperty("--h", String(later.height));
      }
    }
    img.src = later ? BLANK : url;
    img.alt = "image";
    box.appendChild(img);
  }
  return box;
}

export function thumbnails(urls: string[]): HTMLElement {
  return imageBox(urls, "ag-thumbs", "ag-thumb");
}

function pictures(urls: string[]): HTMLElement {
  return imageBox(urls, "ag-pictures", "ag-picture");
}

function rejectedNote(tool: ToolItem): string | null {
  const text = tool.result?.isError ? tool.result.text : "";
  if (!text.startsWith("The user doesn't want to proceed with this tool use.")) return null;
  return /The user said:\s*([\s\S]*)$/.exec(text)?.[1]?.trim() ?? "";
}

function toolBody(tool: ToolItem, ctx: RenderContext, renderChildren: (items: Item[], into: HTMLElement) => void): HTMLElement {
  const body = el("div", "ag-tool-body");
  const result = tool.result;
  const input = tool.inputPartial ? (tryParse(tool.inputPartial) ?? tool.input) : tool.input;
  if (tool.name === "Bash" && input.command) {
    const command = el("pre", "ag-pre ag-tool-command", String(input.command));
    body.appendChild(ctx.copy ? copyable(command, tr("chat.copy_command"), ctx.copy) : command);
  }
  if (FILE_TOOLS.has(tool.name) && input.file_path && !tool.denied) {
    const file = el("a", "ag-path ag-tool-file", tr("chat.open_2", { path: relativePath(String(input.file_path), ctx.cwd) }));
    file.dataset.path = String(input.file_path);
    const line = tool.name === "Read" ? input.offset : result?.structured?.structuredPatch?.[0]?.newStart;
    if (line) file.dataset.line = String(line);
    body.appendChild(file);
  }
  if (tool.denied) {
    body.appendChild(el("div", "ag-result error", tool.denied));
    return body;
  }
  const rejection = rejectedNote(tool);
  if (rejection !== null) {
    body.appendChild(el("div", "ag-result muted", rejection ? tr("chat.denied", { rejection }) : tr("chat.denied_2")));
    return body;
  }
  switch (tool.name) {
    case "TodoWrite": {
      if (Array.isArray(input.todos)) body.appendChild(renderTodos(input.todos));
      break;
    }
    case "Bash": {
      if (result) {
        const structured = result.structured ?? {};
        const out = [structured.stdout ?? "", structured.stderr ?? ""].filter((s: string) => s).join("\n") || result.text;
        if (out.trim()) {
          const lines = linesBlock(out, `ag-result${result.isError ? " error" : ""}`, ctx.expanded);
          body.appendChild(ctx.copy ? copyable(lines, tr("chat.copy_output"), () => ctx.copy!(out.trimEnd())) : lines);
        }
        else body.appendChild(el("div", "ag-result muted", structured.backgroundTaskId ? tr("chat.running_in_the_background", { task: structured.backgroundTaskId }) : tr("chat.no_output")));
        if (structured.interrupted) body.appendChild(el("div", "ag-result muted", tr("chat.stopped")));
      }
      break;
    }
    case "Edit":
    case "MultiEdit":
    case "Write": {
      const hunks = editHunks({ ...tool, input });
      if (result?.isError) {
        body.appendChild(linesBlock(result.text, "ag-result error", ctx.expanded));
      } else if (hunks) {
        const { added, removed } = countDiff(hunks);
        const verb = tool.name === "Write" && (result?.structured?.type ?? "create") === "create" ? tr("chat.wrote_line", { added }) : tr("chat.added_line_removed_line", { added, removed });
        if (result) body.appendChild(el("div", "ag-result muted", verb));
        body.appendChild(renderDiff(hunks, ctx.expanded));
      }
      break;
    }
    case "Read": {
      if (result) {
        if (result.isError) body.appendChild(linesBlock(result.text, "ag-result error", ctx.expanded));
        else {
          const file = result.structured?.file;
          const lines = linesRead(result);
          body.appendChild(el("div", "ag-result muted", result.images ? tr("chat.read_an_image") : tr("chat.read_line", { lines })));
          if (ctx.expanded && !result.images) body.appendChild(linesBlock(file?.content ?? result.text, "ag-result", true));
        }
      }
      break;
    }
    case "Grep":
    case "Glob": {
      if (result) {
        const count = searchCount(result.structured ?? {});
        if (count !== null && !ctx.expanded) body.appendChild(el("div", "ag-result muted", tr("chat.found", { count })));
        else body.appendChild(linesBlock(result.text, `ag-result${result.isError ? " error" : ""}`, ctx.expanded));
      }
      break;
    }
    case "Task":
    case "Agent": {
      const task = tool.task;
      if (input.subagent_type) body.appendChild(el("div", "ag-tool-desc", `${input.subagent_type}${input.run_in_background ? ` · ${tr("chat.background")}` : ""}`));
      const children = el("div", "ag-children");
      const visible = ctx.expanded ? tool.children : tool.children.slice(-3);
      if (!ctx.expanded && tool.children.length > 3) children.appendChild(el("div", "ag-more", tr("chat.more_before_this_o_to_expand", { count: tool.children.length - 3 })));
      renderChildren(visible, children);
      if (children.childElementCount) body.appendChild(children);
      if (task) {
        const parts: string[] = [];
        if (task.toolUses !== null) parts.push(tr("chat.tool_use", { toolUses: task.toolUses }));
        if (task.totalTokens !== null) parts.push(tr("chat.tokens_2", { tokens: formatTokens(task.totalTokens) }));
        if (task.durationMs !== null) parts.push(formatDuration(task.durationMs));
        if (parts.length) body.appendChild(el("div", "ag-result muted", `${result ? tr("chat.done") : task.lastToolName ? `${task.lastToolName}…` : tr("chat.running")} (${parts.join(" · ")})`));
      }
      if (result && ctx.expanded) {
        const box = el("div", "ag-md");
        box.appendChild(safeMarkdown(result.text));
        body.appendChild(box);
      }
      break;
    }
    default: {
      if (result) {
        if (result.images && !result.text) {
          if (!result.imageUrls.length) body.appendChild(el("div", "ag-result muted", tr("chat.image_4", { images: result.images })));
        }
        else body.appendChild(linesBlock(result.text || tr("chat.no_output"), `ag-result${result.isError ? " error" : ""}`, ctx.expanded));
      }
    }
  }
  return body;
}

const FILE_TOOLS = new Set(["Read", "Edit", "MultiEdit", "Write"]);
const toolFolds = new Map<string, boolean>();
const openedMessages = new WeakSet<Item>();
const shortMessages = new WeakSet<Item>();
const messageOf = new WeakMap<Element, Item>();
const messageSizes = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    if (!target.clientHeight || !target.classList.contains("ag-clamped")) continue;
    const short = target.scrollHeight <= target.clientHeight + 1;
    target.classList.toggle("ag-short", short);
    if (short) shortMessages.add(messageOf.get(target)!);
    else shortMessages.delete(messageOf.get(target)!);
  }
});

export function restoreFolds(folds: [string, boolean][]): void {
  for (const [id, folded] of folds) toolFolds.set(id, folded);
}

type ToolState = "running" | "done" | "error" | "rejected";

function toolState(tool: ToolItem): ToolState {
  if (rejectedNote(tool) !== null) return "rejected";
  if (tool.denied || tool.result?.isError) return "error";
  return tool.result ? "done" : "running";
}

function shellState(item: ShellItem, ctx: RenderContext): ToolState {
  if (!item.done) return ctx.shellRuns?.(item.command) === false ? "rejected" : "running";
  return item.stderr && !item.stdout ? "error" : "done";
}

function foldKey(item: ToolItem | ShellItem): string {
  return item.kind === "tool" ? item.id : `shell ${item.uuid ?? item.id}`;
}

function waiting(tool: ToolItem, asking: (toolUseId: string) => boolean): boolean {
  return asking(tool.id) || tool.children.some((child) => child.kind === "tool" && waiting(child, asking));
}

function foldMarks(state: ToolState, images: number, asked: boolean): HTMLElement[] {
  const marks: HTMLElement[] = [];
  if (images) marks.push(el("span", "ag-tool-time", tr("chat.image_3", { images })));
  if (asked) marks.push(el("span", "ag-tool-time ag-tool-asked", tr("chat.waiting_for_an_answer")));
  if (state === "error") marks.push(el("span", "ag-tool-time ag-state-error", tr("chat.failed")));
  if (state === "rejected") marks.push(el("span", "ag-tool-time ag-state-rejected", tr("chat.denied_3")));
  return marks;
}

function linesRead(result: NonNullable<ToolItem["result"]>): number {
  const file = result.structured?.file as { numLines?: number; content?: string } | undefined;
  const lines = file?.numLines ?? result.text.split("\n").length;
  const blankEnd = file?.content !== undefined ? file.content.endsWith("\n") : /\n\s*\d+[\t→]$/.test(result.text);
  return lines > 1 && blankEnd ? lines - 1 : lines;
}

function searchCount(structured: Json): string | null {
  const count = structured.numFiles ?? structured.numLines ?? (Array.isArray(structured.filenames) ? structured.filenames.length : null);
  if (count === null) return null;
  return structured.numLines !== undefined && structured.mode === "content" ? tr("chat.line", { count }) : tr("chat.file", { count });
}

function outcome(tool: ToolItem): HTMLElement[] {
  const note = (text: string) => [el("span", "ag-tool-time", text)];
  const { result } = tool;
  switch (tool.name) {
    case "Task":
    case "Agent": {
      const uses = tool.task?.toolUses ?? tool.children.filter((child) => child.kind === "tool").length;
      return uses ? note(tr("chat.tool_use_2", { uses })) : [];
    }
    case "Edit":
    case "MultiEdit":
    case "Write": {
      const hunks = result && editHunks(tool);
      if (!hunks) return [];
      const { added, removed } = countDiff(hunks);
      return [el("span", "ag-tool-time ag-changes-add", `+${added}`), el("span", "ag-tool-time ag-changes-del", `−${removed}`)];
    }
    case "Read":
      return result && !result.images ? note(tr("chat.line_2", { linesRead: linesRead(result) })) : [];
    case "Grep":
    case "Glob": {
      const count = result && searchCount(result.structured ?? {});
      return count ? note(count) : [];
    }
    default:
      return [];
  }
}

const FAILURE = /error|fail|denied|cannot|can't|not found|no such|refused|timed? ?out|exception|오류|에러|실패|없(다|습니다|음)|못(했|합|한)/i;

function failureLine(tool: ToolItem): string {
  const lines = (tool.denied ?? tool.result?.text ?? "").replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((line) => line.trim()).filter(Boolean);
  const said = lines.filter((line) => !/^Exit code \d+$/.test(line));
  return oneLine((tool.denied ? said[0] : (said.findLast((line) => FAILURE.test(line)) ?? said.at(-1))) ?? lines[0] ?? "", 240);
}

function took(tool: ToolItem): string | null {
  if (!tool.startedAt || !tool.endedAt) return null;
  const seconds = Math.round((tool.endedAt - tool.startedAt) / 1000);
  return seconds >= LONG_TOOL_SECONDS ? lasted(seconds) : null;
}

export function toolLabel(tool: ToolItem, cwd: string | null): string {
  const { said, summary } = toolLine(tool, tool.input, cwd);
  return said || oneLine(`${toolDisplayName(tool.name)} ${summary}`, 90);
}

function statusIcon(state: ToolState): Element {
  if (state === "running") return spinner();
  return icon(state === "done" ? "check" : "x", `ag-state-${state}`);
}

function toolLine(tool: ToolItem, input: Json, cwd: string | null): { said: string; summary: string } {
  const said = tool.name === "Bash" && input.description ? oneLine(String(input.description)) : "";
  return { said, summary: said || toolSummary(tool.name, tool.name === "Bash" ? { command: String(input.command ?? "").trim().split("\n")[0] } : input, cwd) };
}

export function toolText(tool: ToolItem, cwd: string | null): string {
  const { input, result } = tool;
  const parts = [toolLine(tool, input, cwd).summary];
  if (tool.name === "Bash" && input.command) parts.push(String(input.command));
  if (tool.denied) return [...parts, tool.denied].join("\n");
  if (rejectedNote(tool) !== null) return parts.join("\n");
  if (tool.name === "TodoWrite" && Array.isArray(input.todos)) parts.push(...input.todos.map((todo: Json) => String(todo.content)));
  else if (tool.name === "Bash" && result) parts.push([result.structured?.stdout, result.structured?.stderr].filter(Boolean).join("\n") || result.text);
  else if (["Edit", "MultiEdit", "Write"].includes(tool.name) && !result?.isError) parts.push(...(editHunks(tool) ?? []).flatMap((hunk) => hunk.lines.map((line) => line.slice(1))));
  else if (tool.name === "Read" && result && !result.isError) parts.push(result.structured?.file?.content ?? result.text);
  else if (result) parts.push(result.text);
  return parts.join("\n");
}

function innerText(item: Item, cwd: string | null): string {
  if (item.kind === "tool") return toolText(item, cwd);
  if (item.kind === "shell") return [item.command, item.stdout, item.stderr].filter(Boolean).join("\n");
  if (item.kind === "incoming") return item.body;
  return item.kind === "image" ? (item.caption ?? "") : item.text;
}

function renderTool(tool: ToolItem, ctx: RenderContext, renderChildren: (items: Item[], into: HTMLElement) => void): HTMLElement {
  const card = el("div", "ag-tool");
  const state = toolState(tool);
  card.classList.add(state);
  const folded = toolFolds.get(tool.id) ?? !ctx.expanded;
  if (folded) card.classList.add("collapsed");
  card.dataset.toolUseId = tool.id;
  const urls = tool.result?.imageUrls ?? [];
  const open = urls.length > 0 && !ctx.transcript.shownBeside(tool);
  const header = el("div", "ag-tool-head");
  const input = tool.inputPartial ? (tryParse(tool.inputPartial) ?? tool.input) : tool.input;
  const { said, summary } = toolLine(tool, input, ctx.cwd);
  const chevron = icon("chevron", "ag-chevron");
  header.append(chevron, icon(toolIcon(tool.name), "ag-tool-icon"), el("span", "ag-tool-name", toolDisplayName(tool.name === "TodoWrite" ? tr("chat.to_dos_updated") : tool.name)));
  if (summary) header.append(el("span", `ag-tool-args${said ? " said" : ""}`, summary));
  header.title = String((tool.name === "Bash" ? input.command : (input.file_path ?? input.notebook_path)) ?? summary);
  const tail = el("span", "ag-tool-tail");
  if (folded) {
    if (state !== "error" && state !== "rejected") tail.append(...outcome(tool));
    tail.append(...foldMarks(state, open ? 0 : (tool.result?.images ?? 0), !!ctx.asking && waiting(tool, ctx.asking)));
  }
  if (state === "running" && tool.progressSeconds !== null) tail.append(el("span", "ag-tool-time", lasted(Math.round(tool.progressSeconds))));
  const time = took(tool);
  if (time) {
    const spent = el("span", "ag-tool-time", time);
    spent.title = tr("chat.time_from_start_to_finish");
    tail.append(spent);
  }
  tail.append(statusIcon(state));
  header.append(tail);
  card.appendChild(header);
  const why = folded && state === "error" ? failureLine(tool) : "";
  if (why) {
    const line = el("div", "ag-tool-why", why);
    line.title = why;
    card.appendChild(line);
  }
  const body = folded ? el("div", "ag-tool-body") : toolBody(tool, { ...ctx, expanded: ctx.expanded || toolFolds.get(tool.id) === false }, renderChildren);
  card.appendChild(body);
  if (open) card.appendChild(pictures(urls));
  else if (urls.length && !folded) body.appendChild(pictures(urls));
  return card;
}

function renderShell(item: ShellItem, ctx: RenderContext): HTMLElement {
  const box = el("div", "ag-tool ag-shell");
  const state = shellState(item, ctx);
  const key = foldKey(item);
  const folded = toolFolds.get(key) ?? !ctx.expanded;
  box.classList.add(state);
  if (folded) box.classList.add("collapsed");
  box.dataset.toolUseId = key;
  const header = el("div", "ag-tool-head");
  const tail = el("span", "ag-tool-tail");
  const out = [item.stdout, item.stderr].filter((s) => s).join("\n");
  if (folded && out) tail.append(el("span", "ag-tool-time", tr("chat.line", { count: out.trimEnd().split("\n").length })));
  if (state === "rejected") tail.append(el("span", "ag-tool-time", tr("chat.no_result_received")));
  else if (folded) tail.append(...foldMarks(state, 0, false));
  tail.append(statusIcon(state));
  header.append(icon("chevron", "ag-chevron"), icon("terminal", "ag-tool-icon ag-shell-icon"), el("span", "ag-tool-name ag-shell-cmd", item.command), tail);
  box.appendChild(header);
  const body = el("div", "ag-tool-body");
  if (out && !folded) body.appendChild(linesBlock(out, `ag-result${state === "error" ? " error" : ""}`, ctx.expanded || toolFolds.get(key) === false));
  box.appendChild(body);
  return box;
}

function written(text: string, ctx: RenderContext): ChildNode[] {
  const box = el("div");
  box.appendChild(safeMarkdown(text));
  ctx.links?.mark(box);
  if (ctx.copy) dressBlocks(box, ctx.copy);
  return [...box.childNodes];
}

function holdsSelection(node: HTMLElement): boolean {
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed && selection.containsNode(node, true);
}

const stopLabel = (action: StopAction): string | null => (action === "resume" ? tr("chat.continue_2") : (pluginAgentProfiles("claude")?.change ?? null));
const SYSTEM_ICONS: Record<string, string> = { info: "info", notice: "info", suggestion: "info", warning: "warning", error: "warning" };

export function renderItem(item: Item, ctx: RenderContext, renderChildren: (items: Item[], into: HTMLElement) => void): HTMLElement {
  switch (item.kind) {
    case "user": {
      if (/^\[Request interrupted by user/.test(item.text)) {
        const box = el("div", "ag-interrupted");
        box.append(icon("stop"), el("span", undefined, item.text.includes("tool use") ? tr("chat.stopped_tell_claude_what_to_do", { agent: ctx.agent ?? "Claude" }) : tr("chat.stopped")));
        return box;
      }
      const box = el("div", "ag-user");
      const { quote, text } = splitQuote(item.text);
      if (quote) {
        const reply = el("button", "ag-quote", quote);
        reply.type = "button";
        reply.title = tr("chat.click_to_go_to_the_text");
        box.appendChild(reply);
      }
      const mentions = splitMentions(text);
      if (mentions.text) {
        const said = el("div", "ag-user-text", mentions.text);
        box.appendChild(said);
        const lines = mentions.text.split("\n").length;
        if (lines > LONG_MESSAGE_LINES || mentions.text.length > LONG_MESSAGE_CHARS) {
          const opened = openedMessages.has(item);
          said.classList.toggle("ag-clamped", !opened);
          said.classList.toggle("ag-short", !opened && shortMessages.has(item));
          messageOf.set(said, item);
          messageSizes.observe(said);
          const more = el("button", "ag-user-more", opened ? tr("chat.collapse") : lines > LONG_MESSAGE_LINES ? tr("chat.show_all_line", { lines }) : tr("chat.show_all"));
          more.type = "button";
          box.appendChild(more);
        }
      }
      if (mentions.paths.length) box.appendChild(fileChips(mentions.paths));
      if (item.imageUrls.length) box.appendChild(thumbnails(item.imageUrls));
      else if (item.images) {
        const chip = el("span", "ag-chip");
        chip.append(icon("image"), document.createTextNode(tr("chat.image_3", { images: item.images })));
        box.appendChild(chip);
      }
      return box;
    }
    case "text": {
      const box = el("div", `ag-text${item.streaming ? " streaming" : ""}`);
      const md = el("div", "ag-md");
      md.append(...written(ctx.show ? ctx.show(item.text) : item.text, ctx));
      box.appendChild(md);
      if (ctx.expanded && item.model) box.appendChild(el("div", "ag-meta", item.model));
      return box;
    }
    case "thinking": {
      const box = el("details", "ag-thinking");
      box.open = ctx.expanded;
      const summary = el("summary");
      summary.append(icon("chevron", "ag-chevron"), icon("brain"), el("span", undefined, item.streaming ? tr("chat.thinking_2") : tr("chat.thinking_3")));
      box.appendChild(summary);
      box.appendChild(el("div", "ag-thinking-text", item.text));
      return box;
    }
    case "incoming": {
      const box = el("details", `ag-incoming${item.failed ? " failed" : ""}`);
      box.open = ctx.expanded;
      const summary = el("summary");
      summary.append(icon("chevron", "ag-chevron"), el("span", "ag-incoming-label", item.label), el("span", "ag-incoming-line", item.line));
      box.append(summary, el("div", "ag-incoming-body", item.body));
      return box;
    }
    case "tool":
      return renderTool(item, ctx, renderChildren);
    case "shell":
      return renderShell(item, ctx);
    case "system": {
      const box = el("div", `ag-system ${item.level}`);
      box.append(icon(SYSTEM_ICONS[item.level] ?? "info"), el("span", "ag-system-text", item.text));
      if (!item.stop || ctx.working || ctx.transcript.items.at(-1) !== item) return box;
      box.classList.add("ag-limit");
      for (const action of item.stop) {
        const label = stopLabel(action);
        if (!label) continue;
        const button = el("button", undefined, label);
        button.type = "button";
        on(button, "click", (event) => {
          if (action === "resume") (event.currentTarget as HTMLButtonElement).disabled = true;
          ctx.afterStop?.(action);
        });
        box.appendChild(button);
      }
      return box;
    }
    case "limit": {
      const live = ctx.transcript.lastLimit() === item ? ctx.limit : null;
      const box = el("div", "ag-system warning ag-limit");
      box.append(icon("clock"), el("span", "ag-system-text", waitingText({ ...item.limit, resume: live?.resume ?? false })));
      if (live?.resets_at) {
        const button = el("button", undefined, live.resume ? tr("chat.cancel_continuing") : tr("chat.continue_when_the_limit_resets"));
        button.type = "button";
        on(button, "click", () => ctx.resumeLimit?.(!live.resume));
        box.appendChild(button);
      }
      return box;
    }
    case "local": {
      const box = el("div", "ag-local");
      box.appendChild(el("pre", "ag-pre", item.text.replace(/\x1b\[[0-9;]*m/g, "")));
      return box;
    }
    case "image": {
      const figure = el("figure", "ag-image");
      const img = el("img", "ag-img");
      img.alt = item.caption ?? item.path ?? "image";
      if (item.url) img.src = item.url;
      else if (item.uuid && ctx.loadImage) {
        figure.classList.add("loading");
        figure.dataset.own = item.uuid;
        void ctx.loadImage(item.uuid).then(
          (url) => {
            img.src = url;
            figure.classList.remove("loading");
          },
          (error: Error) => {
            figure.classList.remove("loading");
            figure.classList.add("missing");
            img.replaceWith(el("div", "ag-result muted", error.message || tr("chat.couldnt_find_the_image")));
          },
        );
      }
      figure.appendChild(img);
      const caption = el("figcaption");
      if (item.caption) caption.appendChild(el("span", undefined, item.caption));
      if (item.path) caption.appendChild(el("span", "ag-image-path", relativePath(item.path, ctx.cwd)));
      if (caption.childElementCount) figure.appendChild(caption);
      return figure;
    }
    case "compact": {
      const box = el("div", "ag-compact");
      box.append(icon("compress"), el("span", undefined, item.text));
      return box;
    }
  }
}

export function fileName(path: string): string {
  const name = nameOf(path);
  return name === "/" ? path : name;
}

export function fileIcon(path: string): string {
  const ext = path.toLowerCase().split(".").pop() ?? "";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "heic"].includes(ext)) return "image";
  if (["xlsx", "xls", "csv", "tsv", "numbers"].includes(ext)) return "table";
  return "file";
}

const MENTION = /(^|\s)@(?:"([^"]+)"|(\/[^\s"]+\.[A-Za-z0-9]+))(?=\s|$)/g;

export function splitMentions(text: string): { text: string; paths: string[] } {
  const paths: string[] = [];
  const rest = text.replace(MENTION, (_whole, lead: string, quoted?: string, bare?: string) => {
    paths.push((quoted ?? bare)!);
    return lead;
  });
  return paths.length ? { text: rest.replace(/\s+$/, ""), paths } : { text, paths };
}

export function fileChips(paths: string[]): HTMLElement {
  const box = el("div", "ag-file-chips");
  for (const path of paths) {
    const chip = el("button", "ag-file-chip");
    (chip as HTMLButtonElement).type = "button";
    chip.dataset.path = path;
    chip.title = path;
    chip.append(icon(fileIcon(path)), el("span", undefined, fileName(path)));
    box.appendChild(chip);
  }
  return box;
}

export interface ScrollAnchor {
  top: number;
  key: string | null;
  offset: number;
}

export function anchorKey(item: Item): string | null {
  if (item.kind === "tool") return `tool ${item.id}`;
  return item.uuid ? `${item.kind} ${item.uuid}` : null;
}

function setTime(node: HTMLElement, text: string | null): void {
  const old = node.querySelector<HTMLElement>(":scope > .ag-time");
  if (!text) {
    old?.remove();
    return;
  }
  const time = old ?? el("time", "ag-time");
  time.dataset.text = text;
  time.setAttribute("aria-label", text);
  if (!old) node.appendChild(time);
}

export interface Passage {
  item: Item;
  top: Item;
  at: number;
  folds: string[];
  text: (() => string) | null;
}

const JUMP_GAP = 12;
const FIND_BAR = 56;
const LAST_ITEMS = 300;
const MORE_ITEMS = 200;
const MOST_ITEMS = 150;
const RESTED_ITEMS = 100;
const REST_AFTER_MS = 10_000;
const LEAD_ITEMS = 50;
const PICTURE_AHEAD = "1500px 0px";

interface Drawn {
  node: HTMLElement;
  outer: HTMLElement;
  rev: number;
  time: string | null;
}

export class TranscriptView {
  readonly element = el("div", "ag-transcript");
  private nodes = new Map<Item, Drawn>();
  private itemOf = new WeakMap<Element, Item>();
  private written = new WeakMap<Item, { length: number; nodes: number; code?: OpenCode }>();
  private reopen = new Set<string>();
  private reopened = new WeakSet<EventTarget>();
  private place: ScrollAnchor | null = null;
  private days = new Map<string, HTMLElement>();
  private turns = new Map<string, HTMLElement>();
  private renderedWorking = false;
  private renderedExpanded = false;
  private follow = true;

  private renderedFocus = false;
  private updating = false;
  private savedTop = 0;
  private userScrollAt = 0;
  private pointerDown = false;
  private allowTop = false;
  private held = false;
  private anchor: ScrollAnchor | null = null;
  private unfolded = new Map<string, boolean | undefined>();
  private first: Item | null = null;
  private from = 0;
  private until: Item | null = null;
  private editor: { uuid: string; box: HTMLElement } | null = null;
  private below = new Set<Item>();
  private resting = 0;
  private coming = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) if (isIntersecting) this.receive(target as HTMLImageElement);
    },
    { root: this.element, rootMargin: PICTURE_AHEAD },
  );
  private released = () => {
    if (this.held && window.getSelection()?.isCollapsed !== false) this.update();
  };

  constructor(private transcript: Transcript, private dressed: (item: Item, node: HTMLElement, ctx: RenderContext) => HTMLElement, private context: () => Omit<RenderContext, "transcript" | "copy"> & { focus: boolean; working: boolean }) {
    this.element.tabIndex = -1;
    document.addEventListener("selectionchange", this.released);
    new ResizeObserver(() => {
      window.clearTimeout(this.resting);
      if (this.place && !this.follow && !this.anchor && this.visible()) this.savedTop = this.anchoredTop(this.place);
      this.restore();
      if (this.putAway()) this.resting = window.setTimeout(() => this.rest(), REST_AFTER_MS);
      else if (this.follow && this.visible()) this.fillScreen();
    }).observe(this.element);
    const mark = () => {
      this.userScrollAt = Date.now();
    };
    for (const type of ["wheel", "touchmove"]) this.element.addEventListener(type, mark, { passive: true });
    this.element.addEventListener("keydown", (event) => {
      mark();
      if (event.key === "Home" || (event.metaKey && event.key === "ArrowUp")) this.allowTop = true;
    });
    this.element.addEventListener("pointerdown", () => {
      this.pointerDown = true;
      mark();
      window.addEventListener("pointerup", lifted, { once: true });
    });
    const lifted = () => {
      if (this.pointerDown) mark();
      this.pointerDown = false;
    };
    this.element.addEventListener(
      "load",
      () => {
        if (this.follow) this.scrollToEnd();
        else if (this.anchor) this.restore();
      },
      true,
    );
    this.element.addEventListener(
      "toggle",
      (event) => {
        if (this.reopened.delete(event.target!)) this.restore();
        else if ((event.target as HTMLElement).closest(".ag-turn")) this.settle();
      },
      true,
    );
    this.element.addEventListener("scroll", () => {
      if (this.updating || !this.visible()) return;
      if (this.wasReset()) {
        this.restore(true);
        return;
      }
      this.allowTop = false;
      if (this.userScrolling()) {
        this.anchor = null;
        if (this.below.size && this.gap() < this.element.clientHeight * 1.5) this.showLater();
        const gap = this.gap();
        this.setFollow(gap < 40 && !this.below.size);
        this.savedTop = this.element.scrollTop;
        if (this.from > 0 && this.element.scrollTop < this.element.clientHeight * 1.5) this.showEarlier();
        if (this.from <= MORE_ITEMS && this.element.scrollTop < this.element.clientHeight * 4) this.onNearTop();
        this.place = this.follow ? null : this.topPlace();
        return;
      }
      if (this.gap() < 40 && !this.below.size && !this.anchor) {
        this.setFollow(true);
        this.savedTop = this.element.scrollTop;
        return;
      }
      this.restore();
    });
  }

  private gap(): number {
    return this.element.scrollHeight - this.element.scrollTop - this.element.clientHeight;
  }

  private receive(img: HTMLImageElement): void {
    this.coming.unobserve(img);
    const url = img.dataset.own;
    if (!url || !img.classList.contains("coming")) return;
    void this.context()
      .loadPicture?.(url)
      .then(
        (loaded) => {
          img.addEventListener("load", () => {
            const { naturalWidth, naturalHeight } = img;
            const later = laterAsk(url)!;
            if (later.width && later.height && Math.abs(naturalWidth / naturalHeight - later.width / later.height) > 0.02) img.classList.remove("sized");
          }, { once: true });
          img.src = loaded;
          img.classList.remove("coming");
        },
        () => img.replaceWith(el("div", "ag-result muted", tr("chat.couldnt_load_the_image"))),
      );
  }

  private visible(): boolean {
    return this.element.isConnected && this.element.clientHeight > 0;
  }

  private putAway(): boolean {
    return this.element.closest("#holder") !== null;
  }

  private wasReset(): boolean {
    return this.element.scrollTop === 0 && this.savedTop > this.element.clientHeight && !this.allowTop && !this.pointerDown;
  }

  onFollowChange: (follow: boolean) => void = () => {};
  onCopy: (text: string) => void = () => {};
  onReply: (text: string) => void = () => {};
  onReuse: (text: string) => void = () => {};
  onEdit: (uuid: string, text: string) => Promise<boolean> = () => Promise.resolve(false);
  onEditClose: () => void = () => {};
  onRender: () => void = () => {};
  onNearTop: () => void = () => {};

  get following(): boolean {
    return this.follow;
  }

  private setFollow(value: boolean): void {
    if (this.follow === value) return;
    this.follow = value;
    this.onFollowChange(value);
  }

  private userScrolling(): boolean {
    return this.pointerDown || Date.now() - this.userScrollAt < 1000;
  }

  saveScroll(): ScrollAnchor | null {
    if (this.follow) return null;
    if (this.anchor) return this.anchor;
    return (this.visible() ? this.topPlace() : this.place) ?? { top: this.savedTop, key: null, offset: 0 };
  }

  private firstBelow(line: number): number {
    const nodes = this.element.children as HTMLCollectionOf<HTMLElement>;
    let low = 0;
    let high = nodes.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (nodes[middle]!.offsetTop + nodes[middle]!.offsetHeight <= line) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  private topPlace(): ScrollAnchor | null {
    const nodes = this.element.children as HTMLCollectionOf<HTMLElement>;
    const top = this.element.scrollTop;
    for (let at = this.firstBelow(top); at < nodes.length; at += 1) {
      const item = this.itemOf.get(nodes[at]!);
      const key = item && anchorKey(item);
      if (key) return { top, key, offset: nodes[at]!.offsetTop - top };
    }
    return null;
  }

  savedOpen(): string[] {
    const open = new Set(this.reopen);
    if (this.context().expanded) return [...open];
    for (const item of this.transcript.items) {
      const key = anchorKey(item);
      const node = this.nodes.get(item)?.node;
      if (key && (openedMessages.has(item) || (node instanceof HTMLDetailsElement && node.open))) open.add(key);
    }
    for (const [key, box] of this.turns) if ((box as HTMLDetailsElement).open) open.add(`turn ${key}`);
    return [...open];
  }

  restoreOpen(keys: string[]): void {
    this.reopen = new Set(keys);
  }

  private openAgain(box: HTMLElement, key: string | null): void {
    if (!key || !(box instanceof HTMLDetailsElement) || !this.reopen.delete(key) || box.open) return;
    this.reopened.add(box);
    box.open = true;
  }

  restoreScroll(anchor: ScrollAnchor | null): void {
    this.anchor = anchor;
    if (!anchor) {
      this.scrollToEnd();
      return;
    }
    this.savedTop = anchor.top;
    this.setFollow(false);
    const held = anchor.key ? this.shown().find((item) => anchorKey(item) === anchor.key) : null;
    if (held) this.reveal(held);
    this.restore(true);
  }

  private reveal(item: Item): void {
    const items = this.shown();
    const at = items.indexOf(item);
    if (at < 0 || (at >= this.from && !this.below.has(item))) return;
    if (at >= this.from) {
      this.until = null;
      this.below.clear();
    }
    this.setFollow(false);
    this.showFrom(items[Math.max(0, at - LEAD_ITEMS)]!);
  }

  private showFrom(item: Item): void {
    const items = this.shown();
    const most = items[items.indexOf(item) + MOST_ITEMS];
    if (most && !this.follow && !this.below.has(most)) this.until = most;
    this.drawWindow(item);
  }

  private drawWindow(item: Item): void {
    this.first = item;
    this.updating = true;
    try {
      this.render(false, false, true);
    } finally {
      this.updating = false;
    }
  }

  private rest(): void {
    if (!this.putAway() || !this.follow || window.getSelection()?.isCollapsed === false) return;
    const items = this.shown();
    const start = items[Math.max(this.from, items.length - RESTED_ITEMS)];
    if (start) this.showFrom(start);
  }

  fillScreen(): void {
    const short = () => this.element.scrollHeight < this.element.clientHeight * 2;
    while (this.from > 0 && short()) this.showFrom(this.shown()[Math.max(0, this.from - MORE_ITEMS)]!);
    if (short()) this.onNearTop();
  }

  private showEarlier(): void {
    const items = this.shown();
    const top = items[this.from];
    const node = top && this.nodeOf(top);
    if (!node) return;
    const offset = node.offsetTop - this.element.scrollTop;
    this.showFrom(items[Math.max(0, this.from - MORE_ITEMS)]!);
    this.element.scrollTop = node.offsetTop - offset;
    this.savedTop = this.element.scrollTop;
  }

  private showLater(): void {
    const items = this.shown();
    this.until = items[items.indexOf(this.until!) + MORE_ITEMS] ?? null;
    const first = items[this.from];
    if (first) this.drawWindow(first);
  }

  private anchoredTop(anchor: ScrollAnchor): number {
    const held = anchor.key ? this.shown().find((item) => anchorKey(item) === anchor.key) : undefined;
    const node = held && this.nodeOf(held);
    return node ? Math.max(0, node.offsetTop - anchor.offset) : anchor.top;
  }

  savedFolds(): [string, boolean][] {
    return [...toolFolds].filter(([id]) => this.foldable(id));
  }

  restore(force = false): void {
    if (!this.visible()) return;
    if (this.anchor && !this.follow) this.savedTop = this.anchoredTop(this.anchor);
    if (this.follow) this.scrollToEnd();
    else if ((force || this.wasReset() || !this.userScrolling()) && Math.abs(this.element.scrollTop - this.savedTop) > 1) {
      this.updating = true;
      this.element.scrollTop = this.savedTop;
      this.updating = false;
    }
  }

  private markForkPoint(item: Item, node: HTMLElement): void {
    if ((item.kind !== "user" && item.kind !== "text") || !item.uuid) return;
    if (item.kind === "text" ? item.streaming : /^\[Request interrupted by user/.test(item.text)) return;
    node.dataset.forkUuid = item.uuid;
    const actions = el("div", "ag-msg-actions");
    if (item.kind === "text") {
      const reply = el("button", "ag-reply-to");
      reply.type = "button";
      reply.title = tr("chat.reply_only_to_the_selection_if");
      reply.setAttribute("aria-label", tr("chat.reply_2"));
      reply.appendChild(icon("reply"));
      on(reply, "mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      on(reply, "click", () => {
        const selection = window.getSelection();
        const inside = selection && !selection.isCollapsed && reply.closest(".ag-text")?.contains(selection.anchorNode) && reply.closest(".ag-text")?.contains(selection.focusNode);
        this.onReply(inside ? selection.toString() : item.text);
        if (inside) selection.removeAllRanges();
      });
      actions.appendChild(reply);
    }
    if (item.kind === "user") {
      if (this.context().edits !== false && !this.context().skipsEdit?.(item.text)) {
        const edit = el("button", "ag-edit-open");
        edit.type = "button";
        edit.title = tr("chat.edit_and_resend");
        edit.setAttribute("aria-label", edit.title);
        edit.appendChild(icon("pencil"));
        on(edit, "click", () => this.openEditor(item));
        actions.appendChild(edit);
      }
      const reuse = el("button", "ag-reuse");
      reuse.type = "button";
      reuse.title = tr("chat.copy_to_the_input_box");
      reuse.setAttribute("aria-label", reuse.title);
      reuse.appendChild(icon("down"));
      on(reuse, "click", () => this.onReuse(item.text));
      actions.appendChild(reuse);
    }
    for (const [name, className, label] of [["copy", "ag-copy-text", tr("chat.copy_text")], ["branch", "ag-fork-point", tr("chat.duplicate_the_session_from_here")]] as const) {
      if (name === "branch" && this.context().forks === false) continue;
      const button = el("button", className);
      button.type = "button";
      button.title = label;
      button.setAttribute("aria-label", label);
      button.appendChild(icon(name));
      actions.appendChild(button);
    }
    on(actions.querySelector(".ag-copy-text")!, "click", () => this.onCopy(item.text));
    node.appendChild(actions);
  }

  get editing(): boolean {
    return !!this.editor?.box.contains(document.activeElement);
  }

  private openEditor(item: UserItem): void {
    const uuid = item.uuid!;
    this.closeEditor();
    const { quote, text } = splitQuote(item.text);
    const box = el("div", "ag-edit");
    box.dataset.own = uuid;
    const field = el("textarea", "ag-edit-input");
    field.value = text;
    field.setAttribute("aria-label", tr("chat.edit_sent_message"));
    const buttons = el("div", "ag-edit-buttons");
    const cancel = el("button", "ag-edit-cancel", tr("chat.cancel"));
    const send = el("button", "ag-edit-send", tr("chat.send"));
    cancel.type = send.type = "button";
    buttons.append(cancel, send);
    box.append(field, buttons);
    const close = () => {
      this.closeEditor();
      this.onEditClose();
    };
    const submit = async () => {
      const said = field.value.trim();
      if (field.disabled || (!said && !item.images)) return;
      field.disabled = cancel.disabled = send.disabled = true;
      if (await this.onEdit(uuid, quote ? quoted(quote, said) : said)) return;
      field.disabled = cancel.disabled = send.disabled = false;
      field.focus();
    };
    cancel.addEventListener("click", close);
    send.addEventListener("click", () => void submit());
    box.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" && !field.disabled) {
        event.preventDefault();
        close();
      } else if (event.key === "Enter" && event.target === field && !event.shiftKey && !event.altKey && !event.ctrlKey) {
        event.preventDefault();
        if (!event.repeat) void submit();
      }
    });
    this.editor = { uuid, box };
    this.redrawEdited(uuid);
    this.keepInView(item);
    field.focus();
    field.setSelectionRange(text.length, text.length);
    box.scrollIntoView({ block: "nearest" });
  }

  closeEditor(): void {
    const uuid = this.editor?.uuid;
    this.editor = null;
    if (uuid) this.redrawEdited(uuid);
  }

  private redrawEdited(uuid: string): void {
    const item = this.transcript.items.find((each) => each.kind === "user" && each.uuid === uuid);
    if (!item) return;
    this.transcript.refresh(item);
    this.update();
  }

  private putEditor(node: HTMLElement, drawn: HTMLElement | undefined): void {
    const { box } = this.editor!;
    for (const part of node.querySelectorAll(":scope > .ag-user-text, :scope > .ag-user-more, :scope > .ag-file-chips, :scope > .ag-msg-actions")) part.remove();
    node.classList.add("editing");
    const quote = node.querySelector(":scope > .ag-quote");
    const placed = drawn?.contains(box) ? box.cloneNode(false) : box;
    if (quote) quote.after(placed);
    else node.prepend(placed);
  }

  private renderList(items: Item[], into: HTMLElement, ctx: RenderContext): void {
    for (const item of items) {
      const node = renderItem(item, ctx, (children, box) => this.renderList(children, box, ctx));
      node.dataset.rev = String(item.rev);
      node.dataset.itemId = item.id;
      into.appendChild(node);
    }
  }

  dispose(): void {
    document.removeEventListener("selectionchange", this.released);
    this.coming.disconnect();
    window.clearTimeout(this.resting);
  }

  update(full = false): void {
    const stick = this.follow;
    this.updating = true;
    try {
      this.render(full, stick);
    } finally {
      this.updating = false;
    }
  }

  refill(fill: () => void): void {
    const before = new Map<string, Item>();
    for (const item of this.nodes.keys()) {
      const key = anchorKey(item);
      if (key) before.set(key, item);
    }
    fill();
    const nodes: typeof this.nodes = new Map();
    for (const item of this.transcript.items) {
      const key = anchorKey(item);
      const old = key && before.get(key);
      if (!old) continue;
      before.delete(key);
      const { node, outer } = this.nodes.get(old)!;
      this.nodes.delete(old);
      nodes.set(item, { node, outer, rev: -1, time: null });
      this.itemOf.set(outer, item);
      if (openedMessages.has(old)) openedMessages.add(item);
      if (shortMessages.has(old)) shortMessages.add(item);
      for (const said of node.querySelectorAll(".ag-user-text")) if (messageOf.has(said)) messageOf.set(said, item);
    }
    for (const { outer } of this.nodes.values()) outer.remove();
    this.nodes = nodes;
    this.first = null;
    this.until = this.until && !this.follow ? (this.transcript.items[this.transcript.items.findLastIndex((item) => nodes.has(item)) + 1] ?? null) : null;
    this.update();
  }

  extendUp(): void {
    if (this.follow) {
      this.first = null;
      this.update();
      return;
    }
    const { anchor } = this;
    const place = this.visible() ? this.topPlace() : null;
    this.update();
    if (anchor && this.has(anchor)) return this.restoreScroll(anchor);
    this.anchor = null;
    this.showEarlier();
    if (!place) return;
    this.element.scrollTop = this.anchoredTop(place);
    this.savedTop = this.element.scrollTop;
  }

  has(anchor: ScrollAnchor): boolean {
    return !!anchor.key && this.shown().some((item) => anchorKey(item) === anchor.key);
  }

  private foldable(id: string): ToolItem | ShellItem | undefined {
    return this.transcript.tool(id) ?? this.transcript.items.find((item): item is ShellItem => item.kind === "shell" && foldKey(item) === id);
  }

  shown(): Item[] {
    return this.context().focus ? this.focusItems() : this.transcript.items;
  }

  nodeOf(item: Item): HTMLElement | undefined {
    const node = this.nodes.get(item)?.outer;
    return node?.parentNode === this.element ? node : undefined;
  }

  topOf(item: Item): number {
    return this.nodeOf(item)?.offsetTop ?? (this.below.has(item) ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY);
  }

  holds(item: Item): boolean {
    return !!this.anchor?.key && this.anchor.key === anchorKey(item);
  }

  passages(): Passage[] {
    const { cwd } = this.context();
    const out: Passage[] = [];
    const add = (item: Item, top: Item, at: number, folds: string[]) => {
      const own = item.kind === "tool" || item.kind === "shell" ? [...folds, foldKey(item)] : folds;
      out.push({ item, top, at, folds: own, text: item !== top || own.length ? () => innerText(item, cwd) : null });
      if (item.kind === "tool") for (const child of item.children) add(child, top, at, own);
    };
    this.shown().forEach((item, at) => add(item, item, at, []));
    return out;
  }

  rootOf({ item, top }: Passage): HTMLElement | null {
    const { node } = this.draw(top, this.drawing(this.context()));
    return item === top ? node : (node.querySelector<HTMLElement>(`[data-item-id="${item.id}"]`) ?? null);
  }

  moveToQuoted(asked: HTMLElement): HTMLElement | null {
    const items = this.shown();
    const at = items.findIndex((item) => this.nodeOf(item)?.contains(asked));
    const from = items[at];
    if (from?.kind !== "user") return null;
    const wanted = letters(splitQuote(from.text).quote ?? "").slice(0, 80);
    const source = items.slice(0, at).findLast((item) => item.kind === "text" && letters(item.text).includes(wanted));
    if (!wanted || !source) return null;
    this.moveTo(source);
    return this.nodeOf(source) ?? null;
  }

  moveTo(item: Item, top?: number): void {
    this.reveal(item);
    const node = this.nodeOf(item);
    if (!node) return;
    const goal = Math.max(0, top ?? node.offsetTop - JUMP_GAP);
    this.userScrollAt = 0;
    this.anchor = { top: goal, key: anchorKey(item), offset: node.offsetTop - goal };
    this.savedTop = goal;
    this.setFollow(false);
    this.restore(true);
  }

  moveToRange(item: Item, range: Range): void {
    this.reveal(item);
    const node = this.nodeOf(item);
    if (!node) return;
    const box = this.element.getBoundingClientRect();
    const rect = range.getBoundingClientRect();
    const seen = rect.top >= box.top + FIND_BAR && rect.bottom <= box.bottom - JUMP_GAP;
    this.moveTo(item, seen ? this.element.scrollTop : node.offsetTop + rect.top - node.getBoundingClientRect().top - box.height / 3);
  }

  keepInView(item: Item): void {
    this.reveal(item);
    const node = this.nodeOf(item);
    if (!node) return;
    const { scrollTop, clientHeight } = this.element;
    this.moveTo(item, node.offsetTop >= scrollTop && node.offsetTop < scrollTop + clientHeight ? scrollTop : undefined);
  }

  visibleRange(): [number, number] {
    const { scrollTop, clientHeight } = this.element;
    const items = this.shown();
    const from = items.findIndex((item) => {
      const node = this.nodeOf(item);
      return !!node && node.offsetTop + node.offsetHeight > scrollTop;
    });
    const to = items.findLastIndex((item) => (this.nodeOf(item)?.offsetTop ?? Infinity) < scrollTop + clientHeight);
    return [from, to];
  }

  near(): HTMLElement[] {
    const nodes = this.element.children as HTMLCollectionOf<HTMLElement>;
    const { scrollTop, clientHeight } = this.element;
    const out: HTMLElement[] = [];
    for (let at = this.firstBelow(scrollTop - clientHeight); at < nodes.length && nodes[at]!.offsetTop < scrollTop + 2 * clientHeight; at += 1) out.push(nodes[at]!);
    return out;
  }

  private setFold(id: string, folded: boolean | undefined): void {
    const tool = this.foldable(id);
    if (folded === undefined) toolFolds.delete(id);
    else toolFolds.set(id, folded);
    if (tool?.kind === "tool") this.transcript.refreshTool(id);
    else if (tool) this.transcript.refresh(tool);
  }

  unfold(ids: string[], keep = false): void {
    const closed = ids.filter((id) => toolFolds.get(id) ?? !this.context().expanded);
    if (!closed.length) return;
    for (const id of closed) {
      if (!keep) this.unfolded.set(id, toolFolds.get(id));
      this.setFold(id, false);
    }
    this.update();
  }

  refold(): boolean {
    if (!this.unfolded.size) return false;
    for (const [id, before] of this.unfolded) this.setFold(id, before);
    this.unfolded.clear();
    this.update();
    return true;
  }

  toggleTool(id: string): void {
    const tool = this.foldable(id);
    if (!tool) return;
    this.unfolded.delete(id);
    const byDefault = !this.context().expanded;
    const folded = !(toolFolds.get(id) ?? byDefault);
    if (folded && byDefault) toolFolds.delete(id);
    else toolFolds.set(id, folded);
    if (tool.kind === "tool") this.transcript.refreshTool(id);
    else this.transcript.refresh(tool);
    const top = this.element.scrollTop;
    this.updating = true;
    try {
      this.render(false, false);
      const start = folded ? (this.nodeOf(tool)?.offsetTop ?? top) : top;
      this.element.scrollTop = Math.min(top, Math.max(0, start < top ? start - JUMP_GAP : top));
    } finally {
      this.updating = false;
    }
    this.settle();
  }

  private drawing(base: ReturnType<typeof this.context>): RenderContext {
    return { ...base, transcript: this.transcript, copy: (text) => this.onCopy(text) };
  }

  private settle(): void {
    this.anchor = null;
    this.savedTop = this.element.scrollTop;
    this.setFollow(this.gap() < 40 && !this.below.size);
    this.place = this.follow ? null : this.topPlace();
  }

  openMessage(item: Item, opened: boolean): void {
    if (opened === openedMessages.has(item)) return;
    if (opened) openedMessages.add(item);
    else openedMessages.delete(item);
    this.transcript.refresh(item);
    const top = this.element.scrollTop;
    this.updating = true;
    try {
      this.render(false, false);
      const start = this.nodeOf(item)?.offsetTop ?? top;
      this.element.scrollTop = opened ? top : Math.min(top, Math.max(0, start - JUMP_GAP));
    } finally {
      this.updating = false;
    }
    this.settle();
  }

  toggleMessage(node: Node): void {
    const item = this.shown().find((each) => this.nodeOf(each)?.contains(node));
    if (item) this.openMessage(item, !openedMessages.has(item));
  }

  private draw(item: Item, ctx: RenderContext): Drawn {
    const before = this.nodes.get(item);
    const rev = before?.rev;
    const drawn = this.drawNode(item, ctx);
    if (drawn !== before || drawn.rev !== rev) this.dress(item, drawn, ctx);
    return drawn;
  }

  private dress(item: Item, drawn: Drawn, ctx: RenderContext): void {
    const outer = this.dressed(item, drawn.node, ctx);
    if (outer === drawn.outer) return;
    if (drawn.outer.parentNode === this.element) drawn.outer.replaceWith(outer);
    drawn.outer = outer;
    this.itemOf.set(outer, item);
  }

  redress(): void {
    const ctx = this.drawing(this.context());
    for (const [item, drawn] of this.nodes) {
      const top = drawn.outer.parentNode === this.element ? drawn.outer.nextSibling : undefined;
      const outer = this.dressed(item, drawn.node, ctx);
      drawn.outer = outer;
      this.itemOf.set(outer, item);
      if (top !== undefined && outer.parentNode !== this.element) this.element.insertBefore(outer, top);
    }
    this.restore();
  }

  private drawNode(item: Item, ctx: RenderContext): Drawn {
    const entry = this.nodes.get(item);
    if (entry?.rev === item.rev) return entry;
    if (entry && item.kind === "text" && item.streaming && !intercepting("message.show") && this.writeOn(item, entry.node, ctx)) {
      entry.rev = item.rev;
      return entry;
    }
    this.written.delete(item);
    const key = anchorKey(item);
    if (item.kind === "user" && key && this.reopen.delete(key)) openedMessages.add(item);
    const node = renderItem(item, ctx, (children, box) => this.renderList(children, box, ctx));
    this.markForkPoint(item, node);
    if (item.kind === "user" && this.editor && item.uuid === this.editor.uuid) this.putEditor(node, entry?.node);
    const made = entry ? morph(entry.node, node) : node;
    const drawn: Drawn = { node: made, outer: entry && entry.outer !== entry.node ? entry.outer : made, rev: item.rev, time: null };
    for (const img of drawn.node.querySelectorAll("img.coming")) this.coming.observe(img);
    this.openAgain(drawn.node, key);
    this.nodes.set(item, drawn);
    this.itemOf.set(drawn.outer, item);
    return drawn;
  }

  private writeOn(item: TextItem, node: HTMLElement, ctx: RenderContext): boolean {
    const md = node.querySelector<HTMLElement>(":scope > .ag-md");
    if (!md || !node.classList.contains("streaming")) return false;
    const done = this.written.get(item) ?? { length: 0, nodes: 0 };
    if (done.code?.goesOn(item.text.slice(done.length))) {
      done.code.write(item.text.slice(done.length));
      return true;
    }
    const length = settledLength(item.text, done.length);
    const kept = [...md.childNodes].slice(0, done.nodes);
    const settled = length > done.length ? written(item.text.slice(done.length, length), ctx) : [];
    const rest = item.text.slice(length);
    const fence = openFence(rest);
    patch(md, [...kept, ...settled, ...written(rest, ctx)]);
    const code = fence && md.lastElementChild?.querySelector<HTMLElement>("code");
    this.written.set(item, { length, nodes: kept.length + settled.length, ...(code ? { code: new OpenCode(code, fence, rest, ctx.copy) } : {}) });
    return true;
  }

  private onlyWriting(changed: Set<Item>): boolean {
    for (const item of changed) {
      if (this.below.has(item)) continue;
      if (!this.nodes.has(item)) return false;
      if (!((item.kind === "text" || item.kind === "thinking") && item.streaming) && !(item.kind === "tool" && !item.result && !item.denied)) return false;
    }
    return true;
  }

  private startOf(items: Item[], stick: boolean): number {
    const at = this.first ? items.indexOf(this.first) : -1;
    const last = Math.max(0, items.length - LAST_ITEMS);
    if (at >= 0) return stick && at < last - LAST_ITEMS && window.getSelection()?.isCollapsed !== false ? last : at;
    const seen = this.follow ? -1 : items.findIndex((item) => this.nodeOf(item));
    return seen >= 0 ? Math.min(seen, last) : last;
  }

  private render(full: boolean, stick: boolean, moved = false): void {
    const { items: changed, structure } = this.transcript.takeChanged();
    const base = this.context();
    const ctx = this.drawing(base);
    const same = !full && !moved && !structure && !this.held && base.expanded === this.renderedExpanded && base.focus === this.renderedFocus && base.working === this.renderedWorking;
    if (same && changed.size > 0 && this.onlyWriting(changed)) {
      for (const item of changed) {
        if (this.below.has(item)) continue;
        const entry = this.nodes.get(item)!;
        if (holdsSelection(entry.node)) this.held = true;
        else this.draw(item, ctx);
      }
      if (stick) this.scrollToEnd();
      else this.restore();
      this.onRender();
      return;
    }
    const items = base.focus ? this.focusItems() : this.transcript.items;
    if (stick) this.until = null;
    const from = this.startOf(items, stick);
    const to = this.until ? items.indexOf(this.until, from + 1) : -1;
    if (to < 0) this.until = null;
    if (full || base.expanded !== this.renderedExpanded || base.focus !== this.renderedFocus) {
      this.nodes.clear();
      this.days.clear();
      this.turns.clear();
      this.element.replaceChildren();
      this.renderedExpanded = base.expanded;
      this.renderedFocus = base.focus;
    } else if (!structure && changed.size === 0 && !this.held && !moved && base.working === this.renderedWorking) {
      return;
    }
    this.renderedWorking = base.working;
    this.from = from;
    this.first = items[from] ?? null;
    this.below = new Set(this.until ? items.slice(to) : []);
    this.held = false;
    const keep = new Set<Item>();
    const keepDays = new Set<string>();
    let previous: HTMLElement | null = null;
    const placeNext = (node: HTMLElement) => {
      const next: ChildNode | null = previous ? previous.nextSibling : this.element.firstChild;
      if (next !== node) this.element.insertBefore(node, next);
      previous = node;
    };
    const marks = timeMarks(items);
    const turns = turnChanges(this.transcript.items, base.focus, base.working);
    const keepTurns = new Set<string>();
    for (const item of items.slice(from, this.until ? to : undefined)) {
      keep.add(item);
      let entry = this.nodes.get(item);
      if (entry && entry.rev !== item.rev && holdsSelection(entry.node)) this.held = true;
      else entry = this.draw(item, ctx);
      const mark = marks.get(item);
      const time = mark?.time ?? null;
      if (entry.time !== time) {
        setTime(entry.node, time);
        entry.time = time;
      }
      if (mark?.day) {
        const day = this.days.get(mark.day) ?? el("div", "ag-day");
        day.dataset.text = mark.day;
        day.setAttribute("aria-label", mark.day);
        this.days.set(mark.day, day);
        keepDays.add(mark.day);
        placeNext(day);
      }
      placeNext(entry.outer);
      const turn = turns.get(item);
      if (!turn) continue;
      const box = this.turns.get(turn.key) ?? renderTurnChanges(turn, base.cwd);
      this.openAgain(box, `turn ${turn.key}`);
      this.turns.set(turn.key, box);
      keepTurns.add(turn.key);
      placeNext(box);
    }
    for (const [key, box] of this.turns) {
      if (keepTurns.has(key)) continue;
      box.remove();
      this.turns.delete(key);
    }
    for (const [name, day] of this.days) {
      if (keepDays.has(name)) continue;
      day.remove();
      this.days.delete(name);
    }
    for (const [item, entry] of this.nodes) {
      if (!keep.has(item)) {
        const key = anchorKey(item);
        if (key && !base.expanded && entry.node instanceof HTMLDetailsElement && entry.node.open) this.reopen.add(key);
        entry.outer.remove();
        this.nodes.delete(item);
      }
    }
    if (stick) this.scrollToEnd();
    else this.restore();
    this.onRender();
  }

  private focusSummaries = new Map<string, { kind: "system"; id: string; rev: number; uuid: null; level: "info"; text: string }>();

  private focusItems(): Item[] {
    const out: Item[] = [];
    let turn: Item[] = [];
    const flush = () => {
      if (!turn.length) return;
      const tools = turn.filter((i) => i.kind === "tool").length;
      const lastText = [...turn].reverse().find((i) => i.kind === "text");
      const first = turn[0]!;
      if (tools) {
        const key = `focus-${first.id}`;
        const text = tr("chat.tool_use_3", { tools });
        let summary = this.focusSummaries.get(key);
        if (!summary || summary.text !== text) {
          summary = { kind: "system", id: key, rev: (summary?.rev ?? 0) + 1, uuid: null, level: "info", text };
          this.focusSummaries.set(key, summary);
        }
        out.push(summary);
      }
      if (lastText) out.push(lastText);
      const stop = turn.findLast((i) => i.kind === "limit" || (i.kind === "system" && i.stop));
      if (stop) out.push(stop);
      turn = [];
    };
    for (const item of this.transcript.items) {
      if (item.kind === "user" || item.kind === "incoming") {
        flush();
        out.push(item);
      } else turn.push(item);
    }
    flush();
    return out;
  }

  scrollToEnd(): void {
    this.anchor = null;
    if (this.until) {
      this.until = null;
      this.first = null;
      this.follow = true;
      this.updating = true;
      try {
        this.render(false, true, true);
      } finally {
        this.updating = false;
      }
      this.onFollowChange(true);
      return;
    }
    this.element.scrollTop = this.element.scrollHeight;
    this.setFollow(true);
    this.savedTop = this.element.scrollTop;
  }

  scrollToTop(): void {
    this.anchor = null;
    const start = this.shown()[0];
    if (start && this.from > 0) this.showFrom(start);
    this.userScrollAt = Date.now();
    this.allowTop = true;
    this.element.scrollTop = 0;
  }

  scrollBy(pages: number): void {
    this.anchor = null;
    this.userScrollAt = Date.now();
    this.element.scrollTop += pages * this.element.clientHeight * 0.9;
  }
}
