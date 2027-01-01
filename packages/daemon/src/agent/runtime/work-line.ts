import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { query } from "../claude-sdk.js";
import { tr } from "@handler/shared/i18n";
import { plainPrompt, sessionDataDir, speakerOf, type AgentUiMessage } from "@handler/shared";
import { answerText, gist } from "./activity.js";
import type { AgentPaneSession } from "./session.js";
import { DEFAULT_TITLE } from "./title.js";

const MODEL = "haiku";
const SETTLE_MS = 2000;
const REMAKE_MS = 30 * 60_000;
const SAID_COUNT = 6;
const SAID_MAX = 500;
const ANSWER_COUNT = 4;
const ANSWER_MAX = 400;
const LINE_MAX = 40;
export const FAILED = "failed";
const ENGINE = /^(<(command|local-command|bash)-|\[Request interrupted)/;

type Block = { type?: string; text?: string };
type UserMessage = {
  type?: string;
  uuid?: string;
  parent_tool_use_id?: string | null;
  isSynthetic?: boolean;
  is_meta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string } | null;
  timestamp?: string;
  message?: { content?: string | Block[] };
};

interface Talk {
  key: string;
  answer: string | null;
  lines: string[];
}

interface Line {
  key: string;
  answer?: string | null;
  at?: number;
  text: string | null;
}

function saidText(raw: unknown): string | null {
  const message = raw as UserMessage;
  if (message.type !== "user" || message.parent_tool_use_id || message.isSynthetic) return null;
  const content = message.message?.content;
  const text = typeof content === "string" ? content : (content ?? []).filter((block) => block.type === "text").map((block) => block.text ?? "").join("\n");
  if (!text.trim() || ENGINE.test(text)) return null;
  const speaker = speakerOf({ text, origin: message.origin, isMeta: message.is_meta, isSummary: message.isCompactSummary });
  return speaker === "user" ? plainPrompt(text) : null;
}

export function recentTalk(messages: AgentUiMessage[]): Talk | null {
  const lines: string[] = [];
  let key: string | null = null;
  let latest: string | null = null;
  let said = 0;
  let answers = 0;
  for (let i = messages.length - 1; i >= 0 && said < SAID_COUNT; i -= 1) {
    const message = messages[i]!.message;
    const text = saidText(message);
    if (text) {
      key ??= (message as UserMessage).uuid ?? text;
      said += 1;
      lines.unshift(tr("agent.said_by_user", { text: text.slice(0, SAID_MAX) }));
      continue;
    }
    const answer = answers < ANSWER_COUNT ? gist(answerText(message), ANSWER_MAX) : null;
    if (!answer) continue;
    answers += 1;
    latest ??= (message as { uuid?: string }).uuid ?? answer;
    lines.unshift(tr("agent.said_by_lead", { text: answer }));
  }
  return lines.length > 0 ? { key: key ?? "", answer: latest, lines } : null;
}

export function remakeAt(talk: Talk, known: Line | undefined): number {
  if (!known || (talk.key !== "" && talk.key !== known.key)) return 0;
  return talk.answer === (known.answer ?? null) ? Infinity : (known.at ?? 0) + REMAKE_MS;
}

export function linePrompt(talk: Talk, before: string | null): string {
  return tr("agent.work_line_prompt", { nothing: tr("agent.nothing"), before: before ? `\n${tr("agent.work_line_before", { line: before })}\n` : "", lines: talk.lines.join("\n") });
}

export function cleanLine(answer: string): string | null {
  const line = answer.trim().split("\n")[0]!.replace(/^["'“「『-]+\s*|["'”」』.]+$/g, "").trim();
  if (!line || line === tr("agent.nothing")) return null;
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line;
}

export async function askClaudeLine(session: AgentPaneSession, prompt: string): Promise<string> {
  const options: Options = { cwd: sessionDataDir(), env: session.env, model: MODEL, settingSources: [], tools: [], strictMcpConfig: true, maxTurns: 1, persistSession: false };
  if (session.claudeExecutable) options.pathToClaudeCodeExecutable = session.claudeExecutable;
  let answer = "";
  for await (const message of query({ prompt, options })) {
    if (message.type !== "result") continue;
    if (message.subtype !== "success") throw new Error(message.errors?.join("\n") || message.subtype);
    if (message.is_error) throw new Error(message.result);
    answer = message.result;
  }
  return answer;
}

export interface Lined {
  readonly paneId: string;
  readonly sessionId: string | null;
  readonly status: string;
  readonly title: string;
  readonly messages: AgentUiMessage[];
}

export class WorkLines<T extends Lined> {
  private lines: Record<string, Line> | null = null;
  private readonly scanned = new WeakMap<T, { length: number; due: number }>();
  private readonly asking = new Set<string>();

  constructor(
    private readonly changed: (session: T) => void,
    private readonly ask: (session: T, prompt: string) => Promise<string>,
  ) {}

  private get path(): string {
    return join(sessionDataDir(), "team-work-lines.json");
  }

  async load(): Promise<void> {
    try {
      this.lines = JSON.parse(await readFile(this.path, "utf8")) as Record<string, Line>;
    } catch {
      this.lines = {};
    }
  }

  of(session: T): string | null {
    return (session.sessionId && this.lines?.[session.sessionId]?.text) || null;
  }

  check(session: T): void {
    const id = session.sessionId;
    if (!this.lines || !id || session.status === "starting" || session.status === "exited" || this.asking.has(id)) return;
    const { length } = session.messages;
    const last = this.scanned.get(session);
    if (last?.length === length && Date.now() < last.due) return;
    const talk = recentTalk(session.messages);
    const due = talk ? remakeAt(talk, this.lines[id]) : Infinity;
    this.scanned.set(session, { length, due: Date.now() < due ? due : Infinity });
    if (Date.now() < due) return;
    this.asking.add(id);
    setTimeout(() => {
      void this.update(session, id).finally(() => this.asking.delete(id));
    }, SETTLE_MS).unref();
  }

  private async update(session: T, id: string): Promise<void> {
    const talk = recentTalk(session.messages);
    if (!talk) return;
    const before = this.lines![id]?.text ?? (session.title === DEFAULT_TITLE ? null : session.title);
    let text = before;
    let answer = talk.answer;
    try {
      text = cleanLine(await this.ask(session, linePrompt(talk, before))) ?? before;
    } catch (error) {
      console.error(`agent ${session.paneId}: work line: ${(error as Error).message}`);
      answer = FAILED;
    }
    this.lines![id] = { key: talk.key, answer, at: Date.now(), text };
    this.changed(session);
    await mkdir(sessionDataDir(), { recursive: true });
    await writeFile(this.path, `${JSON.stringify(this.lines, null, 2)}\n`, { mode: 0o600 });
  }
}
