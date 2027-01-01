import { tr } from "@handler/shared/i18n";
import { speakerOf } from "@handler/shared";

export type UsageEvent =
  | { k: "resp"; at: number; key: string; side: boolean; input: number; output: number; cacheRead: number; cacheWrite: number }
  | { k: "edit" | "commit" | "turn" | "intr" | "compact" | "err" | "ok"; at: number; side: boolean; id?: string };

const NOLAND_MIN_TOKENS = 3_000_000;
const NOLAND_MIN_TURNS = 3;
const LOWCACHE_MIN_INPUT = 1_000_000;
const LOWCACHE_RATIO = 0.8;
const LOWCACHE_TARGET = 0.9;
const CONTEXT_HEAVY = 100_000;
const BLOAT_COMPACTS = 2;
const BLOAT_HEAVY_SHARE = 0.5;
const BLOAT_MIN_RESPONSES = 30;
const RETRY_STREAK = 2;
const RETRY_MIN_RESPONSES = 3;
const MIN_FINDING_SHARE = 0.005;
const EXAMPLES = 5;
const TEXT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const COMMIT = /\bgit(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+commit\b/;

interface Entry {
  type?: string;
  subtype?: string;
  uuid?: string;
  timestamp?: string;
  requestId?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string };
  message?: { id?: string; usage?: Record<string, number>; content?: unknown };
}

interface Block {
  type?: string;
  name?: string;
  text?: string;
  is_error?: boolean;
  input?: { command?: string };
}

function weightOf(event: { input: number; output: number; cacheRead: number; cacheWrite: number }): number {
  return event.input + 1.25 * event.cacheWrite + 0.1 * event.cacheRead + 5 * event.output;
}

function blocksOf(content: unknown): Block[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? (content as Block[]) : [];
}

function assistantEvents(entry: Entry, at: number, side: boolean, seen: Set<string>): UsageEvent[] {
  const out: UsageEvent[] = [];
  const usage = entry.message?.usage;
  const key = `${entry.message?.id ?? ""}:${entry.requestId ?? ""}`;
  if (usage && key !== ":" && !seen.has(key)) {
    seen.add(key);
    out.push({ k: "resp", at, key, side, input: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0, cacheRead: usage.cache_read_input_tokens ?? 0, cacheWrite: usage.cache_creation_input_tokens ?? 0 });
  }
  for (const block of blocksOf(entry.message?.content)) {
    if (block.type !== "tool_use") continue;
    if (TEXT_TOOLS.has(block.name ?? "")) out.push({ k: "edit", at, side });
    else if (block.name === "Bash" && COMMIT.test(block.input?.command ?? "")) out.push({ k: "commit", at, side });
  }
  return out;
}

function userEvents(entry: Entry, at: number, side: boolean): UsageEvent[] {
  if (entry.isMeta || entry.isCompactSummary) return [];
  const blocks = blocksOf(entry.message?.content);
  const out: UsageEvent[] = blocks.filter((block) => block.type === "tool_result").map((block) => ({ k: block.is_error ? "err" : "ok", at, side }));
  const text = blocks.find((block) => block.type === "text")?.text?.trimStart() ?? "";
  if (text.startsWith("[Request interrupted by user")) out.push({ k: "intr", at, side });
  else if (text && out.length === 0 && !/^<(command-|local-command)/.test(text) && speakerOf({ text, origin: entry.origin }) === "user") out.push({ k: "turn", at, side });
  return out;
}

export function eventsOf(line: string, seen: Set<string>): UsageEvent[] {
  if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"') && !line.includes("compact_boundary")) return [];
  let entry: Entry;
  try {
    entry = JSON.parse(line) as Entry;
  } catch {
    return [];
  }
  const at = Date.parse(entry.timestamp ?? "");
  if (!at) return [];
  const side = entry.isSidechain === true;
  let out: UsageEvent[] = [];
  if (entry.type === "system" && entry.subtype === "compact_boundary") out = [{ k: "compact", at, side }];
  else if (entry.type === "assistant") out = assistantEvents(entry, at, side, seen);
  else if (entry.type === "user") out = userEvents(entry, at, side);
  return entry.uuid ? out.map((event, index) => (event.k === "resp" ? event : { ...event, id: `${entry.uuid}#${index}` })) : out;
}

