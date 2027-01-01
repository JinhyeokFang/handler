import { isAbsolute } from "node:path";
import { AGENT_SOURCE, agentSource } from "@handler/shared";
import { leafPaneIds, type AgentResumeRef, type AgentSessionRef, type PaneState, type SessionState } from "./state.js";

const MAX_SESSION_ID_LEN = 512;
const MAX_SESSION_PATH_LEN = 4096;
const MAX_RESUME_ARGS = 64;
const MAX_RESUME_ARGV_BYTES = 8192;

const OFFICIAL_AGENTS: Record<string, string> = {
  claude: "claude",
  codex: "codex",
  copilot: "copilot",
  devin: "devin",
  droid: "droid",
  kimi: "kimi",
  omp: "omp",
  mastracode: "mastracode",
  pi: "pi",
  hermes: "hermes",
  opencode: "opencode",
  qodercli: "qodercli",
  qwen: "qwen",
  kilo: "kilo",
  cursor: "cursor",
  antigravity_cli: "agy",
  grok: "grok",
  letta: "letta",
};

export interface AgentResumePlan {
  paneId: string;
  agent: string;
  argv: string[];
  dedupeKey: string;
}

function officialKind(source: string, agent: string): string | null {
  const given = agentSource(source);
  if (!given.startsWith(AGENT_SOURCE)) return null;
  const kind = given.slice(AGENT_SOURCE.length);
  return OFFICIAL_AGENTS[kind] === agent ? kind : null;
}

function validSessionId(value: string): boolean {
  return value.length > 0 && value.length <= MAX_SESSION_ID_LEN && !/[\u0000-\u001f\u007f]/.test(value);
}

function validSessionPath(value: string): boolean {
  return value.length > 0 && value.length <= MAX_SESSION_PATH_LEN && !/[\u0000-\u001f\u007f]/.test(value) && isAbsolute(value);
}

export function validateResumeArgv(argv: string[]): boolean {
  const command = argv[0];
  if (command === undefined) return false;
  if (argv.length > MAX_RESUME_ARGS) return false;
  if (argv.reduce((n, a) => n + Buffer.byteLength(a), 0) > MAX_RESUME_ARGV_BYTES) return false;
  if (argv.some((a) => /[\u0000-\u001f\u007f-\u009f]/.test(a))) return false;
  if (argv.some((a) => a.includes("'"))) return false;
  return command.length > 0 && !command.startsWith("-") && /^[A-Za-z0-9_.-]+$/.test(command);
}

export function sessionResumeArgv(session: AgentSessionRef): string[] | null {
  const kind = officialKind(session.source, session.agent);
  if (!kind) return null;
  const value = session.value;
  if (session.kind === "path") {
    if (!validSessionPath(value) || (kind !== "pi" && kind !== "omp")) return null;
  } else if (!validSessionId(value)) {
    return null;
  }
  switch (kind) {
    case "claude":
      return ["claude", "--resume", value];
    case "codex":
      return ["codex", "resume", value];
    case "copilot":
      return ["copilot", `--resume=${value}`];
    case "devin":
    case "droid":
    case "hermes":
    case "qodercli":
    case "qwen":
    case "grok":
      return [kind, "--resume", value];
    case "kimi":
    case "pi":
    case "opencode":
    case "kilo":
      return [kind, "--session", value];
    case "mastracode":
      return ["mastracode", "--thread", value];
    case "omp":
      return ["omp", `--resume=${value}`];
    case "cursor":
      return ["cursor-agent", "--resume", value];
    case "antigravity_cli":
      return ["agy", "--conversation", value];
    case "letta":
      if (value.startsWith("default:")) {
        const agentId = value.slice("default:".length);
        return agentId ? ["letta", "--conversation", "default", "--agent", agentId] : null;
      }
      return ["letta", "--conversation", value];
    default:
      return null;
  }
}

function sessionDedupeKey(session: AgentSessionRef): string {
  return `${session.source}\u0000${session.agent}\u0000${session.kind === "path" ? "Path" : "Id"}\u0000${session.value}`;
}

function resumeDedupeKey(resume: AgentResumeRef, cwd: string): string {
  return `${resume.source}\u0000${resume.agent}\u0000${cwd}\u0000argv\u0000${resume.argv.join("\u0000")}`;
}

function planForPane(pane: PaneState): AgentResumePlan | null {
  if (pane.agentResume && validateResumeArgv(pane.agentResume.argv)) {
    return { paneId: pane.id, agent: pane.agentResume.agent, argv: pane.agentResume.argv, dedupeKey: resumeDedupeKey(pane.agentResume, pane.cwd) };
  }
  if (pane.agentSession) {
    const argv = sessionResumeArgv(pane.agentSession);
    if (argv) return { paneId: pane.id, agent: pane.agentSession.agent, argv, dedupeKey: sessionDedupeKey(pane.agentSession) };
  }
  return null;
}

export function planAgentResumes(state: SessionState): AgentResumePlan[] {
  const plans: AgentResumePlan[] = [];
  const seen = new Set<string>();
  for (const workspace of state.workspaces) {
    for (const tab of workspace.tabs) {
      for (const id of leafPaneIds(tab.root)) {
        const pane = state.panes.get(id);
        if (!pane || pane.restoreError) continue;
        const plan = planForPane(pane);
        if (!plan) continue;
        if (seen.has(plan.dedupeKey)) {
          pane.agentSession = null;
          pane.agentResume = null;
          if (pane.kind === "agent") pane.kind = "terminal";
          continue;
        }
        seen.add(plan.dedupeKey);
        plans.push(plan);
      }
    }
  }
  return plans;
}

export function shellQuote(value: string): string {
  if (value.length === 0) return "''";
  if (/^[A-Za-z0-9_\-./:@%+=]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function shellCommandFromArgv(argv: string[]): string {
  return argv.map(shellQuote).join(" ");
}

export interface ResumeTarget {
  readonly adopted: boolean;
  readonly exited: boolean;
  readonly revision: number;
  write(data: string): void;
}

const PROMPT_POLL_MS = 50;
const PROMPT_QUIET_MS = 250;
const PROMPT_WAIT_MS = 10_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitForPrompt(terminal: ResumeTarget): Promise<void> {
  const deadline = Date.now() + PROMPT_WAIT_MS;
  let revision = terminal.revision;
  let changedAt = Date.now();
  while (Date.now() < deadline && !terminal.exited) {
    await sleep(PROMPT_POLL_MS);
    if (terminal.revision !== revision) {
      revision = terminal.revision;
      changedAt = Date.now();
    } else if (revision > 0 && Date.now() - changedAt >= PROMPT_QUIET_MS) return;
  }
}

export async function startAgentResumes(plans: AgentResumePlan[], terminalFor: (paneId: string) => ResumeTarget | undefined, delayMs: number, submit = true): Promise<number> {
  const waiting = plans.filter((plan) => {
    const terminal = terminalFor(plan.paneId);
    return terminal !== undefined && !terminal.adopted;
  });
  const started = await Promise.all(
    waiting.map(async (plan, index) => {
      if (index > 0 && delayMs > 0) await sleep(index * delayMs);
      const terminal = terminalFor(plan.paneId);
      if (!terminal) return false;
      await waitForPrompt(terminal);
      if (terminal.exited || terminalFor(plan.paneId) !== terminal) return false;
      terminal.write(`${shellCommandFromArgv(plan.argv)}${submit ? "\r" : ""}`);
      return true;
    }),
  );
  return started.filter(Boolean).length;
}
