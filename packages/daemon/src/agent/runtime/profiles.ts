import { tr } from "@handler/shared";
import type { AgentProfiles, ClaudeProfiles } from "@handler/shared/plugin-daemon";
import { ApiFailure } from "../../state.js";

export const DEFAULT_PROFILE = "default";
const PROFILE = /^[a-z0-9][a-z0-9-]{0,29}$/;

const given = new Map<string, AgentProfiles>();

export function setAgentProfiles(agent: string, profiles: AgentProfiles): () => void {
  given.set(agent, profiles);
  return () => void (given.get(agent) === profiles && given.delete(agent));
}

export const agentProfiles = (agent: string): AgentProfiles | null => given.get(agent) ?? null;
export const claudeProfiles = (): ClaudeProfiles | null => agentProfiles("claude");
export const validProfile = (name: string): boolean => PROFILE.test(name) && name !== DEFAULT_PROFILE;

export const profileUsable = (name: string | null): boolean => name === null || claudeProfiles()?.has(name) === true;

export function profilesFor(name: string, agent = "claude"): AgentProfiles {
  const profiles = agentProfiles(agent);
  if (!profiles?.has(name)) throw new ApiFailure("profile_not_found", tr("agent.profile_not_found", { name }));
  return profiles;
}

export function profileNamed(name: string | null, agent = "claude"): string | null {
  if (name === null || name === DEFAULT_PROFILE) return null;
  profilesFor(name, agent);
  return name;
}

export function profileEnv(env: Record<string, string>, name: string | null, agent = "claude"): Record<string, string> {
  return name === null ? env : profilesFor(name, agent).environment(name, env);
}
