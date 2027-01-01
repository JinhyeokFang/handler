import { tr } from "@handler/shared/i18n";
import { speakerOf } from "@handler/shared";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { processTable } from "../os.js";
import { ps as tablePs } from "../linux/ps.js";
import { ApiFailure } from "../state.js";
import { optNum, optStr, run, type ExtHost, type Params } from "./host.js";

interface Entry {
  type?: string;
  uuid?: string;
  timestamp?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string };
  message?: { id?: string; role?: string; model?: string; content?: unknown; usage?: Record<string, number> };
  toolUseResult?: unknown;
  summary?: string;
  aiTitle?: string;
}

interface ContentBlock {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}

export function projectsRoots(): string[] {
  const roots = [join(homedir(), ".claude", "projects")];
  const configured = process.env.CLAUDE_CONFIG_DIR;
  if (configured) roots.unshift(join(configured, "projects"));
  return roots;
}

function projectDirName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function newestIn(dir: string): Promise<string | null> {
  const names = await readdir(dir).catch(() => [] as string[]);
  let best: { path: string; mtime: number } | null = null;
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const path = join(dir, name);
    const info = await stat(path).catch(() => null);
    if (info && (!best || info.mtimeMs > best.mtime)) best = { path, mtime: info.mtimeMs };
  }
  return best?.path ?? null;
}

export async function transcriptFor(host: ExtHost, params: Params): Promise<string> {
  const direct = optStr(params, "path");
  if (direct) return direct;
  const sessionId = optStr(params, "session_id");
  const paneId = optStr(params, "pane_id");
  const pane = paneId ? host.pane(paneId) : null;
  if (paneId && !pane) throw new ApiFailure("pane_not_found", `pane ${paneId} not found`);
  const session = pane?.agentSession ?? null;
  if (session?.kind === "path" && (await exists(session.value))) return session.value;
  const id = sessionId ?? (session?.kind === "id" ? session.value : null);
  if (id) {
    for (const root of projectsRoots()) {
      const dirs = await readdir(root).catch(() => [] as string[]);
      for (const dir of dirs) {
        const candidate = join(root, dir, `${id}.jsonl`);
        if (await exists(candidate)) return candidate;
      }
    }
  }
  const cwd = optStr(params, "cwd") ?? pane?.cwd ?? null;
  if (cwd) {
    for (const root of projectsRoots()) {
      const newest = await newestIn(join(root, projectDirName(cwd)));
      if (newest) return newest;
    }
  }
  throw new ApiFailure("no_session", "no agent session found for this pane");
}

async function readEntries(path: string): Promise<Entry[]> {
  const text = await readFile(path, "utf8").catch(() => {
    throw new ApiFailure("not_found", `${path} not found`);
  });
  const out: Entry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Entry);
    } catch {
      continue;
    }
  }
  return out;
}

function blocks(entry: Entry): ContentBlock[] {
  const content = entry.message?.content;
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? (content as ContentBlock[]) : [];
}

function isHumanPrompt(entry: Entry): boolean {
  if (entry.type !== "user" || entry.isMeta || entry.isSidechain) return false;
  const parts = blocks(entry);
  if (parts.length === 0) return false;
  if (parts.some((part) => part.type === "tool_result")) return false;
  const text = parts.map((part) => part.text ?? "").join("");
  return !text.startsWith("<command-") && !text.startsWith("<local-command") && speakerOf({ text, origin: entry.origin, isSummary: entry.isCompactSummary }) === "user";
}

export interface AgentReply {
  index: number;
  timestamp: string | null;
  prompt: string;
  text: string;
}

export async function agentReplies(host: ExtHost, params: Params) {
  const path = await transcriptFor(host, params);
  const limit = optNum(params, "limit") ?? 20;
  const entries = await readEntries(path);
  const replies: AgentReply[] = [];
  let prompt = "";
  let current: string[] = [];
  let stamp: string | null = null;
  const flush = () => {
    const text = current.join("\n\n").trim();
    if (text) replies.push({ index: replies.length, timestamp: stamp, prompt, text });
    current = [];
    stamp = null;
  };
  for (const entry of entries) {
    if (entry.isSidechain) continue;
    if (isHumanPrompt(entry)) {
      flush();
      prompt = blocks(entry)
        .map((part) => part.text ?? "")
        .join("")
        .trim();
      continue;
    }
    if (entry.type !== "assistant") continue;
    for (const part of blocks(entry)) {
      if (part.type === "text" && part.text && part.text.trim()) {
        current.push(part.text);
        stamp = entry.timestamp ?? stamp;
      }
    }
  }
  flush();
  return { type: "ext_agent_replies", transcript: path, replies: replies.reverse().slice(0, limit) };
}

