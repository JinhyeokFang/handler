import { tr } from "@handler/shared/i18n";
import type { AgentUiChoice, AgentUiFeatures, AgentUiImage, AgentUiMode, AgentUiRequestKind } from "@handler/shared";
import type { TalkWriter } from "./talk-writer.js";

export type LinkChoice = AgentUiMode;
export type LinkFeatures = AgentUiFeatures;
export type AskChoice = AgentUiChoice;
export type AskChoiceKind = AgentUiChoice["kind"];

export interface LinkModel {
  value: string;
  displayName: string;
  description: string;
  supportsEffort: boolean;
  supportedEffortLevels: string[];
}

export interface LinkCommand {
  name: string;
  description: string;
  argumentHint: string;
}

export interface LinkInfo {
  sessionId: string | null;
  title: string | null;
  model: string | null;
  effort: string | null;
  mode: string | null;
  turnMode: string | null;
  models: LinkModel[];
  efforts: string[];
  modes: LinkChoice[];
  commands: LinkCommand[];
  features: LinkFeatures;
}

export interface LinkAsk {
  kind: AgentUiRequestKind;
  toolName: string;
  toolUseId: string | null;
  input: Record<string, unknown>;
  title: string | null;
  description: string | null;
  choices: AskChoice[];
  payload: unknown;
}

export interface AskAnswer {
  choice: string | null;
  result: Record<string, unknown>;
}

export interface TurnEnd {
  status: "done" | "interrupted" | "failed";
  error: string | null;
}

export interface LinkUsage {
  used: number | null;
  window: number | null;
  cost: number | null;
}

export interface LinkHost {
  readonly writer: TalkWriter;
  ask(request: LinkAsk, signal?: AbortSignal): Promise<AskAnswer | null>;
  update(patch: Partial<LinkInfo>): void;
  usage(usage: Partial<LinkUsage>): void;
  replaying(): void;
  broken(error: Error): void;
  exited(reason: string | null): void;
}

export interface LinkStart {
  resume: string | null;
  model: string | null;
  effort: string | null;
  mode: string | null;
}

export interface SavedTalk {
  sessionId: string;
  summary: string;
  lastModified: number;
  cwd: string;
}

export interface AgentLink {
  readonly pid: number | null;
  start(options: LinkStart): Promise<void>;
  send(text: string, images: AgentUiImage[]): Promise<TurnEnd>;
  interrupt(): Promise<void>;
  reset(): Promise<void>;
  close(): void;
  steer?(text: string, images: AgentUiImage[]): Promise<boolean>;
  setModel?(model: string): Promise<void>;
  setEffort?(effort: string): Promise<void>;
  setMode?(mode: string): Promise<void>;
  compact?(): Promise<TurnEnd>;
  sessions?(): Promise<SavedTalk[]>;
  fork?(): Promise<string>;
}

export interface LinkConfig {
  name: string;
  command: string;
  args: string[];
  login: string | null;
  cwd: string;
  env: Record<string, string>;
}

export const NO_FEATURES: LinkFeatures = { images: false, resume: false, sessions: false, fork: false, compact: false };

export function emptyInfo(): LinkInfo {
  return { sessionId: null, title: null, model: null, effort: null, mode: null, turnMode: null, models: [], efforts: [], modes: [], commands: [], features: NO_FEATURES };
}

export class LoginNeeded extends Error {
  constructor(name: string, command: string | null) {
    super(command ? tr("agent.not_signed_in_run", { agent: name, command }) : tr("agent.not_signed_in", { agent: name }));
  }
}
