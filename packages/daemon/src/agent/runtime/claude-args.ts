import { claudeFlag } from "../../plugins/pane-additions.js";
import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { DEFAULT_PROFILE, validProfile } from "./profiles.js";

export interface ClaudeLaunch {
  sessionId: string | null;
  resume: string | null;
  resumeAt: string | null;
  transcriptCwd: string | null;
  nextCwd: string | null;
  profile: string | null;
  profileFixed: boolean;
  remote: boolean;
  remoteSession: string | null;
  forkSession: boolean;
  continueLast: boolean;
  permissionMode: PermissionMode | null;
  allowDangerouslySkipPermissions: boolean;
  model: string | null;
  effort: string | null;
  appendSystemPrompt: string | null;
  systemPrompt: string | null;
  additionalDirectories: string[];
  allowedTools: string[];
  disallowedTools: string[];
  settings: string | null;
  agent: string | null;
  fallbackModel: string | null;
  prompt: string | null;
  promptTyped?: boolean;
}

export class ClaudeArgsError extends Error {}

const PERMISSION_MODES = new Set<string>(["default", "acceptEdits", "bypassPermissions", "plan", "dontAsk", "auto"]);
const EFFORTS = new Set<string>(["low", "medium", "high", "xhigh", "max"]);

const SUBCOMMANDS = new Set(["mcp", "config", "doctor", "update", "upgrade", "install", "plugin", "plugins", "setup-token", "migrate-installer", "auth", "api", "agents", "remote-control", "rc"]);

export function emptyLaunch(): ClaudeLaunch {
  return {
    sessionId: null,
    resume: null,
    resumeAt: null,
    transcriptCwd: null,
    nextCwd: null,
    profile: null,
    profileFixed: false,
    remote: false,
    remoteSession: null,
    forkSession: false,
    continueLast: false,
    permissionMode: null,
    allowDangerouslySkipPermissions: false,
    model: null,
    effort: null,
    appendSystemPrompt: null,
    systemPrompt: null,
    additionalDirectories: [],
    allowedTools: [],
    disallowedTools: [],
    settings: null,
    agent: null,
    fallbackModel: null,
    prompt: null,
  };
}

function splitList(value: string): string[] {
  return value.split(/[\s,]+/).filter((v) => v.length > 0);
}

export function parseClaudeArgs(args: string[]): ClaudeLaunch {
  const launch = emptyLaunch();
  const positional: string[] = [];
  let i = 0;
  const value = (flag: string): string => {
    const next = args[i + 1];
    if (next === undefined) throw new ClaudeArgsError(`${flag} needs a value`);
    i += 1;
    return next;
  };
  for (; i < args.length; i += 1) {
    const raw = args[i]!;
    if (raw === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    const eq = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const flag = claudeFlag(eq > 0 ? raw.slice(0, eq) : raw);
    const inline = eq > 0 ? raw.slice(eq + 1) : null;
    const take = (): string => inline ?? value(flag);
    switch (flag) {
      case "--session-id":
        launch.sessionId = take();
        break;
      case "-r":
      case "--resume": {
        const next = inline ?? args[i + 1];
        if (next === undefined || next.startsWith("-")) throw new ClaudeArgsError(`${flag} without a session id is not supported`);
        launch.resume = inline ?? value(flag);
        break;
      }
      case "--handler-transcript-cwd":
        launch.transcriptCwd = take();
        break;
      case "--handler-next-cwd":
        launch.nextCwd = take();
        break;
      case "--handler-profile": {
        const profile = take();
        if (profile !== DEFAULT_PROFILE && !validProfile(profile)) throw new ClaudeArgsError(`unknown profile ${profile}`);
        launch.profile = profile === DEFAULT_PROFILE ? null : profile;
        launch.profileFixed = true;
        break;
      }
      case "--handler-profile-auto":
        launch.profileFixed = false;
        break;
      case "--handler-remote":
        launch.remote = true;
        break;
      case "--handler-remote-session":
        launch.remoteSession = take();
        break;
      case "--resume-session-at":
        launch.resumeAt = take();
        break;
      case "--fork-session":
        launch.forkSession = true;
        break;
      case "-c":
      case "--continue":
        launch.continueLast = true;
        break;
      case "--permission-mode": {
        const mode = take();
        if (!PERMISSION_MODES.has(mode)) throw new ClaudeArgsError(`unknown permission mode ${mode}`);
        launch.permissionMode = mode as PermissionMode;
        break;
      }
      case "--dangerously-skip-permissions":
        launch.permissionMode = "bypassPermissions";
        launch.allowDangerouslySkipPermissions = true;
        break;
      case "--allow-dangerously-skip-permissions":
        launch.allowDangerouslySkipPermissions = true;
        break;
      case "--model":
        launch.model = take();
        break;
      case "--effort": {
        const effort = take();
        if (!EFFORTS.has(effort)) throw new ClaudeArgsError(`unknown effort ${effort}`);
        launch.effort = effort;
        break;
      }
      case "--fallback-model":
        launch.fallbackModel = take();
        break;
      case "--append-system-prompt":
        launch.appendSystemPrompt = take();
        break;
      case "--system-prompt":
        launch.systemPrompt = take();
        break;
      case "--add-dir":
        launch.additionalDirectories.push(take());
        while (args[i + 1] !== undefined && !args[i + 1]!.startsWith("-")) launch.additionalDirectories.push(args[++i]!);
        break;
      case "--allowedTools":
      case "--allowed-tools":
        launch.allowedTools.push(...splitList(take()));
        break;
      case "--disallowedTools":
      case "--disallowed-tools":
        launch.disallowedTools.push(...splitList(take()));
        break;
      case "--settings":
        launch.settings = take();
        break;
      case "--agent":
        launch.agent = take();
        break;
      default:
        if (raw.startsWith("-") && raw !== "-") throw new ClaudeArgsError(`unsupported claude option ${raw}`);
        positional.push(raw);
    }
  }
  if (launch.resume && launch.continueLast) throw new ClaudeArgsError("--resume and --continue cannot be used together");
  if (positional.length > 0) launch.prompt = positional.join(" ");
  return launch;
}

export function shellWords(line: string): string[] {
  const words: string[] = [];
  let current = "";
  let started = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\" && i + 1 < line.length && '"\\$`\n'.includes(line[i + 1]!)) current += line[++i]!;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (ch === "\\" && i + 1 < line.length) {
      current += line[++i]!;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) words.push(current);
      current = "";
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (quote) throw new ClaudeArgsError("unterminated quote");
  if (started) words.push(current);
  return words;
}

export interface ClaudeCommand {
  env: Record<string, string>;
  args: string[];
}

export function isClaudeSubcommand(args: string[]): boolean {
  return SUBCOMMANDS.has(args[0] ?? "");
}

export function parseClaudeCommandLine(line: string): ClaudeCommand | null {
  const words = shellWords(line.trim());
  const env: Record<string, string> = {};
  let index = 0;
  while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index]!)) {
    const word = words[index]!;
    const eq = word.indexOf("=");
    env[word.slice(0, eq)] = word.slice(eq + 1);
    index += 1;
  }
  if (words[index] === "exec" || words[index] === "command") index += 1;
  const command = words[index];
  if (command === undefined) return null;
  const base = command.split(/[\\/]/).pop()?.replace(/\.(exe|cmd)$/i, "");
  if (base !== "claude") return null;
  return { env, args: words.slice(index + 1) };
}
