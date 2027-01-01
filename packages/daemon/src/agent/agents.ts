import { readEnv } from "@handler/shared";

export type Agent =
  | "pi"
  | "claude"
  | "codex"
  | "gemini"
  | "cursor"
  | "devin"
  | "agy"
  | "cline"
  | "omp"
  | "mastracode"
  | "opencode"
  | "copilot"
  | "kimi"
  | "kiro"
  | "droid"
  | "amp"
  | "grok"
  | "hermes"
  | "kilo"
  | "qodercli"
  | "qwen"
  | "letta"
  | "maki"
  | "muse";

export type AgentState = "idle" | "working" | "blocked" | "unknown";

export const ALL_AGENTS: Agent[] = [
  "pi", "claude", "codex", "gemini", "cursor", "devin", "agy", "cline", "omp", "mastracode", "opencode", "copilot",
  "kimi", "kiro", "droid", "amp", "grok", "hermes", "kilo", "qodercli", "qwen", "letta", "maki", "muse",
];

export const SCREEN_MANIFEST_AGENTS: Agent[] = [
  "pi", "claude", "codex", "gemini", "cursor", "devin", "agy", "cline", "opencode", "copilot", "kimi", "kiro",
  "droid", "amp", "grok", "hermes", "kilo", "qodercli", "qwen", "letta", "maki", "muse",
];

const EXECUTABLES: Partial<Record<Agent, string>> = { cursor: "cursor-agent", kiro: "kiro-cli" };

export function interactiveAgentExecutable(agent: Agent): string {
  return EXECUTABLES[agent] ?? agent;
}

const ALIASES: Record<string, Agent> = {
  pi: "pi",
  claude: "claude",
  "claude-code": "claude",
  codex: "codex",
  gemini: "gemini",
  cursor: "cursor",
  "cursor-agent": "cursor",
  devin: "devin",
  "devin-cli": "devin",
  "devin cli": "devin",
  agy: "agy",
  antigravity: "agy",
  "antigravity-cli": "agy",
  cline: "cline",
  ".cline": "cline",
  omp: "omp",
  mastracode: "mastracode",
  "mastra-code": "mastracode",
  "mastra code": "mastracode",
  opencode: "opencode",
  opencode2: "opencode",
  "open-code": "opencode",
  copilot: "copilot",
  "github-copilot": "copilot",
  ghcs: "copilot",
  kimi: "kimi",
  "kimi-code": "kimi",
  "kimi code": "kimi",
  kiro: "kiro",
  "kiro-cli": "kiro",
  droid: "droid",
  amp: "amp",
  "amp-local": "amp",
  grok: "grok",
  "grok-build": "grok",
  hermes: "hermes",
  "hermes-agent": "hermes",
  kilo: "kilo",
  "kilo-code": "kilo",
  "kilo code": "kilo",
  qodercli: "qodercli",
  qoderclicn: "qodercli",
  qoder: "qodercli",
  qodercn: "qodercli",
  qwen: "qwen",
  "qwen-code": "qwen",
  "qwen code": "qwen",
  letta: "letta",
  "letta-code": "letta",
  "letta code": "letta",
  maki: "maki",
  muse: "muse",
  "muse-code": "muse",
  "muse-cli": "muse",
};