export interface FlowTool {
  id: string;
  name: string;
  summary: string;
  status: "ok" | "error" | "pending";
  started_at: string | null;
  agent_id: string | null;
}

export interface FlowAgent {
  id: string;
  parent: string | null;
  kind: string;
  description: string;
  model: string | null;
  tokens: number;
  finished: boolean;
  started_at: string | null;
  tools: FlowTool[];
}

function toolSummary(name: string, input: Record<string, unknown> | undefined): string {
  if (!input) return "";
  for (const key of ["description", "command", "file_path", "pattern", "path", "url", "query", "prompt", "skill"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.replace(/\s+/g, " ").slice(0, 160);
  }
  return name;
}

function collect(entries: Entry[], agent: FlowAgent): Map<string, FlowTool> {
  const byId = new Map<string, FlowTool>();
  for (const entry of entries) {
    if (entry.type === "assistant") {
      if (entry.message?.model && !agent.model) agent.model = entry.message.model;
      const usage = entry.message?.usage;
      if (usage) agent.tokens += (usage.output_tokens ?? 0);
      for (const part of blocks(entry)) {
        if (part.type !== "tool_use" || !part.id) continue;
        const tool: FlowTool = { id: part.id, name: part.name ?? "tool", summary: toolSummary(part.name ?? "", part.input), status: "pending", started_at: entry.timestamp ?? null, agent_id: null };
        byId.set(part.id, tool);
        agent.tools.push(tool);
      }
    } else if (entry.type === "user") {
      for (const part of blocks(entry)) {
        if (part.type !== "tool_result" || !part.tool_use_id) continue;
        const tool = byId.get(part.tool_use_id);
        if (tool) tool.status = part.is_error ? "error" : "ok";
      }
    }
    if (!agent.started_at && entry.timestamp) agent.started_at = entry.timestamp;
  }
  return byId;
}

export async function agentFlow(host: ExtHost, params: Params) {
  const path = await transcriptFor(host, params);
  const entries = await readEntries(path);
  const sessionId = basename(path, ".jsonl");
  const title = [...entries].reverse().find((entry) => entry.type === "ai-title" || entry.type === "summary");
  const main: FlowAgent = { id: "main", parent: null, kind: "claude", description: title?.aiTitle ?? title?.summary ?? "", model: null, tokens: 0, finished: false, started_at: null, tools: [] };
  const mainTools = collect(
    entries.filter((entry) => !entry.isSidechain),
    main,
  );
  const agents: FlowAgent[] = [main];
  const subDir = join(dirname(path), sessionId, "subagents");
  const names = (await readdir(subDir).catch(() => [] as string[])).filter((name) => name.endsWith(".jsonl")).sort();
  for (const name of names) {
    const agentId = name.replace(/^agent-/, "").replace(/\.jsonl$/, "");
    const meta = await readFile(join(subDir, name.replace(/\.jsonl$/, ".meta.json")), "utf8")
      .then((text) => JSON.parse(text) as { agentType?: string; description?: string; toolUseId?: string; finished?: boolean; model?: string })
      .catch(() => ({}) as { agentType?: string; description?: string; toolUseId?: string; finished?: boolean; model?: string });
    const sub: FlowAgent = { id: agentId, parent: "main", kind: meta.agentType ?? "agent", description: meta.description ?? "", model: meta.model ?? null, tokens: 0, finished: meta.finished === true, started_at: null, tools: [] };
    collect(await readEntries(join(subDir, name)), sub);
    if (meta.toolUseId) {
      const spawner = mainTools.get(meta.toolUseId);
      if (spawner) spawner.agent_id = agentId;
    }
    agents.push(sub);
  }
  const lastPrompt = [...entries].reverse().find(isHumanPrompt);
  const info = await stat(path);
  return {
    type: "ext_agent_flow",
    transcript: path,
    session_id: sessionId,
    title: main.description,
    last_prompt: lastPrompt ? blocks(lastPrompt).map((part) => part.text ?? "").join("").slice(0, 400) : null,
    modified_ms: info.mtimeMs,
    agents,
  };
}

export async function paneAges(host: ExtHost, params: Params) {
  const ids = Array.isArray(params.pane_ids) ? params.pane_ids.filter((id): id is string => typeof id === "string") : [];
  const asked = ["-A", "-o", "pid=,ppid=,pgid=,tpgid=,etime="];
  const rows = (processTable ? tablePs(asked, processTable) : (await run("ps", asked)).stdout)
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 5)
    .map(([pid, ppid, pgid, tpgid, etime]) => ({ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), tpgid: Number(tpgid), etime: etime! }));
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const children = new Map<number, number[]>();
  for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row.pid]);
  const seconds = (etime: string) => {
    const [dayPart, rest] = etime.includes("-") ? etime.split("-") : ["0", etime];
    const parts = rest!.split(":").map(Number).reverse();
    return Number(dayPart) * 86400 + (parts[0] ?? 0) + (parts[1] ?? 0) * 60 + (parts[2] ?? 0) * 3600;
  };
  const ages: Record<string, number | null> = {};
  for (const id of ids) {
    const pane = host.pane(id);
    const agent = pane?.agentPid ? byPid.get(pane.agentPid) : undefined;
    if (agent) {
      ages[id] = seconds(agent.etime);
      continue;
    }
    const shell = pane?.shellPid ?? null;
    const root = shell ? byPid.get(shell) : undefined;
    if (!root) {
      ages[id] = null;
      continue;
    }
    let foreground = root;
    const stack = [root.pid];
    while (stack.length > 0) {
      const pid = stack.pop()!;
      const row = byPid.get(pid);
      if (row && row.pgid === row.tpgid && row.pid === row.pgid) foreground = row;
      stack.push(...(children.get(pid) ?? []));
    }
    ages[id] = seconds(foreground.etime);
  }
  return { type: "ext_pane_ages", ages };
}

