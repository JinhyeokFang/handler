import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { AgentUiImage, McpServer, McpStatus } from "@handler/shared";
import type { AgentLink, LinkTask, RewindWhat, TurnEnd } from "./link.js";

type Json = Record<string, any>;
type Seats = Partial<Pick<AgentLink, "steer" | "compact" | "fork" | "forkAt" | "rewind" | "aside" | "mcp" | "stopTask">>;

export interface AcpDoor {
  cwd: string;
  name: string;
  request(method: string, params: Json): Promise<Json>;
  sessionId(): string;
  working(): boolean;
  blocks(text: string, images: AgentUiImage[]): Json[];
  tasks(tasks: LinkTask[]): void;
  compacted(): void;
  refused(error: Error): void;
}

export interface AcpExtra extends Seats {
  turnEnded?(): void;
}

const TASKS_LOOK_MS = 5_000;
const STEER_WAIT_MS = 500;
const GROK_REWINDS: Record<RewindWhat, string> = { both: "all", conversation: "conversation_only", files: "files_only" };
const GROK_MCP: Record<string, McpStatus> = { ready: "connected", initializing: "pending", setuprequired: "needs-auth", unavailable: "failed" };

async function grokAsk(door: AcpDoor, method: string, params: Json): Promise<Json> {
  const answer = await door.request(`_x.ai/${method}`, params);
  if (answer.error) throw new Error(typeof answer.error === "string" ? answer.error : String(answer.error.message ?? JSON.stringify(answer.error)));
  return (answer.result ?? answer) as Json;
}

function grokServer({ name, displayName, config, session }: Json): McpServer {
  const state = (session ?? {}) as Json;
  const status: McpStatus = state.blockedReason ? "blocked" : state.enabled === false ? "disabled" : state.authRequired ? "needs-auth" : (GROK_MCP[String(state.status ?? "")] ?? "unknown");
  const tools = ((state.tools ?? []) as Json[]).map((tool) => ({ name: String(tool.name), full_name: `mcp__${name}__${tool.name}`, read_only: false, destructive: false, open_world: false }));
  return { name: String(name), status, usable: status === "connected", error: state.blockedReason ?? null, scope: displayName ?? null, path: null, target: String(config?.url ?? config?.command ?? ""), config: null, tools, approval: null, sign_in: state.authRequired ? "oauth" : null, signing: false, watching: false, sign_in_error: null };
}

function grok(door: AcpDoor): AcpExtra {
  const session_id = () => door.sessionId();
  const fork = async (target?: number): Promise<string> => {
    const made = await grokAsk(door, "session/fork", { sourceSessionId: door.sessionId(), sourceCwd: door.cwd, newCwd: door.cwd, ...(target === undefined ? {} : { targetPromptIndex: target }) });
    return String(made.newSessionId);
  };
  let timer: NodeJS.Timeout | null = null;
  const look = async (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = null;
    const { tasks = [] } = await grokAsk(door, "task/list", { sessionId: door.sessionId() }).catch((): Json => ({}));
    const live = (tasks as Json[]).filter((task) => !task.completed).map((task) => ({ id: String(task.task_id ?? task.taskId), command: String(task.display_command ?? task.command) }));
    door.tasks(live);
    if (live.length === 0) return;
    timer = setTimeout(() => void look(), TASKS_LOOK_MS);
    timer.unref();
  };
  return {
    steer: async (text, images) => {
      if (!door.working()) return false;
      const answer = await grokAsk(door, "interject", { sessionId: door.sessionId(), text, interjectionId: randomUUID(), ...(images.length > 0 ? { content: door.blocks(text, images) } : {}) });
      return answer.status === "queued";
    },
    compact: async (): Promise<TurnEnd> => {
      await door.request("_x.ai/compact_conversation", { sessionId: door.sessionId() });
      door.compacted();
      return { status: "done", error: null };
    },
    fork: () => fork(),
    forkAt: (_uuid, spot) => (spot?.turn === 0 ? Promise.resolve(null) : fork(spot?.turn)),
    rewind: {
      files: true,
      to: async ({ turn }, what) => {
        const { success, error } = await grokAsk(door, "rewind/execute", { sessionId: door.sessionId(), targetPromptIndex: turn, force: true, mode: GROK_REWINDS[what] });
        if (success === false) throw new Error(String(error ?? "rewind failed"));
      },
    },
    aside: async (question) => String((await grokAsk(door, "btw", { sessionId: door.sessionId(), question })).answer ?? ""),
    stopTask: async (taskId) => {
      await grokAsk(door, "task/kill", { sessionId: door.sessionId(), taskId });
      await look();
    },
    mcp: {
      list: async () => {
        const { servers = [] } = await grokAsk(door, "mcp/list", { sessionId: door.sessionId() });
        return { type: "mcp_list", source: "pane", profile: null, servers: (servers as Json[]).map(grokServer), problems: [], claude_json: "" };
      },
      toggle: async (server_name, enabled) => void (await grokAsk(door, "mcp/toggle", { session_id: session_id(), server_name, enabled })),
      reconnect: async (server_name) => {
        await grokAsk(door, "mcp/toggle", { session_id: session_id(), server_name, enabled: false });
        await grokAsk(door, "mcp/toggle", { session_id: session_id(), server_name, enabled: true });
      },
      signIn: async (server_name) => {
        const { error } = await grokAsk(door, "mcp/auth_trigger", { session_id: session_id(), server_name });
        if (error) throw new Error(String(error));
        return { type: "mcp_sign_in", url: null };
      },
    },
    turnEnded: () => void look(),
  };
}

function amp(door: AcpDoor): AcpExtra {
  return {
    steer: async (text, images) => {
      if (!door.working()) return false;
      const { outcome } = await door.request("_amp/session/steer", { sessionId: door.sessionId(), steerId: randomUUID(), prompt: door.blocks(text, images) });
      return outcome === "queued";
    },
  };
}

function agy(door: AcpDoor): AcpExtra {
  return {
    steer: async (text, images) => {
      if (!door.working()) return false;
      let gone = false;
      const answered = door.request("session/prompt", { sessionId: door.sessionId(), prompt: door.blocks(text, images) }).then(
        () => true,
        (error: Error) => {
          if (gone) door.refused(error);
          return false;
        },
      );
      const heard = await Promise.race([answered, sleep(STEER_WAIT_MS).then(() => true)]);
      gone = true;
      return heard;
    },
  };
}

function qwen(door: AcpDoor): AcpExtra {
  return {
    rewind: { files: false, to: async ({ turn: targetTurnIndex }) => void (await door.request("rewindSession", { sessionId: door.sessionId(), targetTurnIndex, rewindFiles: false })) },
  };
}

function kiro(door: AcpDoor, hello: Json): AcpExtra {
  const offered = (hello.agentCapabilities?._meta?.kiro?.extensionMethods ?? []) as string[];
  const extra: AcpExtra = {};
  if (offered.includes("_kiro/session/compact")) {
    extra.compact = async () => {
      await door.request("_kiro/session/compact", { sessionId: door.sessionId() });
      return { status: "done", error: null };
    };
  }
  if (offered.includes("_session/steer")) extra.steer = async (text, images) => door.working() && (await door.request("_session/steer", { sessionId: door.sessionId(), prompt: door.blocks(text, images) }).then(() => true, () => false));
  return extra;
}

const EXTRAS: Record<string, (door: AcpDoor, hello: Json) => AcpExtra> = { grok, amp, agy, qwen, kiro };

export function extrasFor(agent: string, door: AcpDoor, hello: Json): AcpExtra {
  return EXTRAS[agent]?.(door, hello) ?? {};
}

