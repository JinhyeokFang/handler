export const AGENT_FEATURES = [
  "images",
  "resume",
  "sessions",
  "fork",
  "forkAt",
  "compact",
  "steer",
  "plan",
  "rewind",
  "rewindFiles",
  "aside",
  "mcp",
  "mcpSignIn",
  "tasks",
  "addFolder",
  "move",
  "remote",
  "limits",
  "limit",
  "profiles",
  "files",
  "settings",
  "thinking",
  "fast",
  "statusLine",
  "blankStart",
] as const;

export type AgentFeature = (typeof AGENT_FEATURES)[number];
export type AgentUiFeatures = Record<AgentFeature, boolean>;

const every = (value: boolean): AgentUiFeatures => Object.fromEntries(AGENT_FEATURES.map((name) => [name, value])) as AgentUiFeatures;

export const NO_FEATURES: AgentUiFeatures = every(false);
export const ALL_FEATURES: AgentUiFeatures = { ...every(true), blankStart: false };

export const PERCENT_WINDOW = 100;

export const PANE_FEATURES: AgentFeature[] = ["fork", "forkAt", "move"];

export function paneCan(pane: { kind?: string; agent?: string | null; agent_features?: string[] } | null | undefined, feature: AgentFeature): boolean {
  if (pane?.kind !== "agent") return false;
  return pane.agent_features ? pane.agent_features.includes(feature) : (pane.agent ?? "claude") === "claude";
}

export function agentCan(state: { agent?: string; features?: Partial<AgentUiFeatures> } | null | undefined, feature: AgentFeature): boolean {
  return state?.features ? state.features[feature] === true : (state?.agent ?? "claude") === "claude" && ALL_FEATURES[feature];
}
