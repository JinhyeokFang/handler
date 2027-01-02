import type { SettingsState } from "./state.js";

export type PageId = "claude" | "permissions" | "hooks" | "skills" | "mcp" | "plugins" | "docs" | "snippets" | "usage" | "team" | "themes" | "handler" | "keys" | "records" | "storage" | "config" | (string & {});

export interface PageContext {
  readonly state: SettingsState;
  render(): void;
  reload(): Promise<void>;
  message(text: string, tone?: "plain" | "bad"): void;
  ask(title: string, detail: string, label: string): Promise<boolean>;
  close(): void;
}

export interface Page {
  render(): Node[];
  back?(): boolean;
  finish?(): boolean;
  handleKey?(event: KeyboardEvent): boolean;
  grabKey?(event: KeyboardEvent): boolean;
  refresh?(): void;
  refocus?(): void;
  save?(): unknown;
  dispose?(): void;
}

export type PageFactory = (ctx: PageContext, find: string, saved?: unknown) => Page;
