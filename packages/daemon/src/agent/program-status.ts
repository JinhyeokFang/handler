import { type Agent, type AgentState, parseAgentLabel } from "./agents.js";

export const PROGRAM_STATUS_OSC = 7501;
export const MAX_OSC_BYTES = 4096;
export const DEFAULT_OSC_TERMINATOR = "\x1b\\";
const MAX_PAYLOAD_BYTES = MAX_OSC_BYTES - 7 - 2;
const MAX_KEY_BYTES = 16;
const MAX_APP_BYTES = 32;
const CAPABILITIES = "?:states=idle,working,done,blocked,error:kinds=permission,question,auth";
const QUERY = /\x1b\]7501;\?(\x07|\x1b\\)/g;
const PARTIAL_QUERY_CHARS = 9;

export interface ProgramStatus {
  agent: Agent | null;
  state: AgentState;
}

export type ProgramStatusReport = { kind: "status"; status: ProgramStatus } | { kind: "clear" };

export function programStatusReply(terminator: string): string {
  return `\x1b]${PROGRAM_STATUS_OSC};${CAPABILITIES}${terminator}`;
}

export function parseProgramStatus(payload: string): ProgramStatusReport | null {
  if (Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES || /[\x00-\x1f\x7f]/.test(payload)) return null;
  let stateValue: string | null = null;
  let agent: Agent | null = null;
  for (const part of payload.split(":")) {
    const equals = part.indexOf("=");
    if (equals < 0) continue;
    const key = part.slice(0, equals).trim();
    const value = part.slice(equals + 1).trim();
    if (Buffer.byteLength(key) > MAX_KEY_BYTES) return null;
    if (key === "id" && value.length > 0) return null;
    if (key === "app") {
      if (Buffer.byteLength(value) > MAX_APP_BYTES) return null;
      agent = parseAgentLabel(value);
    }
    if (key === "state") stateValue = value;
  }
  switch (stateValue) {
    case "clear":
      return { kind: "clear" };
    case "working":
    case "blocked":
      return { kind: "status", status: { agent, state: stateValue } };
    case "idle":
    case "done":
    case "error":
      return { kind: "status", status: { agent, state: "idle" } };
    default:
      return null;
  }
}

export class QueryTerminators {
  private carry = "";
  private readonly queue: string[] = [];

  note(data: string): void {
    const text = this.carry + data;
    let end = 0;
    if (text.includes("]7501;?")) {
      for (const match of text.matchAll(QUERY)) {
        this.queue.push(match[1]!);
        end = match.index + match[0].length;
      }
    }
    this.carry = text.slice(Math.max(end, text.length - PARTIAL_QUERY_CHARS));
  }

  next(): string {
    return this.queue.shift() ?? DEFAULT_OSC_TERMINATOR;
  }
}
