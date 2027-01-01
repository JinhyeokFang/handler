import { tr } from "@handler/shared/i18n";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { query } from "../claude-sdk.js";
import { AGENT_UI_METHODS, type AgentUiSettingsScope } from "@handler/shared";
import type { MethodHandler, Params } from "../../daemon.js";
import { optBool, reqEnum, reqStr } from "../../methods/params.js";
import { keybindingsPath, MANAGED_MEMORY, memoryFiles, readSettings, writeFiles } from "../../settings/files.js";
import { ApiFailure, isDirectory } from "../../state.js";
import { acceptFolderTrust, folderTrusted } from "./trust.js";
import type { AgentPaneSession } from "./session.js";

const SCOPES: readonly AgentUiSettingsScope[] = ["user", "project", "local"];

async function atomicWrite(path: string, content: string): Promise<void> {
  await writeFiles([{ path, content }]);
}

async function editablePaths(cwd: string): Promise<Set<string>> {
  const paths = new Set((await memoryFiles(cwd)).filter((f) => f.writable).map((f) => f.path));
  paths.add(keybindingsPath());
  return paths;
}

export function trustsFolder(path: string, params: Params): boolean {
  if (folderTrusted(path)) return true;
  if (!optBool(params, "trust")) return false;
  acceptFolderTrust(path);
  return true;
}

function expandPath(input: string, cwd: string): string {
  if (input === "~") return homedir();
  if (input.startsWith("~/")) return join(homedir(), input.slice(2));
  return isAbsolute(input) ? resolve(input) : resolve(cwd, input);
}

async function sideQuestion(session: AgentPaneSession, question: string): Promise<string> {
  const options: Options = {
    cwd: session.cwd,
    env: session.env,
    settingSources: ["user", "project", "local"],
    systemPrompt: { type: "preset", preset: "claude_code" },
    tools: [],
    maxTurns: 1,
    persistSession: false,
  };
  if (session.claudeExecutable) options.pathToClaudeCodeExecutable = session.claudeExecutable;
  if (session.model) options.model = session.model;
  if (session.sessionId && session.hasTranscript()) {
    options.resume = session.sessionId;
    options.forkSession = true;
  }
  let answer = "";
  for await (const message of query({ prompt: question, options })) {
    if (message.type === "assistant") {
      for (const block of message.message.content) if (block.type === "text") answer += block.text;
    } else if (message.type === "result") {
      if (message.subtype !== "success") throw new Error(message.errors?.join("\n") || message.subtype);
      if (!answer) answer = message.result;
    }
  }
  return answer;
}

export function agentConfigMethods(requireSession: (params: Params) => AgentPaneSession): Record<string, MethodHandler> {
  return {
    [AGENT_UI_METHODS.settings]: async (params) => {
      const session = requireSession(params);
      const cwd = session.cwd;
      const keybindings = keybindingsPath();
      return {
        type: "agent_settings",
        cwd,
        files: await Promise.all(SCOPES.map((scope) => readSettings(scope, cwd))),
        memory: await memoryFiles(cwd),
        keybindings: { path: keybindings, exists: existsSync(keybindings) },
        added_directories: session.addedDirectories,
      };
    },
    [AGENT_UI_METHODS.writeSettings]: async (params) => {
      const session = requireSession(params);
      const scope = reqEnum(params, "scope", SCOPES);
      const set = params.set;
      if (!set || typeof set !== "object" || Array.isArray(set)) throw new ApiFailure("invalid_request", "set must be an object");
      const current = await readSettings(scope, session.cwd);
      if (current.error) throw new ApiFailure("settings_invalid", `${current.path}: ${current.error}`);
      const next: Record<string, unknown> = { ...current.settings };
      for (const [key, value] of Object.entries(set as Record<string, unknown>)) {
        if (value === null) delete next[key];
        else next[key] = value;
      }
      await atomicWrite(current.path, `${JSON.stringify(next, null, 2)}\n`);
      const reloaded: string[] = [];
      let plugins: unknown[] | null = null;
      if ("enabledPlugins" in (set as Record<string, unknown>) && session.status !== "exited") {
        try {
          const response = (await session.control("reloadPlugins", [])) as { plugins?: unknown[] } | undefined;
          plugins = response?.plugins ?? null;
          reloaded.push("reloadPlugins");
        } catch (err) {
          console.error(`agent ${session.paneId}: reloadPlugins: ${(err as Error).message}`);
        }
      }
      return { type: "agent_settings_written", file: await readSettings(scope, session.cwd), reloaded, plugins };
    },
    [AGENT_UI_METHODS.readFile]: async (params) => {
      const session = requireSession(params);
      const path = reqStr(params, "path");
      const allowed = await editablePaths(session.cwd);
      if (!allowed.has(path) && path !== MANAGED_MEMORY) throw new ApiFailure("invalid_request", `${path} is not a memory or keybindings file`);
      try {
        return { type: "agent_file", path, exists: true, content: await readFile(path, "utf8") };
      } catch {
        return { type: "agent_file", path, exists: false, content: "" };
      }
    },
    [AGENT_UI_METHODS.writeFile]: async (params) => {
      const session = requireSession(params);
      const path = reqStr(params, "path");
      const content = reqStr(params, "content");
      const allowed = await editablePaths(session.cwd);
      if (!allowed.has(path)) throw new ApiFailure("invalid_request", `${path} is not a writable memory or keybindings file`);
      await atomicWrite(path, content);
      return { type: "agent_file", path, exists: true, content };
    },
    [AGENT_UI_METHODS.btw]: async (params) => {
      const session = requireSession(params);
      const question = reqStr(params, "question").trim();
      if (!question) throw new ApiFailure("invalid_request", "question is empty");
      try {
        return { type: "agent_btw", question, answer: await sideQuestion(session, question) };
      } catch (err) {
        throw new ApiFailure("agent_btw_failed", (err as Error).message);
      }
    },
    [AGENT_UI_METHODS.addDir]: async (params) => {
      const session = requireSession(params);
      const path = expandPath(reqStr(params, "path"), session.cwd);
      if (!existsSync(path)) throw new ApiFailure("invalid_request", `${path} does not exist`);
      const remember = optBool(params, "remember");
      if (remember) {
        const local = await readSettings("local", session.cwd);
        if (local.error) throw new ApiFailure("settings_invalid", `${local.path}: ${local.error}`);
        const permissions = { ...((local.settings.permissions as Record<string, unknown> | undefined) ?? {}) };
        const dirs = Array.isArray(permissions.additionalDirectories) ? (permissions.additionalDirectories as string[]) : [];
        if (!dirs.includes(path)) permissions.additionalDirectories = [...dirs, path];
        await atomicWrite(local.path, `${JSON.stringify({ ...local.settings, permissions }, null, 2)}\n`);
      }
      try {
        return { type: "agent_add_dir", path, remember, added_directories: await session.addDirectory(path) };
      } catch (err) {
        throw new ApiFailure("agent_control_failed", (err as Error).message);
      }
    },
    [AGENT_UI_METHODS.cd]: async (params) => {
      const session = requireSession(params);
      const path = expandPath(reqStr(params, "path"), session.cwd);
      if (!isDirectory(path)) throw new ApiFailure("directory_not_found", tr("agent.the_folder_doesnt_exist", { path }));
      if (!trustsFolder(path, params)) return { type: "folder_untrusted", cwd: path };
      return { type: "agent_moved", cwd: path, moved: await session.moveTo(path, optBool(params, "force")) };
    },
  };
}
