import { SAME_TOPIC, THIN_TOPIC, letters, plainPrompt, speakerOf, splitQuote, topicPieces, topicShare, type AgentUiAsk } from "@handler/shared";
import { knownName } from "../../options.js";

const TEXT_MAX = 2000;
const SHORT_LINE = 30;
const LINE_MAX = 200;
const TOPIC = 24;
const RECALLED = 0.7;
const QUOTE_HEAD = 80;
const NOT_SAID = /^(?:<(?:local-command|bash)-|\[Request interrupted)/;
const INTERRUPTED = /^\[Request interrupted/;
const LIST_LINE = /^\s*(?:[-*•]|\d+[.)])\s/;
const QUESTION = /[?？]$/;
const REQUEST = /(?:말씀해?|알려|정해|골라|선택해|결정해|답해?|답을|한 ?마디만?)[^.?!]{0,6}\s?주(?:세요|시면|십시오|실|셔야)|정하실|(?:으로|로) 정하시면|정하셔야|(?:답|결정|승인|지시)[을를이]? ?(?:기다리고|기다리겠|기다립|필요합)/;
const OPTIONAL = /정하실 (?:일|것)[은이도]? ?없|하시려면 말씀|필요하시?면|필요 ?없으면|원하시?면|있으(?:시)?면 (?:말씀|알려)|(?:다르|틀리)면/;
const RECALL = /앞서|앞에서|바로 앞|직전에|아직|여전히/;

const REQUEST_EN = /\b(?:let me know|tell me|please (?:choose|pick|confirm|decide|answer|reply|approve)|waiting for your|i need your (?:decision|answer|approval))\b/i;
const OPTIONAL_EN = /\b(?:if you(?:'d|’d| would)? (?:like|want|need|prefer|have)|if (?:that|this|anything|something)|feel free|no (?:decision|answer|action) (?:is )?needed)\b/i;
const RECALL_EN = /\b(?:earlier|previously|as (?:i )?(?:said|mentioned|asked)|above|still)\b/i;

type Block = { type?: string; text?: string };

interface Entry {
  type?: string;
  uuid?: string;
  timestamp?: string;
  parent_tool_use_id?: string | null;
  isSynthetic?: boolean;
  is_meta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string } | null;
  message?: { content?: string | Block[] };
}

export interface Turn {
  asks: AgentUiAsk[];
  since: string | null;
}

interface Asked {
  text: string;
  line: string;
  whole: string;
  core: Set<string>;
  topic: Set<string>;
  all: Set<string>;
}

interface Open {
  id: string;
  uuid: string;
  at: string | null;
  asked: Asked;
  answers: string[];
}

const known = new WeakMap<object, Asked | null>();

function plain(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|~~|`/g, "");
}

function sentences(paragraph: string): string[] {
  return plain(paragraph)
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .flatMap((line) => line.split(/(?<=[.?!？。])\s+/))
    .map((sentence) => sentence.replace(/^\s*(?:#{1,6}|[-*•]|\d+[.)])\s+/, "").trim())
    .filter(Boolean);
}

function asking(sentence: string): boolean {
  const bare = sentence.replace(/「[^」]*」(?=.)/g, "").replace(/[\s*_"'”’)\]]+$/, "");
  return QUESTION.test(bare) || (REQUEST.test(bare) && !OPTIONAL.test(bare)) || (REQUEST_EN.test(bare) && !OPTIONAL_EN.test(bare));
}

export function lastPart(answer: string): string {
  const parts = answer
    .trim()
    .split(/\n[ \t]*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  let from = parts.length - 1;
  while (from > 0 && parts[from]!.split("\n").every((line) => LIST_LINE.test(line) || /^\s{2,}/.test(line))) from -= 1;
  return parts.slice(from).join("\n\n");
}

export function askedPart(answer: string): { text: string; line: string } | null {
  if (/```\s*$/.test(answer)) return null;
  const text = lastPart(answer);
  const said = sentences(text);
  const at = said.findLastIndex(asking);
  if (at < 0) return null;
  const from = at > 0 && said[at]!.length < SHORT_LINE ? at - 1 : at;
  return { text: text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX - 1)}…` : text, line: said.slice(from).join(" ").slice(0, LINE_MAX) };
}

function textOf(content: string | Block[] | undefined): string {
  if (typeof content === "string") return content;
  return (content ?? [])
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n");
}

function saidByUser(entry: Entry, text: string): boolean {
  if (entry.isSynthetic || NOT_SAID.test(plainPrompt(text))) return false;
  if (!text.trim()) return true;
  return speakerOf({ text, origin: entry.origin, isMeta: entry.is_meta, isSummary: entry.isCompactSummary }) === "user";
}

function withoutNames(text: string): string {
  return knownName().toLowerCase().split(/\s+/).filter((name) => name.length > 1).reduce((rest, name) => rest.replaceAll(name, " "), text);
}

function pieces(text: string): Set<string> {
  return topicPieces(withoutNames(text.toLowerCase()));
}

function topicOf(whole: string, text: string): Set<string> {
  const parts = whole.trim().split(/\n[ \t]*\n/);
  let from = parts.length - text.split(/\n[ \t]*\n/).length;
  let topic = pieces(text);
  while (topic.size < TOPIC && from > 0) {
    from -= 1;
    topic = pieces(parts.slice(from).join("\n\n"));
  }
  return topic;
}

function readAsked(whole: string): Asked | null {
  const part = askedPart(whole);
  if (!part) return null;
  const topic = topicOf(whole, part.text);
  const own = pieces(part.line);
  return { ...part, whole, topic, core: own.size < THIN_TOPIC ? topic : own, all: pieces(whole) };
}

export function asksAgain(before: Asked, after: Asked): boolean {
  if (Math.max(topicShare(before.core, after.topic), topicShare(after.core, before.topic)) >= SAME_TOPIC) return true;
  return (RECALL.test(after.line) || RECALL_EN.test(after.line)) && topicShare(after.core, before.all) * RECALLED >= SAME_TOPIC;
}

function answered(asks: Open[], said: string): Open[] {
  const quote = letters(splitQuote(plainPrompt(said)).quote ?? "").slice(0, QUOTE_HEAD);
  if (!quote) return [];
  const left = asks.filter((ask) => !ask.answers.some((answer) => letters(answer).includes(quote)));
  return left.length < asks.length ? left : [];
}

export function userTurn(message: unknown): boolean {
  const entry = message as Entry;
  const content = entry.message?.content;
  if (entry.type !== "user" || entry.parent_tool_use_id || (Array.isArray(content) && content.some((block) => block.type === "tool_result"))) return false;
  return saidByUser(entry, textOf(content));
}

export function typedTurn(messages: { message: unknown }[]): boolean {
  let prompted = false;
  let inside = false;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const entry = messages[i]!.message as Entry;
    if (entry.type === "result" && inside) return false;
    if (entry.parent_tool_use_id || (entry.type !== "assistant" && entry.type !== "user")) continue;
    inside = true;
    const content = entry.message?.content;
    const has = (type: string) => Array.isArray(content) && content.some((block) => block.type === type);
    if (entry.type === "assistant") {
      if (prompted && !has("tool_use")) return false;
      prompted = false;
    } else if (userTurn(entry)) return true;
    else prompted = !has("tool_result");
  }
  return false;
}

export function haltedByUser(messages: { message: unknown }[]): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const entry = messages[i]!.message as Entry;
    if (entry.type !== "user" || entry.parent_tool_use_id) continue;
    if (INTERRUPTED.test(textOf(entry.message?.content))) return true;
    if (userTurn(entry)) return false;
  }
  return false;
}

export function waitsForUser(messages: { message: unknown }[]): boolean {
  return messages.some(({ message }) => userTurn(message)) && readTurn(messages, false).asks.length > 0;
}

function endsWait(entry: Entry): boolean {
  return userTurn(entry) && splitQuote(plainPrompt(textOf(entry.message?.content))).quote === null;
}

export function readTurn(messages: { message: unknown }[], running: boolean, queued: string[] = []): Turn {
  let asks: Open[] = [];
  let since: string | null = null;
  let last: Entry | null = null;
  const finish = () => {
    if (!last) return false;
    const entry = last;
    last = null;
    if (!known.has(entry)) known.set(entry, readAsked(textOf(entry.message?.content)));
    const asked = known.get(entry);
    if (!asked) return true;
    const same = asks.filter((ask) => asksAgain(ask.asked, asked));
    asks = asks.filter((ask) => !same.includes(ask));
    const uuid = entry.uuid ?? "";
    asks.push({ id: same[0]?.id ?? uuid, uuid, at: same[0]?.at ?? entry.timestamp ?? null, asked, answers: [...same.flatMap((ask) => ask.answers), asked.whole] });
    return true;
  };
  const start = messages.findLastIndex((item) => endsWait(item.message as Entry));
  for (const { message } of messages.slice(Math.max(0, start))) {
    const entry = message as Entry;
    if (entry.type === "result") {
      finish();
      since = null;
      continue;
    }
    if (entry.parent_tool_use_id || (entry.type !== "assistant" && entry.type !== "user")) continue;
    const content = entry.message?.content;
    const has = (type: string) => Array.isArray(content) && content.some((block) => block.type === type);
    const text = textOf(content);
    if (entry.type === "assistant") {
      if (has("tool_use")) last = null;
      else if (text.trim()) last = entry;
    } else if (!has("tool_result")) {
      if (INTERRUPTED.test(text)) last = null;
      else if (finish()) since = null;
      if (saidByUser(entry, text)) {
        asks = answered(asks, text);
        since = null;
      }
    }
    since ??= entry.timestamp ?? null;
  }
  if (!running) finish();
  for (const text of queued) asks = answered(asks, text);
  return { asks: asks.map(({ id, uuid, at, asked }) => ({ id, uuid, at, text: asked.text, line: asked.line })), since: running ? since : null };
}
