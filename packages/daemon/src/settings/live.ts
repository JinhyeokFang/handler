import type { Query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { query } from "../agent/claude-sdk.js";
import { envName, HANDLER_VERSION } from "@handler/shared";
import { profileEnv } from "../agent/runtime/profiles.js";
import { claudeMissing } from "../agent/runtime/executable.js";
import { isChildAgentEnvKey } from "../child-env.js";
import type { McpSeat } from "@handler/shared/agent-link";
import { ApiFailure } from "../state.js";

const PROBE_IDLE_MS = 60_000;

export interface LiveSession {
  paneId: string;
  cwd: string;
  profile: string | null;
  env: Record<string, string>;
  skills: string[];
  control(op: string, args: unknown[]): Promise<unknown>;
}

export interface SettingsPort {
  sessions(): LiveSession[];
  seat?(paneId: string): McpSeat | null;
  ended(paneId: string): boolean;
  claudeExecutable: () => string | null;
}

export interface Probe {
  cwd: string;
  profile: string | null;
  env: Record<string, string>;
  q: Query;
  close(): void;
  timer: NodeJS.Timeout;
}

let probe: Probe | null = null;

export function probeEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !isChildAgentEnvKey(key) && envName(key) === null && !key.startsWith("HERDR_")) env[key] = value;
  }
  env.CLAUDE_AGENT_SDK_CLIENT_APP = `handler/${HANDLER_VERSION}`;
  return env;
}

function closeProbe(): void {
  if (!probe) return;
  clearTimeout(probe.timer);
  probe.close();
  probe = null;
}

function touch(target: Probe): Probe {
  clearTimeout(target.timer);
  target.timer = setTimeout(closeProbe, PROBE_IDLE_MS);
  target.timer.unref();
  return target;
}

export function heldProbe(cwd: string, profile: string | null): Probe | null {
  return probe?.cwd === cwd && probe.profile === profile ? touch(probe) : null;
}

export function openProbe(cwd: string, profile: string | null, executable: string | null): Probe {
  const held = heldProbe(cwd, profile);
  if (held) return held;
  if (!executable) throw new ApiFailure("claude_missing", claudeMissing());
  closeProbe();
  let finish: () => void = () => undefined;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  async function* silence(): AsyncGenerator<SDKUserMessage> {
    await finished;
  }
  const env = profileEnv(probeEnv(), profile);
  const q = query({
    prompt: silence(),
    options: {
      cwd,
      env,
      settingSources: ["user", "project", "local"],
      settings: { disableAllHooks: true },
      settingsDelivery: "initialize",
      persistSession: false,
      pathToClaudeCodeExecutable: executable,
    },
  });
  const opened: Probe = {
    cwd,
    profile,
    env,
    q,
    close: () => {
      finish();
      q.close();
    },
    timer: setTimeout(() => undefined, 0),
  };
  probe = touch(opened);
  void (async () => {
    try {
      for await (const _ of q) continue;
    } catch (err) {
      console.error(`settings probe: ${(err as Error).message}`);
    }
    if (probe === opened) closeProbe();
  })();
  return opened;
}

export async function reloadSessions(port: SettingsPort, cwd: string | null, op: "reloadPlugins" | "reloadSkills"): Promise<{ reloaded: number; waiting: number }> {
  const sessions = port.sessions().filter((item) => cwd === null || item.cwd === cwd);
  const args = op === "reloadPlugins" ? [{ refuseIfBusy: true }] : [];
  const results = await Promise.allSettled(sessions.map((session) => session.control(op, args)));
  const reloaded = results.filter((result) => result.status === "fulfilled").length;
  return { reloaded, waiting: results.length - reloaded };
}
