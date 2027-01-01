import { tr } from "@handler/shared/i18n";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sessionDataDir } from "@handler/shared";

export interface TeamRules {
  prompt: string | null;
  rules: string | null;
  covered: boolean;
}

export interface HandedRules {
  system: string | null;
  told: string | null;
  boundary: string | null;
  hooked: string | null;
}

const NONE = "none";
const SHOWN_WHOLE = 10_000;

interface Sent {
  type?: string;
  parent_tool_use_id?: string | null;
  isSynthetic?: boolean;
  origin?: { kind?: string } | null;
  message?: { content?: string | { type?: string; text?: string }[] };
}

export function ruleMark(rules: string | null): string {
  return rules ? createHash("sha256").update(rules).digest("hex").slice(0, 16) : NONE;
}

export function noRules(): HandedRules {
  return { system: null, told: null, boundary: null, hooked: null };
}

export function openedWith(before: HandedRules, team: TeamRules, asked: boolean): HandedRules {
  return { ...before, hooked: null, system: asked && team.covered && team.rules ? ruleMark(team.rules) : null };
}

export function summarized(handed: HandedRules, boundary: string | null): HandedRules {
  if (boundary !== null && boundary === handed.boundary) return handed;
  return { ...handed, told: null, boundary };
}

export function handover(handed: HandedRules, rules: string | null): { text: string; mark: string } | null {
  const now = ruleMark(rules);
  if ((handed.told ?? handed.system ?? NONE) === now) return null;
  const text = rules ? `${tr("agent.workspace_rules_on")}\n\n${rules}` : tr("agent.workspace_rules_off");
  return { mark: now, text: text.length > SHOWN_WHOLE ? `${tr("agent.workspace_rules_cut")}\n${text}` : text };
}

function flat(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function textSent(message: unknown): string | null {
  const { type, parent_tool_use_id: parent, isSynthetic, message: inner } = message as Sent;
  if (type !== "user" || parent || isSynthetic) return null;
  const content = inner?.content ?? "";
  if (typeof content === "string") return flat(content);
  if (content.some((block) => block.type === "tool_result")) return null;
  return flat(content.findLast((block) => block.type === "text")?.text ?? "");
}

export function typedPrompt(sent: unknown[], prompt: string): boolean {
  const wanted = flat(prompt);
  const said = sent.flatMap((message) => {
    const text = textSent(message);
    return text === null ? [] : [{ text, human: (message as Sent).origin?.kind === "human" }];
  });
  for (let last = said.length - 1; last >= 0; last -= 1) {
    let joined = "";
    let human = false;
    for (let at = last; at >= 0; at -= 1) {
      joined = `${said[at]!.text} ${joined}`.trim();
      if (!wanted.endsWith(joined)) break;
      human ||= said[at]!.human;
      if (joined === wanted) return human;
    }
  }
  return false;
}

function rulesPath(sessionId: string): string {
  return join(sessionDataDir(), "agent-rules", `${sessionId}.json`);
}

export function loadRules(sessionId: string | null): HandedRules | null {
  if (!sessionId) return null;
  try {
    return { ...noRules(), ...(JSON.parse(readFileSync(rulesPath(sessionId), "utf8")) as Partial<HandedRules>) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error(`rules ${sessionId}: ${(err as Error).message}`);
    return null;
  }
}

export function saveRules(sessionId: string, handed: HandedRules): void {
  const path = rulesPath(sessionId);
  try {
    if (handed.system === null && handed.told === null && handed.hooked === null) {
      rmSync(path, { force: true });
      return;
    }
    mkdirSync(join(sessionDataDir(), "agent-rules"), { recursive: true });
    writeFileSync(`${path}.tmp`, `${JSON.stringify(handed)}\n`, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  } catch (err) {
    console.error(`rules ${sessionId}: ${(err as Error).message}`);
  }
}
