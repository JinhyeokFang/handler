import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";

export interface HeldProcess extends SpawnedProcess {
  readonly pid: number | null;
  readonly lost: boolean;
  readonly gone: Promise<void>;
  mark(): void;
  keepHooks(): void;
  detach(): void;
}

export interface AttachedProcess {
  process: HeldProcess;
  replay: Buffer;
}

export interface ProcessHolder {
  readonly handingOver: boolean;
  ready(asked?: boolean): Promise<void>;
  has(key: string): boolean;
  spawn(key: string, options: SpawnOptions, onStderr: (text: string) => void): HeldProcess;
  attach(key: string, onStderr: (text: string) => void): Promise<AttachedProcess | null>;
}

const TRANSPORT_FRAMES = new Set(["control_request", "control_response", "control_cancel_request", "keep_alive", "transcript_mirror", "stream_event"]);
const PARTIAL_LINE = Buffer.from('{"type":"stream_event",');
const HOOK_ASKED = Buffer.from('"subtype":"hook_callback"');
const INITIALIZE = Buffer.from('"subtype":"initialize"');

export function withoutHooks(line: Buffer): Buffer {
  if (!line.includes(INITIALIZE)) return line;
  try {
    const message = JSON.parse(line.toString("utf8")) as { type?: string; request?: { subtype?: string; hooks?: unknown } };
    if (message.type !== "control_request" || message.request?.subtype !== "initialize") return line;
    delete message.request.hooks;
    return Buffer.from(`${JSON.stringify(message)}\n`, "utf8");
  } catch {
    return line;
  }
}

export function hookAnswers(replay: Buffer): string {
  let answers = "";
  for (let at = replay.indexOf(HOOK_ASKED); at >= 0; ) {
    const end = replay.indexOf(10, at);
    const stop = end < 0 ? replay.length : end;
    try {
      const { type, request_id: requestId } = JSON.parse(replay.toString("utf8", replay.lastIndexOf(10, at) + 1, stop)) as { type?: string; request_id?: string };
      if (type === "control_request" && requestId) answers += `${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: requestId, response: {} } })}\n`;
    } catch {
      void 0;
    }
    at = replay.indexOf(HOOK_ASKED, stop);
  }
  return answers;
}

export function replayedMessages(replay: Buffer): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (let start = 0, end = 0; start < replay.length; start = end + 1) {
    end = replay.indexOf(10, start);
    if (end < 0) end = replay.length;
    if (end === start || replay.compare(PARTIAL_LINE, 0, PARTIAL_LINE.length, start, Math.min(end, start + PARTIAL_LINE.length)) === 0) continue;
    try {
      const message = JSON.parse(replay.toString("utf8", start, end)) as Record<string, unknown>;
      if (!TRANSPORT_FRAMES.has(String(message.type))) out.push(message);
    } catch {
      continue;
    }
  }
  return out;
}
