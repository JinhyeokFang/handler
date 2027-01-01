import type { ReadFormat, ReadSource } from "@handler/shared";
import type { Agent } from "./agents.js";

export type RuntimeStatus = "working" | "blocked" | "idle";

export interface RuntimeStatusReport {
  agent: Agent;
  status: RuntimeStatus;
  sessionId: string | null;
  sessionStartSource: string | null;
  reason: string | null;
}

export interface AgentStartOptions {
  kind: Agent;
  name: string;
  args: string[];
  timeoutMs: number;
}

export interface RuntimeExplain {
  status: string;
  sdkState: string | null;
  sdkStateAt: number | null;
  cards: { kind: string; toolName: string | null }[];
}

export interface AgentPaneRuntime {
  readonly agent: Agent;
  prompt(text: string): Promise<void>;
  sendKeys(keys: string[]): void;
  read(source: ReadSource, lines: number | null, format: ReadFormat): { text: string; truncated: boolean };
  interrupt(): void;
  explain?(): RuntimeExplain;
}

export interface AgentRuntimeProvider {
  runtime(paneId: string): AgentPaneRuntime | null;
  start(paneId: string, options: AgentStartOptions): Promise<{ argv: string[] }>;
}

export interface AgentRuntimeSink {
  reportRuntimeStatus(paneId: string, report: RuntimeStatusReport): void;
  reportRuntimeExit(paneId: string): void;
  setRuntimeProvider(provider: AgentRuntimeProvider): void;
}
