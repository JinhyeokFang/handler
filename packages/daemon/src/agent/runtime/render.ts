import { PROFILE_TAG, FORK_TAG, INTERRUPTION_TAG } from "./attachments.js";
import type { AgentUiMessage, AgentUiRequest, AgentUiStatus } from "@handler/shared";

export const REJECT_MESSAGE =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";

export interface PromptView {
  request: AgentUiRequest;
  choices: string[];
  selected: number;
  questionIndex: number;
}

export interface RenderInput {
  messages: AgentUiMessage[];
  prompt: PromptView | null;
  status: AgentUiStatus;
  draft: string;
  queued: string[];
  error: string | null;
}

type Block = Record<string, unknown> & { type?: string };

const RESULT_PREVIEW_LINES = 3;
const SUMMARY_KEYS = ["command", "file_path", "path", "pattern", "url", "query", "description", "prompt", "skill", "subject"];

function indent(text: string, first: string, rest: string): string[] {
  return text.split("\n").map((line, i) => (i === 0 ? first : rest) + line);
}

function oneLine(value: string, max = 80): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function toolSummary(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const record = input as Record<string, unknown>;
  for (const key of SUMMARY_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return oneLine(value);
  }
  const json = JSON.stringify(record);
  return json === "{}" ? "" : oneLine(json);
}

function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b: Block) => (b.type === "text" && typeof b.text === "string" ? b.text : b.type === "image" ? "[Image]" : ""))
    .filter((t) => t.length > 0)
    .join("\n");
}

function tagContent(text: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text);
  return match ? match[1]! : null;
}

function resultLines(text: string, isError: boolean): string[] {
  const lines = text.replace(/\s+$/, "").split("\n");
  if (lines.length === 1 && lines[0] === "") return ["  ⎿  (No content)"];
  const shown = lines.slice(0, RESULT_PREVIEW_LINES);
  const out = shown.map((line, i) => (i === 0 ? `  ⎿  ${isError ? "Error: " : ""}${line}` : `     ${line}`));
  if (lines.length > RESULT_PREVIEW_LINES) out.push(`     … +${lines.length - RESULT_PREVIEW_LINES} lines`);
  return out;
}

function userLines(message: Record<string, unknown>): string[] {
  const inner = message.message as { content?: unknown } | undefined;
  const content = inner?.content;
  if (Array.isArray(content) && content.some((b: Block) => b.type === "tool_result")) {
    if (message.parent_tool_use_id) return [];
    return content
      .filter((b: Block) => b.type === "tool_result")
      .flatMap((b: Block) => resultLines(blockText(b.content), b.is_error === true));
  }
  if (message.isSynthetic === true) return [];
  const text = blockText(content);
  if (text.length === 0) return [];
  const bashInput = tagContent(text, "bash-input");
  if (bashInput !== null) return indent(bashInput, "! ", "  ");
  const stdout = tagContent(text, "bash-stdout");
  if (stdout !== null) {
    const stderr = tagContent(text, "bash-stderr") ?? "";
    return resultLines([stdout, stderr].filter((s) => s.length > 0).join("\n"), false);
  }
  if (/^\[Request interrupted by user( for tool use)?\]$/.test(text.trim())) return ["  ⎿  Interrupted · What should Claude do instead?"];
  const command = tagContent(text, "command-name");
  if (command !== null) return [`> ${command} ${tagContent(text, "command-args") ?? ""}`.trimEnd()];
  const local = tagContent(text, "local-command-stdout");
  if (local !== null) return resultLines(local, false);
  return indent(text, "> ", "  ");
}

function assistantLines(message: Record<string, unknown>): string[] {
  if (message.parent_tool_use_id) return [];
  const inner = message.message as { content?: unknown } | undefined;
  if (!Array.isArray(inner?.content)) return [];
  const out: string[] = [];
  for (const block of inner.content as Block[]) {
    if (block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0) {
      out.push(...indent(block.text.trim(), "⏺ ", "  "), "");
    } else if (block.type === "tool_use" || block.type === "server_tool_use" || block.type === "mcp_tool_use") {
      const summary = toolSummary(block.input);
      out.push(`⏺ ${String(block.name ?? "tool")}${summary ? `(${summary})` : ""}`);
    }
  }
  return out;
}

