import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { os } from "@handler/shared";
import { agentDisplayName, type AgentUiProvider } from "@handler/shared";
import type { AgentLink, LinkConfig, LinkHost } from "@handler/shared/agent-link";
import type { Agent } from "../agents.js";
import { AGENT_FILES, type AgentFiles } from "./agent-files.js";

export type LinkKind = "claude" | "codex" | "pi" | "acp";

export interface Provider {
  agent: Agent;
  name: string;
  cli: string;
  link: LinkKind;
  command: string;
  args: string[];
  login: string | null;
  install: string;
  adapter: string | null;
  env?: Record<string, string>;
  files?: AgentFiles;
  connect?: (config: LinkConfig, host: LinkHost) => AgentLink;
}

const ENV: Record<string, Record<string, string>> = { muse: { MUSE_EXPERIMENTAL_ACP: "on" } };

type Row = [agent: Agent, cli: string, link: LinkKind, args: string[], login: string | null, install: string, adapter?: { command: string; install: string }];

const ROWS: Row[] = [
  ["claude", "claude", "claude", [], "claude auth login", "https://code.claude.com/docs"],
  ["codex", "codex", "codex", ["app-server"], "codex login", "https://developers.openai.com/codex/cli"],
  ["gemini", "gemini", "acp", ["--acp"], null, "https://geminicli.com/docs/get-started/installation/"],
  ["cursor", "cursor-agent", "acp", ["acp"], null, "https://cursor.com/cli"],
  ["copilot", "copilot", "acp", ["--acp"], null, "https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli"],
  ["opencode", "opencode", "acp", ["acp"], "opencode auth login", "https://opencode.ai/docs"],
  ["qwen", "qwen", "acp", ["--acp"], null, "https://qwenlm.github.io/qwen-code-docs/en/users/overview"],
  ["kimi", "kimi", "acp", ["acp"], "kimi login", "https://moonshotai.github.io/kimi-code/"],
  ["kiro", "kiro-cli", "acp", ["acp"], "kiro-cli login", "https://kiro.dev/docs/cli/"],
  ["droid", "droid", "acp", ["exec", "--output-format", "acp"], null, "https://factory.com/product/cli"],
  ["devin", "devin", "acp", ["acp"], "devin auth login", "https://docs.devin.ai/cli"],
  ["grok", "grok", "acp", ["agent", "stdio"], null, "https://x.ai/cli"],
  ["agy", "agy", "acp", ["acp"], null, "https://antigravity.google/docs"],
  ["cline", "cline", "acp", ["--acp"], "cline auth", "https://docs.cline.bot/cline-cli/installation"],
  ["kilo", "kilo", "acp", ["acp"], null, "https://kilo.ai/docs/cli"],
  ["qodercli", "qodercli", "acp", ["--acp"], "qodercli login", "https://qoder.com/cli"],
  ["hermes", "hermes", "acp", ["acp"], null, "https://github.com/NousResearch/hermes-agent"],
  ["omp", "omp", "acp", ["acp"], null, "https://omp.sh"],
  ["mastracode", "mastracode", "acp", ["--acp"], "mastracode login", "https://code.mastra.ai"],
  ["maki", "maki", "acp", ["acp"], null, "https://maki.sh"],
  ["muse", "muse", "acp", ["acp"], null, "https://dev.meta.ai/docs/muse-code"],
  ["pi", "pi", "pi", ["--mode", "rpc"], null, "https://pi.dev"],
  ["amp", "amp", "acp", [], "amp login", "https://ampcode.com/docs", { command: "amp-acp", install: "https://github.com/tao12345666333/amp-acp" }],
  ["letta", "letta", "acp", [], null, "https://docs.letta.com/platform/cli", { command: "letta-acp", install: "https://docs.letta.com/platform/acp" }],
];

export const PROVIDERS: Provider[] = ROWS.map(([agent, cli, link, args, login, install, adapter]) => ({
  agent,
  name: agentDisplayName(agent),
  cli,
  link,
  command: adapter?.command ?? cli,
  args,
  login,
  install,
  adapter: adapter?.install ?? null,
  env: ENV[agent],
  files: AGENT_FILES[agent],
}));

const BY_AGENT = new Map(PROVIDERS.map((provider) => [provider.agent, provider]));

const added = new Map<string, Provider>();
const addedListeners = new Set<(agent: string) => void>();

export function onProviderAdded(listener: (agent: string) => void): () => void {
  addedListeners.add(listener);
  return () => void addedListeners.delete(listener);
}

export function addProvider(provider: Omit<Provider, "agent" | "cli" | "adapter"> & { agent: string }): () => void {
  const agent = provider.agent as Agent;
  if (BY_AGENT.has(agent) || added.has(agent)) throw new Error(`agent '${agent}' is already known`);
  const made: Provider = { ...provider, agent, cli: provider.command, adapter: null };
  added.set(agent, made);
  for (const listener of addedListeners) listener(agent);
  return () => void (added.get(agent) === made && added.delete(agent));
}

export function providerOf(agent: string): Provider | null {
  const own = added.get(agent);
  if (own) return own;
  return BY_AGENT.get(agent as Agent) ?? null;
}

const HOME_BINS = [".local/bin", "bin", ".bun/bin", ".cargo/bin", ".opencode/bin", ".npm-global/bin"];
const SHARED_BINS = ["/opt/homebrew/bin", "/usr/local/bin"];

function runs(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findProgram(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const home = env.HOME ?? homedir();
  if (isAbsolute(command)) return runs(command) ? command : null;
  if (os.name === "windows") return os.findProgram(command, { ...env, PATH: [env.PATH, ...HOME_BINS.map((dir) => join(home, dir))].filter(Boolean).join(delimiter) });
  const dirs = [...(env.PATH ?? "").split(":").filter(Boolean), ...HOME_BINS.map((dir) => join(home, dir)), ...SHARED_BINS];
  return dirs.map((dir) => join(dir, command)).find(runs) ?? null;
}

export function viewOf(provider: Provider, find: (command: string) => string | null): AgentUiProvider["view"] {
  if (find(provider.command)) return "chat";
  return find(provider.cli) ? "terminal" : "missing";
}

export function listProviders(find: (command: string) => string | null): AgentUiProvider[] {
  return [...PROVIDERS, ...added.values()].map((provider) => ({ agent: provider.agent, name: provider.name, view: viewOf(provider, find), install: provider.install, adapter: provider.command === provider.cli ? null : provider.command }));
}
