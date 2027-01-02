import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { homePath } from "@handler/shared";
import { describeSession, projectsRoots } from "../ext/agent.js";
import { conversationText, type ConversationHit } from "./conversation-text.js";

const HEAD_BYTES = 512 * 1024;
const TAIL_BYTES = 128 * 1024;
const WHOLE_BYTES = 64 * 1024 * 1024;
const PROMPT_LETTERS = 200;
const ADDED_BY_AGENT = /^\s*(?:<[a-z][a-z_-]*>|# AGENTS\.md instructions)/;

type Json = Record<string, any>;

export interface TalkAbout {
  id: string;
  title: string;
  cwd: string | null;
  hidden: boolean;
}

export interface TalkFormat {
  agent: string;
  roots(): string[];
  takes(parts: string[]): boolean;
  enters?(path: string): boolean;
  readOnly?(path: string): boolean;
  line(text: string): ConversationHit | null;
  whole?(path: string): ConversationHit[] | null;
  about(path: string): Promise<TalkAbout> | TalkAbout;
}

function attempt<T>(work: () => T, otherwise: T): T {
  try {
    return work();
  } catch (error) {
    if (["ENOENT", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    return otherwise;
  }
}

function parsed(text: string): Json | null {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null ? (value as Json) : null;
  } catch {
    return null;
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: Json | string) => (typeof part === "string" ? part : part?.thought === true || part?.type === "thinking" ? "" : typeof part?.text === "string" ? part.text : ""))
    .filter((part) => part.length > 0)
    .join("\n");
}

function isoOf(time: unknown): string {
  const date = typeof time === "number" || (typeof time === "string" && time) ? new Date(time) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : "";
}

function said(at: unknown, who: ConversationHit["who"], text: string): ConversationHit | null {
  return text.trim() ? { at: isoOf(at), who: who === "user" && ADDED_BY_AGENT.test(text) ? "notice" : who, text } : null;
}

function ends(path: string): { head: string[]; tail: string[] } {
  const handle = openSync(path, "r");
  try {
    const bytes = Buffer.alloc(HEAD_BYTES);
    const head = bytes.toString("utf8", 0, readSync(handle, bytes, 0, HEAD_BYTES, 0)).split("\n");
    const size = statSync(path).size;
    if (size <= HEAD_BYTES) return { head, tail: [] };
    const from = Math.max(HEAD_BYTES, size - TAIL_BYTES);
    return { head, tail: bytes.toString("utf8", 0, readSync(handle, bytes, 0, size - from, from)).split("\n").slice(1) };
  } finally {
    closeSync(handle);
  }
}

function aboutLines(path: string, id: string, line: TalkFormat["line"], note: (entry: Json, about: TalkAbout) => void, lines = ends(path)): TalkAbout {
  const about: TalkAbout = { id, title: "", cwd: null, hidden: false };
  let prompt = "";
  const look = (text: string) => {
    const entry = parsed(text);
    if (entry) attempt(() => note(entry, about), undefined);
  };
  for (const text of lines.head) {
    look(text);
    if (prompt) continue;
    const spoken = line(text);
    if (spoken?.who === "user") prompt = promptOf(spoken.text);
  }
  lines.tail.forEach(look);
  return { ...about, title: about.title || prompt };
}

function promptOf(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, PROMPT_LETTERS);
}

function readSmall(path: string): Buffer | null {
  return statSync(path).size > WHOLE_BYTES ? null : readFileSync(path);
}