export function pathBasename(path: string): string {
  const parts = path.split(/[/\\]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? path;
}

export function normalizedAgentLookupName(name: string): string {
  let lower = name.trim().toLowerCase();
  for (const suffix of [".exe", ".cmd", ".bat", ".ps1", ".js"]) {
    if (lower.endsWith(suffix)) {
      lower = lower.slice(0, -suffix.length);
      break;
    }
  }
  return lower;
}

function isMuseVersionedBinary(name: string): boolean {
  const base = pathBasename(name);
  return base.startsWith("muse-bin-") && /^[0-9]/.test(base.slice("muse-bin-".length));
}

function lookupAgent(name: string): Agent | null {
  const base = pathBasename(name);
  const found = ALIASES[base];
  if (found) return found;
  return isMuseVersionedBinary(base) ? "muse" : null;
}

export function parseAgentLabel(label: string): Agent | null {
  const name = normalizedAgentLookupName(label);
  const canonical = lookupAgent(name);
  if (canonical && canonical === name) return canonical;
  return lookupAgent(name);
}

export interface ForegroundProcess {
  pid: number;
  name: string;
  argv0: string | null;
  argv: string[] | null;
  cmdline: string | null;
}

export interface ForegroundJob {
  processGroupId: number;
  processes: ForegroundProcess[];
}

function isPythonRuntime(name: string): boolean {
  if (name === "python") return true;
  if (!name.startsWith("python")) return false;
  const version = name.slice("python".length);
  return version.length > 0 && version.split(".").every((part) => /^[0-9]+$/.test(part));
}

function isGenericRuntimeOrShell(name: string): boolean {
  const base = normalizedAgentLookupName(pathBasename(name));
  return isPythonRuntime(base) || ["sh", "bash", "zsh", "fish", "tmux", "node", "bun", "cmd", "powershell", "pwsh"].includes(base);
}

const VALUE_OPTIONS = ["-r", "--require", "--loader", "--import", "--experimental-loader", "--inspect-port", "-W", "-X", "-S", "-L", "-o"];

function flagMatches(arg: string, flags: string[]): boolean {
  return flags.some(
    (flag) =>
      arg === flag ||
      (flag.startsWith("-") && !flag.startsWith("--") && arg.startsWith(flag) && arg.length > flag.length) ||
      (flag.startsWith("--") && arg.startsWith(`${flag}=`)),
  );
}

function scriptArgAgentName(argv: string[], evalFlags: string[], moduleFlags: string[]): string | null {
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") return i + 1 < argv.length ? agentNameFromPathToken(argv[i + 1]!) : null;
    if (flagMatches(arg, evalFlags) || flagMatches(arg, moduleFlags)) return null;
    if (arg.startsWith("-")) {
      if (VALUE_OPTIONS.includes(arg)) i++;
      continue;
    }
    return agentNameFromPathToken(arg);
  }
  return null;
}

function wrappedAgentNameFromRuntimeArgv(runtime: string, argv: string[] | null): string | null {
  if (!argv) return null;
  const runtimeName = normalizedAgentLookupName(pathBasename(runtime));
  if (runtimeName === "node" || runtimeName === "bun") return scriptArgAgentName(argv, ["-e", "--eval", "-p", "--print"], []);
  if (isPythonRuntime(runtimeName)) return scriptArgAgentName(argv, ["-c"], ["-m"]);
  if (["sh", "bash", "zsh", "fish"].includes(runtimeName)) return scriptArgAgentName(argv, ["-c"], []);
  return null;
}

function agentNameFromBasename(base: string): string | null {
  const agent = parseAgentLabel(base);
  return agent;
}

function agentNameFromKnownPackagePath(path: string): string | null {
  const raw = path.split(/[/\\]/).filter((part) => part.length > 0);
  const endsWith = (suffix: string[]) =>
    raw.length >= suffix.length && raw.slice(raw.length - suffix.length).every((part, i) => part.toLowerCase() === suffix[i]!.toLowerCase());
  if (endsWith(["node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js"]) || endsWith(["node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js"])) return "pi";
  if (endsWith(["node_modules", "@oh-my-pi", "pi-coding-agent", "dist", "cli.js"])) return "omp";
  if (endsWith(["node_modules", "@moonshot-ai", "kimi-code", "dist", "main.mjs"])) return "kimi";
  const parts = raw.map(normalizedAgentLookupName);
  for (let i = 0; i + 5 <= parts.length; i++) {
    if (parts.slice(i, i + 5).join("/") === "node_modules/@qwen-code/qwen-code/dist/index") return "qwen";
  }
  for (let i = 0; i + 4 <= parts.length; i++) {
    const window = parts.slice(i, i + 4).join("/");
    if (window === "node_modules/mastracode/dist/cli") return "mastracode";
    if (window === "node_modules/@letta-ai/letta-code/letta") return "letta";
  }
  return null;
}