export interface SessionStat {
  sessionId: string;
  total: number;
  weight: number;
  responses: number;
  mainResponses: number;
  inputSide: number;
  cacheRead: number;
  miss: number;
  heavyCount: number;
  heavyExcess: number;
  retryCount: number;
  retryTokens: number;
  retryWeight: number;
  interruptTokens: number;
  interruptWeight: number;
  interrupts: number;
  endedInterrupted: boolean;
  edits: number;
  commits: number;
  compacts: number;
  toolErrors: number;
  turns: number;
}

export function statOf(sessionId: string, events: UsageEvent[]): SessionStat {
  const stat: SessionStat = {
    sessionId, total: 0, weight: 0, responses: 0, mainResponses: 0, inputSide: 0, cacheRead: 0, miss: 0, heavyCount: 0, heavyExcess: 0, retryCount: 0, retryTokens: 0,
    retryWeight: 0, interruptTokens: 0, interruptWeight: 0, interrupts: 0, endedInterrupted: false, edits: 0, commits: 0, compacts: 0, toolErrors: 0, turns: 0,
  };
  let streak = 0;
  let turnTokens = 0;
  let turnWeight = 0;
  for (const event of events) {
    if (event.k === "resp") {
      const context = event.input + event.cacheRead + event.cacheWrite;
      const tokens = context + event.output;
      const weight = weightOf(event);
      stat.total += tokens;
      stat.weight += weight;
      stat.responses += 1;
      stat.inputSide += context;
      stat.cacheRead += event.cacheRead;
      stat.miss += event.input + event.cacheWrite;
      turnTokens += tokens;
      turnWeight += weight;
      if (event.side) continue;
      stat.mainResponses += 1;
      if (context > CONTEXT_HEAVY) {
        stat.heavyCount += 1;
        stat.heavyExcess += context - CONTEXT_HEAVY;
      }
      if (streak >= RETRY_STREAK) {
        stat.retryCount += 1;
        stat.retryTokens += tokens;
        stat.retryWeight += weight;
      }
      continue;
    }
    if (event.k === "edit") stat.edits += 1;
    else if (event.k === "commit") stat.commits += 1;
    if (event.side) continue;
    switch (event.k) {
      case "err":
        stat.toolErrors += 1;
        streak += 1;
        break;
      case "ok":
        streak = 0;
        break;
      case "compact":
        stat.compacts += 1;
        break;
      case "turn":
        stat.turns += 1;
        stat.endedInterrupted = false;
        streak = 0;
        turnTokens = 0;
        turnWeight = 0;
        break;
      case "intr":
        stat.interrupts += 1;
        stat.interruptTokens += turnTokens;
        stat.interruptWeight += turnWeight;
        stat.endedInterrupted = true;
        turnTokens = 0;
        turnWeight = 0;
        break;
    }
  }
  return stat;
}

export interface InsightExample {
  session_id: string;
  tokens: number;
  note: string;
}

export interface Insight {
  id: string;
  title: string;
  what: string;
  rule: string;
  suggestion: string;
  tokens: number;
  share: number;
  sessions: number;
  examples: InsightExample[];
}

