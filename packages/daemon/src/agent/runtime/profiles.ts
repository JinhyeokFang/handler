import { tr } from "@handler/shared";
import type { ClaudeProfiles } from "@handler/shared/plugin-daemon";
import { ApiFailure } from "../../state.js";

export const DEFAULT_PROFILE = "default";
const PROFILE = /^[a-z0-9][a-z0-9-]{0,29}$/;

let given: ClaudeProfiles | null = null;

export function setClaudeProfiles(profiles: ClaudeProfiles): () => void {
  given = profiles;
  return () => {
    if (given === profiles) given = null;
  };
}

export const claudeProfiles = (): ClaudeProfiles | null => given;
export const validProfile = (name: string): boolean => PROFILE.test(name) && name !== DEFAULT_PROFILE;

export const profileUsable = (name: string | null): boolean => name === null || given?.has(name) === true;

export function profilesFor(name: string): ClaudeProfiles {
  if (!given?.has(name)) throw new ApiFailure("profile_not_found", tr("agent.profile_not_found", { name }));
  return given;
}

export function profileNamed(name: string | null): string | null {
  if (name === null || name === DEFAULT_PROFILE) return null;
  profilesFor(name);
  return name;
}

export function profileEnv(env: Record<string, string>, name: string | null): Record<string, string> {
  return name === null ? env : profilesFor(name).environment(name, env);
}
