import { tr } from "@handler/shared/i18n";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { query } from "../claude-sdk.js";
import { sessionDataDir } from "@handler/shared";
import type { AgentPaneSession } from "./session.js";

const READ_TOOLS = ["Read", "Glob", "Grep"];

export function extractReport(answer: string): string | null {
  const start = answer.search(/^# /m);
  const text = (start >= 0 ? answer.slice(start) : answer).trim();
  return text.length > 0 ? `${text}\n` : null;
}

export function reportFileName(name: string, now = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const safe = name.replace(/[/\\:\u0000-\u001f]+/g, "-").replace(/^\.+/, "").trim().slice(0, 60);
  return `${safe || "session"}-${stamp}.md`;
}

export async function writeReport(session: AgentPaneSession, name: string, signal: AbortSignal): Promise<{ path: string; text: string }> {
  if (!session.sessionId || !session.hasTranscript()) throw new Error(tr("agent.theres_no_conversation_yet_so_a"));
  const abortController = new AbortController();
  signal.addEventListener("abort", () => abortController.abort(), { once: true });
  const options: Options = {
    cwd: session.cwd,
    env: session.env,
    settingSources: ["user", "project", "local"],
    settings: { disableAllHooks: true },
    settingsDelivery: "initialize",
    systemPrompt: { type: "preset", preset: "claude_code" },
    tools: READ_TOOLS,
    allowedTools: READ_TOOLS,
    permissionMode: "dontAsk",
    strictMcpConfig: true,
    persistSession: false,
    resume: session.sessionId,
    forkSession: true,
    abortController,
  };
  if (session.claudeExecutable) options.pathToClaudeCodeExecutable = session.claudeExecutable;
  if (session.model) options.model = session.model;
  let answer = "";
  let result = "";
  for await (const message of query({ prompt: tr("agent.report_prompt"), options })) {
    if (message.type === "assistant" && !message.parent_tool_use_id) {
      for (const block of message.message.content) if (block.type === "text") answer += block.text;
    } else if (message.type === "result") {
      if (message.subtype !== "success") throw new Error(message.errors?.join("\n") || message.subtype);
      if (message.is_error) throw new Error(message.result);
      result = message.result;
    }
  }
  const text = extractReport(result || answer);
  if (!text) throw new Error(tr("agent.claude_answered_with_an_empty_report"));
  return await saveReport(name, text);
}

export async function saveReport(name: string, text: string): Promise<{ path: string; text: string }> {
  const dir = join(sessionDataDir(), "agent-reports");
  await mkdir(dir, { recursive: true });
  const path = join(dir, reportFileName(name));
  await writeFile(path, text, { mode: 0o600 });
  return { path, text };
}
