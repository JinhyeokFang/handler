import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentUiConfigFile, AgentUiMemoryFile } from "@handler/shared";

export type ConfigKind = AgentUiConfigFile["kind"];

export interface AgentFiles {
  home?: [variable: string, folder: string];
  instructions: string[];
  config: [kind: ConfigKind, path: string][];
}

const AGENTS = ["AGENTS.md"];

export const AGENT_FILES: Record<string, AgentFiles> = {
  codex: { home: ["CODEX_HOME", "~/.codex"], instructions: ["~/.codex/AGENTS.md", ...AGENTS], config: [["settings", "~/.codex/config.toml"], ["settings", ".codex/config.toml"], ["hooks", "~/.codex/hooks.json"], ["hooks", ".codex/hooks.json"]] },
  gemini: { instructions: ["~/.gemini/GEMINI.md", "GEMINI.md"], config: [["settings", "~/.gemini/settings.json"], ["settings", ".gemini/settings.json"]] },
  opencode: { instructions: ["~/.config/opencode/AGENTS.md", ...AGENTS], config: [["settings", "~/.config/opencode/opencode.json"], ["settings", "opencode.json"]] },
  cursor: { instructions: AGENTS, config: [["mcp", "~/.cursor/mcp.json"], ["mcp", ".cursor/mcp.json"], ["hooks", "~/.cursor/hooks.json"], ["hooks", ".cursor/hooks.json"], ["permissions", "~/.cursor/permissions.json"]] },
  copilot: { home: ["COPILOT_HOME", "~/.copilot"], instructions: ["~/.copilot/copilot-instructions.md", ".github/copilot-instructions.md", ...AGENTS], config: [["mcp", "~/.copilot/mcp-config.json"], ["mcp", ".github/mcp.json"]] },
  qwen: { home: ["QWEN_HOME", "~/.qwen"], instructions: ["~/.qwen/QWEN.md", "QWEN.md"], config: [["settings", "~/.qwen/settings.json"], ["settings", ".qwen/settings.json"]] },
  kimi: { home: ["KIMI_CODE_HOME", "~/.kimi-code"], instructions: AGENTS, config: [["settings", "~/.kimi-code/config.toml"], ["settings", ".kimi-code/local.toml"], ["mcp", "~/.kimi-code/mcp.json"], ["mcp", ".kimi-code/mcp.json"]] },
  kiro: { instructions: AGENTS, config: [["permissions", "~/.kiro/settings/permissions.yaml"], ["mcp", "~/.kiro/settings/mcp.json"], ["mcp", ".kiro/settings/mcp.json"]] },
  droid: { instructions: AGENTS, config: [["settings", "~/.factory/settings.json"], ["settings", ".factory/settings.json"], ["mcp", "~/.factory/mcp.json"], ["mcp", ".factory/mcp.json"], ["hooks", "~/.factory/hooks.json"], ["hooks", ".factory/hooks.json"]] },
  devin: { instructions: ["~/.config/devin/AGENTS.md", ...AGENTS], config: [["settings", "~/.config/devin/config.json"], ["settings", ".devin/config.json"], ["mcp", "~/.config/devin/mcp_config.json"], ["mcp", ".devin/mcp_config.json"], ["hooks", ".devin/hooks.v1.json"]] },
  grok: { home: ["GROK_HOME", "~/.grok"], instructions: AGENTS, config: [["settings", "~/.grok/config.toml"], ["settings", ".grok/config.toml"]] },
  agy: { instructions: ["~/.gemini/AGENTS.md", ...AGENTS], config: [["settings", "~/.gemini/antigravity-cli/settings.json"], ["hooks", "~/.gemini/config/hooks.json"], ["hooks", ".agents/hooks.json"], ["mcp", "~/.gemini/config/mcp_config.json"], ["mcp", ".agents/mcp_config.json"]] },
  cline: { instructions: ["~/.agents/AGENTS.md", ...AGENTS], config: [["settings", "~/.cline/data/settings/global-settings.json"], ["mcp", "~/.cline/data/settings/cline_mcp_settings.json"]] },
  kilo: { instructions: AGENTS, config: [["settings", "~/.config/kilo/kilo.jsonc"]] },
  qodercli: { instructions: ["~/.qoder/AGENTS.md", ...AGENTS], config: [["settings", "~/.qoder/settings.json"], ["settings", ".qoder/settings.json"]] },
  hermes: { home: ["HERMES_HOME", "~/.hermes"], instructions: AGENTS, config: [["settings", "~/.hermes/config.yaml"]] },
  omp: { instructions: ["~/.omp/agent/AGENTS.md", ...AGENTS], config: [["settings", "~/.omp/agent/config.yml"], ["settings", ".omp/config.yml"], ["mcp", "~/.omp/agent/mcp.json"], ["mcp", ".omp/mcp.json"]] },
  mastracode: { instructions: AGENTS, config: [["mcp", "~/.mastracode/mcp.json"], ["mcp", ".mastracode/mcp.json"], ["hooks", "~/.mastracode/hooks.json"], ["hooks", ".mastracode/hooks.json"]] },
  maki: { instructions: ["~/.config/maki/AGENTS.md", ...AGENTS], config: [["settings", "~/.config/maki/init.lua"], ["permissions", "~/.config/maki/permissions.toml"], ["permissions", ".maki/permissions.toml"]] },
  muse: { instructions: AGENTS, config: [["settings", "~/.config/muse/settings.json"]] },
  pi: { home: ["PI_CODING_AGENT_DIR", "~/.pi/agent"], instructions: AGENTS, config: [["settings", "~/.pi/agent/settings.json"], ["settings", ".pi/settings.json"], ["mcp", "~/.pi/agent/mcp.json"], ["mcp", ".pi/mcp.json"]] },
  amp: { instructions: AGENTS, config: [["settings", "~/.config/amp/settings.json"], ["settings", ".amp/settings.json"]] },
  letta: { instructions: [], config: [["settings", "~/.letta/settings.json"], ["settings", ".letta/settings.json"]] },
};

function placed(path: string, cwd: string, files: AgentFiles, env: Record<string, string | undefined>): string {
  const [variable = "", folder = ""] = files.home ?? [];
  const own = env[variable];
  if (own && path.startsWith(`${folder}/`)) return join(own, path.slice(folder.length + 1));
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : join(cwd, path);
}

const scopeOf = (path: string): "user" | "project" => (path.startsWith("~/") ? "user" : "project");

export function instructionFiles(files: AgentFiles, cwd: string, env: Record<string, string | undefined>): AgentUiMemoryFile[] {
  return files.instructions.map((given) => {
    const path = placed(given, cwd, files, env);
    return { scope: scopeOf(given), path, exists: existsSync(path), writable: true, imported_by: null, excluded: false };
  });
}

export function configFiles(files: AgentFiles, cwd: string, env: Record<string, string | undefined>): AgentUiConfigFile[] {
  return files.config.map(([kind, given]) => {
    const path = placed(given, cwd, files, env);
    return { kind, scope: scopeOf(given), path, exists: existsSync(path) };
  });
}
