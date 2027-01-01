export const AGENT_NAMES: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
  cursor: "Cursor",
  copilot: "Copilot",
  opencode: "OpenCode",
  qwen: "Qwen Code",
  kimi: "Kimi Code",
  kiro: "Kiro",
  droid: "Droid",
  devin: "Devin",
  grok: "Grok",
  agy: "Antigravity",
  cline: "Cline",
  kilo: "Kilo Code",
  qodercli: "Qoder",
  hermes: "Hermes",
  omp: "OMP",
  mastracode: "MastraCode",
  maki: "Maki",
  muse: "Muse Code",
  pi: "Pi",
  amp: "Amp",
  letta: "Letta Code",
};

const given = new Map<string, string>();

export function setGivenAgentNames(names: { id: string; name: string }[]): void {
  given.clear();
  for (const { id, name } of names) given.set(id, name);
}

const FORKABLE = new Set(["claude", "codex"]);

export function canFork(agent: string | null | undefined): boolean {
  return !agent || FORKABLE.has(agent);
}

export function agentDisplayName(agent: string | null | undefined): string {
  return (agent && (AGENT_NAMES[agent] ?? given.get(agent))) || agent || AGENT_NAMES.claude!;
}
