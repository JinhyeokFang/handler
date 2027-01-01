import { formatDate, tr } from "@handler/shared/i18n";
import type { Item, ShellItem, ToolItem } from "@handler/shared/talk/transcript";
import { lastPart } from "@handler/shared/talk/home";
import { relativePath, toolDisplayName } from "@handler/shared/talk/names";
import { areHunks, changedFiles, fileChanges, givenEdits, type FileChange } from "@handler/shared/talk/request";
import type { Frame } from "../pictures/album.js";
import { tidy, wrap, wrapText, type Line } from "../lines.js";
import { onBackground, type Color } from "../style.js";
import type { Theme } from "../theme.js";
import { codeLines, markdownLines, oneLine } from "./markdown.js";

type Json = Record<string, any>;

const BODY_LINES = 60;
const INNER_ITEMS = 12;
const EXTENSIONS: Record<string, string> = { ts: "ts", js: "js", mjs: "js", py: "python", rs: "rust", go: "go", sh: "sh", json: "json", sql: "sql" };

export function toolGist(name: string, input: Json, cwd: string | null): string {
  switch (name) {
    case "Bash":
      return oneLine(String(input.description ?? "")) || oneLine(String(input.command ?? "").trim().split("\n")[0] ?? "");
    case "Read":
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return changedFiles(fileChanges(name, input), cwd) || relativePath(String(input.file_path ?? input.notebook_path ?? ""), cwd);
    case "Grep":
    case "Glob":
      return `${input.pattern ?? ""}${input.path ? ` · ${relativePath(String(input.path), cwd)}` : ""}`;
    case "Task":
    case "Agent":
      return String(input.description ?? "");
    case "TaskCreate":
      return String(input.subject ?? "");
    case "TaskUpdate":
      return `#${input.taskId ?? ""}${input.status ? ` → ${input.status}` : ""}${input.subject ? ` ${input.subject}` : ""}`;
    case "TodoWrite":
      return (Array.isArray(input.todos) ? input.todos : []).filter((todo: Json) => todo.status === "in_progress").map((todo: Json) => String(todo.content)).join(", ");
    case "AskUserQuestion":
      return (Array.isArray(input.questions) ? input.questions : []).map((each: Json) => String(each.question ?? "")).join(" · ");
    case "Plan":
    case "ExitPlanMode":
      return "";
    default: {
      const known = ["url", "query", "skill", "command", "description", "prompt", "path", "file_path"].map((key) => input[key]).find((value) => typeof value === "string" && value);
      return oneLine(known ? String(known) : Object.entries(input).map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`).join(", "));
    }
  }
}

type Hunk = FileChange["hunks"][number];

export function changeLines(changes: FileChange[], cwd: string | null, width: number, theme: Theme): Line[] {
  return changes.flatMap(({ path, hunks }) => [...wrapText(relativePath(path, cwd), width, theme.accent), ...diffLines(hunks, width, theme)]);
}

function editHunks(name: string, input: Json, structured: Json | null): Hunk[] | null {
  if (!["Edit", "MultiEdit", "Write"].includes(name)) return null;
  if (areHunks(structured?.structuredPatch) && structured.structuredPatch.length > 0) return structured.structuredPatch;
  const changes = fileChanges(name, input);
  return changes.length > 0 ? changes.flatMap(({ hunks }) => hunks) : givenEdits(name, input);
}

export function diffLines(hunks: Hunk[], width: number, theme: Theme): Line[] {
  return hunks.flatMap((hunk, index) => [
    ...(index > 0 ? [[{ text: "⋯", style: theme.dim }]] : []),
    ...hunk.lines.flatMap((line) => wrapText(line, width, line.startsWith("+") ? theme.on("green") : line.startsWith("-") ? theme.on("red") : theme.soft, 1)),
  ]);
}

export interface Drawn {
  lines: Line[];
  folds: Map<number, string>;
  bg: Color | null;
  pictures?: { line: number; indent: number; frame: Frame }[];
}

export interface ItemView {
  width: number;
  cwd: string | null;
  theme: Theme;
  open(id: string): boolean;
  asked(toolUseId: string): boolean;
  shellRuns(command: string): boolean;
  spin: string;
  beside?(tool: ToolItem): boolean;
  frame?(url: string, indent: number): Frame | null;
}

type State = "running" | "done" | "error" | "rejected" | "asked";

function rejection(tool: ToolItem): string | null {
  const text = tool.result?.isError ? tool.result.text : "";
  return text.startsWith("The user doesn't want to proceed with this tool use.") ? (/The user said:\s*([\s\S]*)$/.exec(text)?.[1]?.trim() ?? "") : null;
}

function stateOf(tool: ToolItem, view: ItemView): State {
  if (rejection(tool) !== null) return "rejected";
  if (tool.denied || tool.result?.isError) return "error";
  if (tool.result) return "done";
  return view.asked(tool.id) || tool.children.some((child) => child.kind === "tool" && stateOf(child, view) === "asked") ? "asked" : "running";
}

function mark(state: State, view: ItemView): { text: string; style: number } {
  const { theme } = view;
  switch (state) {
    case "running":
      return { text: `${view.spin} `, style: theme.on("yellow") };
    case "done":
      return { text: "✓ ", style: theme.on("green") };
    case "asked":
      return { text: "? ", style: theme.on("red") };
    default:
      return { text: "✕ ", style: theme.on(state === "error" ? "red" : "overlay1") };
  }
}

function note(tool: ToolItem, state: State): string {
  if (state === "asked") return tr("chat.waiting_for_an_answer");
  if (state === "rejected") return tr("chat.denied_3");
  if (tool.result?.images) return tr("chat.image_3", { images: tool.result.images });
  if (state === "error") return tr("chat.failed");
  if (["Edit", "MultiEdit", "Write"].includes(tool.name) && tool.result) {
    const lines = (editHunks(tool.name, tool.input, tool.result.structured) ?? []).flatMap((hunk) => hunk.lines);
    return `+${lines.filter((line) => line.startsWith("+")).length} −${lines.filter((line) => line.startsWith("-")).length}`;
  }
  const uses = tool.task?.toolUses ?? tool.children.filter((child) => child.kind === "tool").length;
  if (uses) return tr("chat.tool_use_2", { uses });
  return tool.progressSeconds && !tool.result ? `${Math.round(tool.progressSeconds)}s` : "";
}

function long(lines: Line[], view: ItemView): Line[] {
  if (lines.length <= BODY_LINES) return lines;
  return [...lines.slice(0, BODY_LINES), [{ text: tr("tui.more_lines", { count: lines.length - BODY_LINES }), style: view.theme.faint }]];
}

function toolBody(tool: ToolItem, view: ItemView): Line[] {
  const { theme, width } = view;
  const { input, result } = tool;
  const out: Line[] = [];
  if (tool.name === "Bash" && input.command) out.push(...codeLines(String(input.command), "sh", width, theme));
  if (tool.denied) return [...out, ...wrapText(tool.denied, width, theme.on("red"))];
  const said = rejection(tool);
  if (said !== null) return [...out, ...wrapText(said ? tr("chat.denied", { rejection: said }) : tr("chat.denied_2"), width, theme.faint)];
  const hunks = result?.isError ? null : editHunks(tool.name, input, result?.structured ?? null);
  const changes = result?.isError || result?.structured?.structuredPatch?.length ? [] : fileChanges(tool.name, input);
  if (changes.length > 1) return [...out, ...long(changeLines(changes, view.cwd, width, theme), view)];
  if (hunks) return [...out, ...long(diffLines(hunks, width, theme), view)];
  if (tool.name === "TodoWrite" && Array.isArray(input.todos)) {
    return input.todos.flatMap((todo: Json) => wrap([{ text: todo.status === "completed" ? "☑ " : todo.status === "in_progress" ? "▸ " : "☐ ", style: theme.accent }, { text: String(todo.content), style: theme.text }], width, 2));
  }
  if (tool.children.length > 0) {
    const shown = tool.children.slice(-INNER_ITEMS);
    if (shown.length < tool.children.length) out.push([{ text: tr("tui.more_before", { count: tool.children.length - shown.length }), style: theme.faint }]);
    for (const child of shown) out.push(...itemLines(child, { ...view, width: width - 2, open: () => false }).lines.map((line) => [{ text: "  ", style: 0 }, ...line]));
  }
  if (!result) return out;
  if (["Task", "Agent"].includes(tool.name)) return [...out, ...long(markdownLines(result.text, width, theme), view)];
  const file = tool.name === "Read" ? result.structured?.file : null;
  const shell = tool.name === "Bash" ? [result.structured?.stdout, result.structured?.stderr].filter(Boolean).join("\n") : "";
  const text = String(file?.content ?? (shell || result.text));
  if (result.images) out.push([{ text: `▣ ${tr("chat.image_3", { images: result.images })}`, style: theme.faint }]);
  if (!text.trim()) return result.images ? out : [...out, [{ text: tr("chat.no_output"), style: theme.faint }]];
  const kind = file ? (EXTENSIONS[String(input.file_path ?? "").split(".").pop() ?? ""] ?? "") : "";
  return [...out, ...long(kind ? codeLines(text, kind, width, theme) : wrapText(text.trimEnd(), width, result.isError ? theme.on("red") : theme.soft), view)];
}

function shellLines(item: ShellItem, view: ItemView): Drawn {
  const { theme, width } = view;
  const running = !item.done && view.shellRuns(item.command);
  const lines = wrap([{ text: running ? `${view.spin} ` : "! ", style: theme.on("peach") }, { text: oneLine(item.command, 400), style: theme.text }], width, 2);
  const out = [item.stdout, item.stderr].filter(Boolean).join("\n").trimEnd();
  return { lines: [...lines, ...long(wrapText(out, width - 2, item.stderr && !item.stdout ? theme.on("red") : theme.soft), view).map((line) => [{ text: "  ", style: 0 }, ...line])], folds: new Map(), bg: null };
}

export function timeText(timestamp: string | null | undefined): string {
  if (!timestamp) return "";
  const at = new Date(timestamp);
  const today = at.toDateString() === new Date().toDateString();
  return formatDate(at, { ...(today ? {} : { month: "numeric", day: "numeric" }), hour: "numeric", minute: "2-digit" });
}

function framed(drawn: Drawn, view: ItemView, urls: string[], indent: number, after = drawn.lines.length): Drawn {
  const pictures: NonNullable<Drawn["pictures"]> = [];
  const lines = drawn.lines.slice(0, after);
  for (const url of urls) {
    const frame = view.frame?.(url, indent);
    if (!frame) continue;
    pictures.push({ line: lines.length, indent, frame });
    for (let row = 0; row < frame.rows; row += 1) lines.push([]);
  }
  return pictures.length === 0 ? drawn : { ...drawn, lines: [...lines, ...drawn.lines.slice(after)], pictures };
}

export function itemLines(item: Item, view: ItemView): Drawn {
  const { theme, width } = view;
  const plain = (lines: Line[], bg: Color | null = null): Drawn => ({ lines, folds: new Map(), bg });
  switch (item.kind) {
    case "user": {
      if (/^\[Request interrupted by user/.test(item.text)) return plain(wrap([{ text: "□ ", style: theme.faint }, { text: tr(item.text.includes("tool use") ? "chat.stopped_tell_claude_what_to_do" : "chat.stopped"), style: theme.faint }], width, 2));
      const bg = theme.color("surface0");
      const lines = wrapText(item.text || " ", width - 2, theme.text).map((line, y) => [{ text: y === 0 ? "› " : "  ", style: theme.on("accent") }, ...line]);
      if (item.images) lines.push([{ text: `  ▣ ${tr("chat.image_3", { images: item.images })}`, style: theme.faint }]);
      const before = lines.length;
      const time = timeText(item.timestamp);
      if (time) lines.push([{ text: `  ${time}`, style: theme.faint }]);
      return framed(plain(lines, bg), view, item.imageUrls, 2, before);
    }
    case "text":
      return plain(item.text.trim() ? markdownLines(item.text, width, theme) : []);
    case "thinking": {
      const open = view.open(item.id);
      const head: Line = [{ text: item.streaming ? `${view.spin} ` : "✻ ", style: theme.faint }, { text: tr(item.streaming ? "tui.thinking" : "tui.thoughts"), style: theme.faint }];
      return { lines: item.text ? [head, ...(open ? wrapText(item.text.trim(), width - 2, theme.faint).map((line) => [{ text: "  ", style: 0 }, ...line]) : [])] : item.streaming ? [head] : [], folds: new Map([[0, item.id]]), bg: null };
    }
    case "tool": {
      const state = stateOf(item, view);
      const right = note(item, state);
      const name = toolDisplayName(item.name);
      const gist = tidy(toolGist(item.name, item.input, view.cwd));
      const room = Math.max(6, width - 2 - name.length - 1 - (right ? right.length * 2 + 2 : 0));
      const head: Line = [mark(state, view), { text: name, style: theme.soft }, { text: ` ${oneLine(gist, room)}`, style: theme.faint }, ...(right ? [{ text: `  ${right}`, style: state === "error" || state === "asked" ? theme.on("red") : theme.faint }] : [])];
      const body = view.open(item.id) ? toolBody(item, { ...view, width: width - 2 }).map((line) => [{ text: "  ", style: 0 }, ...line]) : [];
      return framed({ lines: [head, ...body], folds: new Map([[0, item.id]]), bg: null }, view, view.beside?.(item) ? [] : (item.result?.imageUrls ?? []), 2);
    }
    case "shell":
      return shellLines(item, view);
    case "system": {
      const color = item.level === "error" ? "red" : item.level === "warning" ? "yellow" : "overlay1";
      return plain(wrap([{ text: item.level === "error" ? "✕ " : "· ", style: theme.on(color) }, { text: tidy(item.text.replace(/\n+/g, " ")), style: theme.on(color) }], width, 2));
    }
    case "limit":
      return plain(wrap([{ text: "◔ ", style: theme.on("peach") }, { text: item.text, style: theme.on("peach") }], width, 2));
    case "local":
      return plain(wrapText(item.text.trim(), width, theme.soft));
    case "compact":
      return plain([[{ text: `── ${item.text} ──`, style: theme.faint }]]);
    case "image":
      return framed(plain([[{ text: `▣ ${(item.path ? lastPart(item.path) : null) ?? item.caption ?? tr("chat.image_3", { images: 1 })}`, style: theme.on("teal") }]]), view, item.url || item.uuid ? [item.url || `picture:${item.uuid}`] : [], 2);
    case "incoming": {
      const open = view.open(item.id);
      const head = wrap([{ text: "↘ ", style: theme.on(item.failed ? "red" : "teal") }, { text: item.label, style: theme.on(item.failed ? "red" : "teal") }, { text: ` ${oneLine(item.line, Math.max(8, width - item.label.length * 2 - 4))}`, style: theme.faint }], width, 2);
      return { lines: [...head, ...(open ? long(markdownLines(item.body, width - 2, theme), view).map((line) => [{ text: "  ", style: 0 }, ...line]) : [])], folds: new Map([[0, item.id]]), bg: null };
    }
  }
}

export function tinted(line: Line, bg: Color | null): Line {
  return bg === null ? line : line.map(({ text, style }) => ({ text, style: onBackground(style, bg) }));
}