export async function describeSession(path: string): Promise<{ title: string; cwd: string | null; firstPrompt: string }> {
  let title = "";
  let cwd: string | null = null;
  let firstPrompt = "";
  for (const line of (await headAndTail(path)).split("\n")) {
    if (!line) continue;
    let entry: Entry & { cwd?: string };
    try {
      entry = JSON.parse(line) as Entry & { cwd?: string };
    } catch {
      continue;
    }
    if (entry.cwd && !cwd) cwd = entry.cwd;
    if (entry.type === "ai-title" && entry.aiTitle) title = entry.aiTitle;
    if (entry.type === "summary" && entry.summary && !title) title = entry.summary;
    if (!firstPrompt && isHumanPrompt(entry)) firstPrompt = blocks(entry).map((part) => part.text ?? "").join("").replace(/\s+/g, " ").slice(0, 200);
  }
  return { title, cwd, firstPrompt };
}

export async function agentSessions(params: Params) {
  const limit = optNum(params, "limit") ?? 200;
  const cwd = optStr(params, "cwd");
  const found: { path: string; mtime: number; project: string }[] = [];
  for (const root of projectsRoots()) {
    const dirs = await readdir(root).catch(() => [] as string[]);
    for (const dir of dirs) {
      if (cwd && dir !== projectDirName(cwd)) continue;
      const names = await readdir(join(root, dir)).catch(() => [] as string[]);
      for (const name of names) {
        if (!name.endsWith(".jsonl")) continue;
        const path = join(root, dir, name);
        const info = await stat(path).catch(() => null);
        if (info) found.push({ path, mtime: info.mtimeMs, project: dir });
      }
    }
  }
  found.sort((a, b) => b.mtime - a.mtime);
  const sessions = [];
  for (const item of found.slice(0, limit)) {
    const { title, cwd: sessionCwd, firstPrompt } = await describeSession(item.path);
    if (!firstPrompt && !title) continue;
    sessions.push({ session_id: basename(item.path, ".jsonl"), path: item.path, project: item.project, cwd: sessionCwd, title, first_prompt: firstPrompt, modified_ms: item.mtime });
  }
  return { type: "ext_agent_sessions", sessions };
}

async function headAndTail(path: string): Promise<string> {
  const handle = await open(path, "r").catch(() => null);
  if (!handle) return "";
  try {
    const size = (await handle.stat()).size;
    const head = Buffer.alloc(Math.min(size, 128 * 1024));
    await handle.read(head, 0, head.length, 0);
    if (size <= head.length) return head.toString("utf8");
    const tailLength = Math.min(size - head.length, 256 * 1024);
    const tail = Buffer.alloc(tailLength);
    await handle.read(tail, 0, tailLength, size - tailLength);
    const tailText = tail.toString("utf8");
    return `${head.toString("utf8")}\n${tailText.slice(tailText.indexOf("\n") + 1)}`;
  } finally {
    await handle.close();
  }
}