function systemLines(message: Record<string, unknown>): string[] {
  if (message.subtype === "compact_boundary") return ["✻ Conversation compacted", ""];
  if (message.subtype === "informational" && (message.tag === INTERRUPTION_TAG || message.tag === FORK_TAG || message.tag === PROFILE_TAG)) return [`✻ ${String(message.content)}`, ""];
  if (message.subtype === "local_command_output" && typeof message.content === "string") return resultLines(message.content, false);
  return [];
}

export function transcriptLines(messages: AgentUiMessage[]): string[] {
  const out: string[] = [];
  for (const { message } of messages) {
    if (!message || typeof message !== "object") continue;
    const record = message as Record<string, unknown>;
    let lines: string[] = [];
    if (record.type === "user") lines = userLines(record);
    else if (record.type === "assistant") lines = assistantLines(record);
    else if (record.type === "system") lines = systemLines(record);
    else if (record.type === "handler_image") lines = [`  ⎿  [Image: ${String(record.caption ?? record.name ?? "")}]`];
    else if (record.type === "result" && record.is_error === true && Array.isArray(record.errors)) {
      const errors = (record.errors as string[]).filter((e) => !e.startsWith("[ede_diagnostic]"));
      if (errors.length > 0) lines = resultLines(errors.join("\n"), true);
    }
    if (lines.length === 0) continue;
    if (record.type === "user" && !lines[0]!.startsWith("  ⎿")) out.push("");
    out.push(...lines);
  }
  return out;
}

function promptHeading(request: AgentUiRequest): string {
  return request.title ?? request.display_name ?? request.tool_name;
}

export function promptLines(view: PromptView): string[] {
  const { request, choices, selected } = view;
  const out: string[] = [""];
  if (request.kind === "elicitation") {
    out.push(` ${request.title ?? "MCP"}`, "", ...indent(request.description ?? "", "   ", "   "), "");
  } else if (request.kind === "dialog") {
    out.push(` ${request.tool_name}`, "");
    const payload = (request.payload ?? {}) as Record<string, unknown>;
    if (request.tool_name === "refusal_fallback_prompt") out.push(`   ${String(payload.originalModel ?? "")} → ${String(payload.fallbackModel ?? "")} (${String(payload.apiRefusalCategory ?? "")})`, "");
  } else if (request.tool_name === "AskUserQuestion") {
    const questions = (request.input.questions as { question: string; header: string }[] | undefined) ?? [];
    const question = questions[view.questionIndex];
    if (question) out.push(` ☐ ${question.header}`, "", ` ${question.question}`, "");
  } else if (request.tool_name === "ExitPlanMode") {
    const plan = typeof request.input.plan === "string" ? request.input.plan : "";
    out.push(" Ready to code?", "");
    if (plan) out.push(...indent(plan.trim(), "   ", "   "), "");
    out.push(" Would you like to proceed?", "");
  } else {
    out.push(` ${promptHeading(request)}`, "");
    const summary = toolSummary(request.input);
    if (summary) out.push(`   ${summary}`);
    if (request.description) out.push(`   ${request.description}`);
    out.push("", " Do you want to proceed?");
  }
  choices.forEach((choice, i) => out.push(`${i === selected ? " ❯ " : "   "}${i + 1}. ${choice}`));
  out.push("", " Esc to cancel");
  return out;
}

export function renderScreen(input: RenderInput): string[] {
  const lines = transcriptLines(input.messages);
  if (input.prompt) {
    lines.push(...promptLines(input.prompt));
    return lines;
  }
  if (input.error) lines.push("", `  ⎿  Error: ${input.error}`);
  if (input.status === "working") lines.push("", "✻ Working… (esc to interrupt)");
  for (const queued of input.queued) lines.push(...indent(queued, "  > ", "    "));
  lines.push("", "─".repeat(80), ...indent(input.draft, "> ", "  "), "─".repeat(80));
  return lines;
}
