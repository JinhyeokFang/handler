export const TALK_SKILLS = ["tool_note", "prompt_note", "silent_message", "summary_event", "topic", "transcript", "say"] as const;

export type TalkSkill = (typeof TALK_SKILLS)[number];
export type TalkGiven = "given" | "later" | "empty" | "unsupported";

export interface TalkNote {
  text: string;
  reply?: string;
  handed?(messageId: string): void;
}

export type TalkNoteMaker = () => TalkNote | null;

export interface TalkPrompt {
  text: string;
  typed: boolean;
}

export interface TalkTool {
  name: string;
  input: unknown;
  response: unknown;
  cwd: string;
  helper: string | null;
  topic(): string;
}

export type TalkAsk = Pick<TalkTool, "name" | "input" | "cwd" | "helper">;

export interface TalkFacts {
  cwd: string;
  status: "starting" | "working" | "blocked" | "idle" | "exited";
  limit: "on" | "over" | null;
  used: { five_hour: number; weekly: number };
  asks: number;
  background: string[];
  tokens: number;
  replaying: boolean;
}

export interface TalkLine {
  seq: number;
  message: unknown;
}

export interface TalkRules {
  prompt: string | null;
  rules: string | null;
  covered: boolean;
}

export type TalkRulesMaker = (pane: { paneId: string; workspaceId: string; opening: unknown }) => TalkRules;

export interface TalkOpening {
  prompt: string | null;
  clientId: string | null;
  agent: string;
}

export interface TalkOpener {
  check(given: unknown, from: TalkOpening): unknown;
  opened(paneId: string, checked: unknown): void;
}

export interface Talk {
  readonly paneId: string;
  readonly workspaceId: string;
  readonly agent: string;
  readonly sessionId: string | null;
  readonly forkedFrom: string | null;
  can(skill: TalkSkill): boolean;
  recent(): string[];
  facts(): TalkFacts;
  messages(): TalkLine[];
  saidByUser(message: unknown): boolean;
  say(text: string, typed: boolean): void;
  give(make: TalkNoteMaker): Promise<TalkGiven>;
}

export interface TalkVisit {
  beforePrompt?(): TalkNoteMaker[];
  promptNote?(prompt: TalkPrompt): string | null;
  refuseTool?(tool: TalkAsk): string | null | Promise<string | null>;
  toolNote?(tool: TalkTool): string | null | Promise<string | null>;
  opened?(messageIds: Set<string> | null): void;
  summarized?(boundary: string): void;
  cleared?(): void;
  moved?(): void;
  lost?(messageId: string): void;
  closed?(): void;
}

export interface TalkGuest {
  join(talk: Talk): TalkVisit;
}

export interface Talks {
  attach(guest: TalkGuest): () => void;
  get(paneId: string): Talk | null;
  leadOf(workspaceId: string): Talk | null;
  rules(make: TalkRulesMaker): () => void;
  opener(name: string, opener: TalkOpener): () => void;
}