function readJson(path: string): Json | null {
  try {
    return parsed(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

const stem = (path: string) => basename(path).replace(/\.(?:messages\.json|jsonl\.zst|jsonl|json)$/, "");
const home = (name: string, folder: string) => homePath(process.env[name] || join(homedir(), folder));
const stateHome = () => process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");

const claude: TalkFormat = {
  agent: "claude",
  roots: projectsRoots,
  takes: (parts) => parts.at(-1)!.endsWith(".jsonl") && !parts.includes("subagents"),
  enters: (path) => basename(path) !== "subagents",
  line: conversationText,
  async about(path) {
    const { title, firstPrompt, cwd } = await describeSession(path);
    return { id: stem(path), title: title || firstPrompt, cwd, hidden: false };
  },
};

const unpacked = (path: string) => zstdDecompressSync(readFileSync(path)).toString("utf8").split("\n");

const codex: TalkFormat = {
  agent: "codex",
  readOnly: (path) => path.startsWith(join(home("CODEX_HOME", ".codex"), "archived_sessions") + sep),
  roots: () => ["sessions", "archived_sessions"].map((folder) => join(home("CODEX_HOME", ".codex"), folder)),
  takes: (parts) => /^rollout-.*\.jsonl(?:\.zst)?$/.test(parts.at(-1)!),
  line(text) {
    const entry = parsed(text);
    const item = entry?.type === "response_item" ? (entry.payload as Json | undefined) : undefined;
    if (!entry || !item) return null;
    if (item.type === "message") return item.role === "user" || item.role === "assistant" ? said(entry.timestamp, item.role === "user" ? "user" : "claude", textOf(item.content)) : null;
    return item.type === "function_call_output" || item.type === "custom_tool_call_output" ? said(entry.timestamp, "tool", textOf(item.output)) : null;
  },
  whole: (path) => (path.endsWith(".zst") ? unpacked(path).flatMap((text) => codex.line(text) ?? []) : null),
  about(path) {
    const lines = path.endsWith(".zst") ? { head: unpacked(path), tail: [] } : ends(path);
    return aboutLines(path, stem(path).slice(-36), codex.line, ({ type, payload }, about) => {
      if (type !== "session_meta" || about.cwd !== null) return;
      about.id = payload.id ?? about.id;
      about.cwd = payload.cwd ?? null;
      about.hidden = typeof payload.source === "object" && payload.source !== null && "subagent" in payload.source;
    }, lines);
  },
};

function geminiMessage(entry: Json): ConversationHit | null {
  if (entry.type !== "user" && entry.type !== "gemini") return null;
  const spoken = textOf(entry.displayContent ?? entry.content);
  if (spoken.trim()) return said(entry.timestamp, entry.type === "user" ? "user" : "claude", spoken);
  const results = ((entry.toolCalls ?? []) as Json[]).flatMap((call) => (Array.isArray(call.result) ? call.result : []) as Json[]);
  return said(entry.timestamp, "tool", results.map((part) => part.functionResponse?.response?.output).filter((output) => typeof output === "string").join("\n"));
}

const gemini: TalkFormat = {
  agent: "gemini",
  roots: () => [join(process.env.GEMINI_CLI_HOME || homedir(), ".gemini", "tmp")],
  takes: (parts) => parts.length === 3 && parts[1] === "chats" && /^session-.*\.jsonl?$/.test(parts[2]!),
  enters: (path) => dirname(dirname(path)) === gemini.roots()[0] ? basename(path) === "chats" : dirname(path) === gemini.roots()[0],
  line(text) {
    const entry = parsed(text);
    return entry && geminiMessage(entry);
  },
  whole(path) {
    if (path.endsWith(".jsonl")) return null;
    const messages = parsed(readSmall(path)?.toString("utf8") ?? "")?.messages;
    return Array.isArray(messages) ? messages.flatMap((message: Json) => geminiMessage(message) ?? []) : [];
  },
  about(path) {
    const note = (entry: Json, about: TalkAbout) => {
      const set = entry.$set ?? entry;
      if (typeof entry.sessionId === "string") about.id = entry.sessionId;
      if (typeof set.summary === "string") about.title = set.summary;
      if (set.kind === "subagent") about.hidden = true;
    };
    const about = path.endsWith(".jsonl") ? aboutLines(path, stem(path), gemini.line, note) : { id: stem(path), title: "", cwd: null, hidden: false };
    if (path.endsWith(".json")) {
      note(readJson(path) ?? {}, about);
      about.title ||= promptOf(gemini.whole!(path)!.find(({ who }) => who === "user")?.text ?? "");
    }
    try {
      about.cwd = readFileSync(join(dirname(dirname(path)), ".project_root"), "utf8").trim() || null;
    } catch {
      about.cwd = null;
    }
    return about;
  },
};

const qwen: TalkFormat = {
  agent: "qwen",
  readOnly: (path) => basename(dirname(path)) === "archive",
  roots: () => [join(process.env.QWEN_RUNTIME_DIR || home("QWEN_HOME", ".qwen"), "projects")],
  takes: (parts) => parts[1] === "chats" && (parts.length === 3 || (parts.length === 4 && parts[2] === "archive")) && parts.at(-1)!.endsWith(".jsonl"),
  line(text) {
    const entry = parsed(text);
    if (!entry || entry.type === "system") return null;
    const parts = entry.message?.parts;
    if (entry.type === "tool_result") {
      const results = (Array.isArray(parts) ? (parts as Json[]) : []).map((part) => part.functionResponse?.response?.output);
      return said(entry.timestamp, "tool", results.filter((output) => typeof output === "string").join("\n"));
    }
    if (entry.type !== "user" && entry.type !== "assistant") return null;
    return said(entry.timestamp, entry.type === "assistant" ? "claude" : entry.subtype ? "notice" : "user", textOf(parts));
  },
  about: (path) =>
    aboutLines(path, stem(path), qwen.line, (entry, about) => {
      about.cwd ??= entry.cwd ?? null;
      if (entry.subtype === "custom_title" && entry.systemPayload?.customTitle) about.title = entry.systemPayload.customTitle;
    }),
};

function piRoots(): string[] {
  const moved = process.env.PI_CODING_AGENT_SESSION_DIR;
  return [join(home("PI_CODING_AGENT_DIR", join(".pi", "agent")), "sessions"), ...(moved ? [homePath(moved)] : [])];
}

function ompRoots(): string[] {
  return process.env.PI_CODING_AGENT_DIR ? [] : [join(homedir(), process.env.PI_CONFIG_DIR || ".omp", "agent", "sessions")];
}

function piLike(agent: string, roots: () => string[]): TalkFormat {
  const format: TalkFormat = {
    agent,
    roots,
    takes: (parts) => parts.length <= 2 && parts.at(-1)!.endsWith(".jsonl"),
    enters: (path) => roots().includes(dirname(path)),
    line(text) {
      const entry = parsed(text);
      const message = entry?.type === "message" ? (entry.message as Json | undefined) : undefined;
      const who = ({ user: "user", assistant: "claude", toolResult: "tool" } as const)[message?.role as "user"];
      return who ? said(entry!.timestamp, who, textOf(message!.content)) : null;
    },
    about: (path) =>
      aboutLines(path, stem(path).replace(/^.*_/, ""), format.line, (entry, about) => {
        if (entry.type === "session") {
          about.id = entry.id ?? about.id;
          about.cwd = entry.cwd ?? null;
          about.title ||= entry.title ?? "";
        } else if (entry.type === "session_info") about.title = entry.name ?? "";
        else if (entry.type === "title" || entry.type === "title_change") about.title = entry.title || about.title;
      }),
  };
  return format;
}

const KIMI_TURNS: Record<string, ConversationHit["who"]> = { user: "user", assistant: "claude", tool: "tool" };
const kimiHome = () => home("KIMI_CODE_HOME", ".kimi-code");

function kimiFolder(id: string): string | null {
  try {
    for (const line of readFileSync(join(kimiHome(), "session_index.jsonl"), "utf8").split("\n").reverse()) {
      const entry = line.includes(id) ? parsed(line) : null;
      if (entry?.sessionId === id) return entry.workDir || null;
    }
  } catch {
    return null;
  }
  return null;
}

const kimi: TalkFormat = {
  agent: "kimi",
  roots: () => [join(kimiHome(), "sessions")],
  takes: (parts) => parts.length === 5 && parts[2] === "agents" && parts[3] === "main" && parts[4] === "wire.jsonl",
  line(text) {
    const entry = parsed(text);
    if (entry?.type === "context.append_message") {
      const message = entry.message as Json;
      const who = KIMI_TURNS[message.role];
      const origin = message.origin?.kind ?? "user";
      return who ? said(entry.time, who === "user" && origin !== "user" ? "notice" : who, textOf(message.content)) : null;
    }
    if (entry?.type !== "context.append_loop_event") return null;
    const event = entry.event as Json;
    if (event.type === "content.part") return said(entry.time, "claude", event.part?.type === "text" ? event.part.text : "");
    return event.type === "tool.result" ? said(entry.time, "tool", textOf(event.result?.output)) : null;
  },
  about(path) {
    const folder = dirname(dirname(dirname(path)));
    const id = basename(folder);
    const state = readJson(join(folder, "state.json"));
    const about = aboutLines(path, id, kimi.line, () => undefined);
    return { ...about, title: state?.title || about.title, cwd: state?.workDir || kimiFolder(id) };
  },
};

const maki: TalkFormat = {
  agent: "maki",
  roots: () => [join(stateHome(), "maki", "sessions")],
  takes: (parts) => parts.length === 1 && parts[0]!.endsWith(".jsonl"),
  enters: () => false,
  line(text) {
    const entry = parsed(text);
    if (entry?.t !== "msg") return null;
    const { role, content } = entry.d as Json;
    if (role !== "user" && role !== "assistant") return null;
    const spoken = textOf(content);
    if (spoken.trim()) return said(null, role === "user" ? "user" : "claude", spoken);
    const results = (Array.isArray(content) ? (content as Json[]) : []).filter((part) => part.type === "tool_result");
    return said(null, "tool", results.map((part) => textOf(part.content)).join("\n"));
  },
  about: (path) =>
    aboutLines(path, stem(path), maki.line, (entry, about) => {
      if (entry.t === "header") about.cwd = entry.cwd ?? null;
      else if (entry.t === "meta") about.title = entry.title || about.title;
    }),
};

const GROK_TURNS: Record<string, ConversationHit["who"]> = { user: "user", assistant: "claude", tool_result: "tool" };
const GROK_ASKED = /<user_query>([\s\S]*?)<\/user_query>/;

const grok: TalkFormat = {
  agent: "grok",
  roots: () => [join(home("GROK_HOME", ".grok"), "sessions")],
  takes: (parts) => parts.length === 3 && parts[2] === "chat_history.jsonl",
  line(text) {
    const entry = parsed(text);
    const who = entry ? GROK_TURNS[entry.type] : undefined;
    if (!who) return null;
    const spoken = textOf(entry!.content);
    return who === "user" ? said(null, entry!.synthetic_reason ? "notice" : "user", GROK_ASKED.exec(spoken)?.[1]?.trim() ?? spoken) : said(null, who, spoken);
  },
  about(path) {
    const summary = readJson(join(dirname(path), "summary.json"));
    const id = basename(dirname(path));
    const about = aboutLines(path, id, grok.line, () => undefined);
    return { id: summary?.info?.id ?? id, title: summary?.generated_title || summary?.session_summary || about.title, cwd: summary?.info?.cwd ?? null, hidden: summary?.hidden === true || summary?.session_kind === "subagent" };
  },
};

const cline: TalkFormat = {
  agent: "cline",
  roots: () => [process.env.CLINE_SESSION_DATA_DIR || join(process.env.CLINE_DATA_DIR || join(home("CLINE_DIR", ".cline"), "data"), "sessions")],
  takes: (parts) => parts.length === 2 && parts[1] === `${parts[0]}.messages.json`,
  enters: (path) => dirname(path) === cline.roots()[0],
  line: () => null,
  whole(path) {
    const file = parsed(readSmall(path)?.toString("utf8") ?? "");
    return ((file?.messages ?? []) as Json[]).flatMap(({ role, content, ts }) => {
      const spoken = textOf(content);
      if (spoken.trim()) return said(ts, role === "user" ? "user" : "claude", spoken) ?? [];
      const results = (Array.isArray(content) ? (content as Json[]) : []).filter((part) => part.type === "tool_result");
      return said(ts, "tool", results.map((part) => textOf(part.content)).join("\n")) ?? [];
    });
  },
  about(path) {
    const manifest = readJson(join(dirname(path), `${stem(path)}.json`));
    return { id: stem(path), title: manifest?.metadata?.title || promptOf(manifest?.prompt ?? ""), cwd: manifest?.cwd ?? null, hidden: false };
  },
};

function lenient(format: TalkFormat): TalkFormat {
  const { line, whole, about } = format;
  format.line = (text) => attempt(() => line(text), null);
  if (whole) format.whole = (path) => attempt(() => whole(path), []);
  format.about = (path) => {
    const found = attempt(() => about(path) as TalkAbout, { id: stem(path), title: "", cwd: null, hidden: true });
    return { id: String(found.id), title: typeof found.title === "string" ? found.title : "", cwd: typeof found.cwd === "string" ? found.cwd : null, hidden: found.hidden };
  };
  return format;
}

export const TALK_FORMATS: TalkFormat[] = [claude, ...[codex, gemini, qwen, piLike("pi", piRoots), piLike("omp", ompRoots), kimi, maki, grok, cline].map(lenient)];

export function talkRoots(): string[] {
  return TALK_FORMATS.flatMap((format) => format.roots());
}

export function formatAt(path: string): TalkFormat | null {
  return TALK_FORMATS.find((format) => format.roots().some((root) => path.startsWith(root + sep))) ?? null;
}

export function formatOf(path: string): TalkFormat | null {
  const format = formatAt(path);
  const root = format?.roots().find((each) => path.startsWith(each + sep));
  return format && root && format.takes(relative(root, path).split(sep)) ? format : null;
}

export function readOnly(path: string): boolean {
  return formatAt(path)?.readOnly?.(path) === true;
}

export function spokenIn(path: string, format: TalkFormat): ConversationHit[] {
  const whole = format.whole?.(path);
  if (whole) return whole;
  const handle = openSync(path, "r");
  try {
    const { size } = statSync(path);
    const from = Math.max(0, size - WHOLE_BYTES);
    const bytes = Buffer.alloc(size - from);
    const lines = bytes.toString("utf8", 0, readSync(handle, bytes, 0, bytes.length, from)).split("\n");
    return (from > 0 ? lines.slice(1) : lines).flatMap((text) => format.line(text) ?? []);
  } finally {
    closeSync(handle);
  }
}

export function filesOf(format: TalkFormat): string[] {
  const found: string[] = [];
  const walk = (root: string, folder: string) => {
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (format.enters?.(path) !== false) walk(root, path);
      } else if (entry.isFile() && format.takes(relative(root, path).split(sep))) found.push(path);
    }
  };
  for (const root of format.roots()) walk(root, root);
  return found;
}