export function agentNameFromPathToken(token: string): string | null {
  const trimmed = token.replace(/^["']+|["']+$/g, "");
  if (trimmed.length === 0 || trimmed.startsWith("-")) return null;
  return agentNameFromBasename(pathBasename(trimmed)) ?? agentNameFromKnownPackagePath(trimmed);
}

export function normalizedProcessName(process: ForegroundProcess): string {
  const effective = process.argv0 ?? process.name;
  const lowerEffective = effective.toLowerCase();
  if (isGenericRuntimeOrShell(lowerEffective)) {
    const wrapped = wrappedAgentNameFromRuntimeArgv(lowerEffective, process.argv);
    if (wrapped) return wrapped;
  }
  if (parseAgentLabel(effective)) return effective;
  const runtime = process.argv?.[0];
  if (runtime) {
    const runtimeName = normalizedAgentLookupName(pathBasename(runtime));
    if (runtimeName === "node" || runtimeName === "bun") {
      const wrapped = wrappedAgentNameFromRuntimeArgv(runtime, process.argv);
      if (wrapped && ["qwen", "cline", "letta"].includes(parseAgentLabel(wrapped) ?? "")) return wrapped;
    }
  }
  const fromArgv0 = process.argv?.[0] ? agentNameFromPathToken(process.argv[0]) : null;
  if (fromArgv0) return fromArgv0;
  const first = (process.cmdline ?? "").split(/\s+/).filter(Boolean)[0];
  const fromCmdline = first ? agentNameFromPathToken(first) : null;
  if (fromCmdline) return fromCmdline;
  return effective;
}

const LETTA_NON_INTERACTIVE = [
  "-p", "--print", "--prompt", "--json", "--stream-json", "--run", "--disable-memory-guard", "--output-format",
  "--input-format", "--include-partial-messages", "--from-agent", "--environment", "--env", "--pre-load-skills",
  "--tags", "--ephemeral", "--stateless", "--max-turns", "--memfs-startup", "-h", "--help", "-v", "--version",
  "--info", "--update", "--upgrade",
];

function isInteractiveLettaProcess(process: ForegroundProcess): boolean {
  const argv = process.argv ?? (process.cmdline ?? "").split(/\s+/).filter(Boolean).map((arg) => arg.replace(/^['"]+|['"]+$/g, ""));
  if (argv.length === 0) return true;
  let start = 0;
  if (agentNameFromPathToken(argv[0]!) === "letta") start = 1;
  else {
    for (let i = 1; i < argv.length; i++) {
      if (agentNameFromPathToken(argv[i]!) === "letta") {
        start = i + 1;
        break;
      }
    }
  }
  const args = argv.slice(start);
  if (args.some((arg) => LETTA_NON_INTERACTIVE.includes(arg.split("=")[0]!))) return false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--backend") {
      i++;
      continue;
    }
    if (args[i]!.startsWith("--backend=")) continue;
    return args[i]!.startsWith("-");
  }
  return true;
}

function processPriority(process: ForegroundProcess, normalizedName: string): number {
  const lower = normalizedName.toLowerCase();
  if (lower !== process.name.toLowerCase()) return 3;
  if (!isGenericRuntimeOrShell(lower)) return 2;
  return 1;
}

export function identifyAgentProcessInJob(job: ForegroundJob): { agent: Agent; name: string; pid: number } | null {
  const leader = job.processes.find((p) => p.pid === job.processGroupId);
  if (leader) {
    const candidate = normalizedProcessName(leader);
    const agent = parseAgentLabel(candidate);
    if (agent && (agent !== "letta" || isInteractiveLettaProcess(leader))) return { agent, name: candidate, pid: leader.pid };
  }
  let best: { score: number; agent: Agent; name: string; pid: number } | null = null;
  for (const process of job.processes) {
    const candidate = normalizedProcessName(process);
    const agent = parseAgentLabel(candidate);
    if (!agent) continue;
    if (agent === "letta" && !isInteractiveLettaProcess(process)) continue;
    const score = processPriority(process, candidate);
    if (!best || score > best.score) best = { score, agent, name: candidate, pid: process.pid };
  }
  return best ? { agent: best.agent, name: best.name, pid: best.pid } : null;
}

export function parseAgentEnvHint(environ: string[]): Agent | null {
  const hint = readEnv("AGENT", Object.fromEntries(environ.map((entry) => [entry.split("=", 1)[0]!, entry.slice(entry.indexOf("=") + 1)])));
  return hint === undefined ? null : parseAgentLabel(hint);
}