interface Hit {
  stat: SessionStat;
  tokens: number;
  weight: number;
  note: string;
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

function build(text: Pick<Insight, "id" | "title" | "what" | "rule" | "suggestion">, hits: Hit[], totalWeight: number): Insight | null {
  if (hits.length === 0 || totalWeight <= 0) return null;
  const share = hits.reduce((sum, hit) => sum + hit.weight, 0) / totalWeight;
  if (share < MIN_FINDING_SHARE) return null;
  hits.sort((a, b) => b.weight - a.weight);
  return {
    ...text,
    tokens: hits.reduce((sum, hit) => sum + hit.tokens, 0),
    share,
    sessions: hits.length,
    examples: hits.slice(0, EXAMPLES).map((hit) => ({ session_id: hit.stat.sessionId, tokens: hit.tokens, note: hit.note })),
  };
}

export function insightsOf(stats: SessionStat[]): Insight[] {
  const total = stats.reduce((sum, stat) => sum + stat.weight, 0);
  const noLanding = stats
    .filter((s) => s.total >= NOLAND_MIN_TOKENS && s.turns >= NOLAND_MIN_TURNS && s.edits === 0 && s.commits === 0)
    .map((stat) => ({ stat, tokens: stat.total, weight: stat.weight, note: tr("usage.prompt_no_edits_or_commits", { turns: stat.turns }) }));
  const lowCache = stats
    .filter((s) => s.inputSide >= LOWCACHE_MIN_INPUT && s.miss > 0 && s.cacheRead / s.inputSide < LOWCACHE_RATIO)
    .map((stat) => {
      const tokens = Math.max(0, stat.miss - Math.round(stat.inputSide * (1 - LOWCACHE_TARGET)));
      return { stat, tokens, weight: tokens * 1.15, note: tr("usage.read_from_cache", { percent: percent(stat.cacheRead / stat.inputSide) }) };
    });
  const bloat = stats
    .filter((s) => s.heavyExcess > 0 && (s.compacts >= BLOAT_COMPACTS || (s.mainResponses >= BLOAT_MIN_RESPONSES && s.heavyCount / s.mainResponses >= BLOAT_HEAVY_SHARE)))
    .map((stat) => ({ stat, tokens: stat.heavyExcess, weight: stat.heavyExcess * 0.1, note: tr(stat.compacts > 0 ? "usage.compacted_and_heavy_responses" : "usage.heavy_responses", { compacts: stat.compacts, heavy: stat.heavyCount, total: stat.mainResponses }) }));
  const retry = stats
    .filter((s) => s.retryCount >= RETRY_MIN_RESPONSES)
    .map((stat) => ({ stat, tokens: stat.retryTokens, weight: stat.retryWeight, note: tr("usage.tool_failure_response_spent_retrying", { toolErrors: stat.toolErrors, retryCount: stat.retryCount }) }));
  const interrupted = stats
    .filter((s) => s.interrupts > 0 && s.interruptTokens > 0)
    .map((stat) => ({ stat, tokens: stat.interruptTokens, weight: stat.interruptWeight, note: tr(stat.endedInterrupted ? "usage.interrupted_and_ended" : "usage.interrupted", { count: stat.interrupts }) }));
  return [
    build(
      {
        id: "no_landing",
        title: tr("usage.heavy_session_with_no_files_changed"),
        what: tr("usage.it_used_many_tokens_but_edited"),
        rule: tr("usage.at_least_3_million_session_tokens"),
        suggestion: tr("usage.hand_research_to_a_subagent_and"),
      },
      noLanding,
      total,
    ),
    build(
      {
        id: "low_cache",
        title: tr("usage.session_that_used_the_cache_little"),
        what: tr("usage.the_same_content_was_sent_again"),
        rule: tr("usage.at_least_1_million_input_tokens"),
        suggestion: tr("usage.continue_the_same_work_in_one"),
      },
      lowCache,
      total,
    ),
    build(
      {
        id: "context_bloat",
        title: tr("usage.session_whose_conversation_got_too_long"),
        what: tr("usage.every_response_read_more_than_100"),
        rule: tr("usage.compacted_at_least_twice_or_more"),
        suggestion: tr("usage.when_a_piece_of_work_is"),
      },
      bloat,
      total,
    ),
    build(
      {
        id: "retry_loop",
        title: tr("usage.repeated_tool_failures"),
        what: tr("usage.claude_kept_trying_after_a_tool"),
        rule: tr("usage.at_least_3_responses_in_a"),
        suggestion: tr("usage.ask_claude_to_stop_and_explain"),
      },
      retry,
      total,
    ),
    build(
      {
        id: "interrupted",
        title: tr("usage.interrupted_work"),
        what: tr("usage.counts_the_tokens_used_from_the"),
        rule: tr("usage.sessions_with_a_turn_you_interrupted"),
        suggestion: tr("usage.write_down_the_scope_and_when"),
      },
      interrupted,
      total,
    ),
  ]
    .filter((insight): insight is Insight => insight !== null)
    .sort((a, b) => b.share - a.share);
}
