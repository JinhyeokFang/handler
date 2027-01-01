import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { configPath, envName, HERDR_ENV_PREFIX, hasTool, mirrorHerdrEnv, language, missingTool, os, readEnv, setEnv, type EventEnvelope, type SessionSnapshot } from "@handler/shared";
import { ApiFailure } from "../state.js";
import { isChildAgentEnvKey } from "../child-env.js";
import { PANE_SHELL_BIN, SHELL_DIR } from "../terminal.js";
import { resolveActionId, resolvePluginId } from "./aliases.js";
import { withCoreParts } from "./core-parts.js";
import { contextForEvent, currentContext, withoutNulls } from "./context.js";
import { isHerdrPlugin, platformSupported } from "./manifest.js";
import { ensurePluginUserDirs, pluginConfigDir, pluginProgram, pluginStateDir, registryPath } from "./paths.js";
import { holdInstallation } from "./installations.js";
import { loadRegistry, manifestAvailable } from "./registry.js";
import { pluginSettings } from "./settings.js";
import { missingTools } from "./tools.js";
import type { PluginManifestMethod } from "@handler/shared/plugin-api";
import {
  PLUGIN_HOOK_EVENTS,
  dotName,
  type InstalledPluginInfo,
  type PluginCommandLogInfo,
  type PluginInvocationContext,
} from "./types.js";

export const OUTPUT_MAX_BYTES = 64 * 1024;
export const MAX_IN_FLIGHT = 32;
export const LOG_LIMIT = 200;
export const METHOD_OUTPUT_MAX_BYTES = 8 * 1024 * 1024;
const METHOD_KILL_AFTER_MS = 2_000;
const KEEP_ENV = new Set(["CONFIG_DIR", "STATE_DIR", "NODE"]);

export interface RuntimeEnvironment {
  socketPath: string;
  binPath: string | null;
  snapshot(): SessionSnapshot;
}

export interface CommandRun {
  plugin: InstalledPluginInfo;
  command: string[];
  context: PluginInvocationContext;
  actionId?: string | null;
  event?: string | null;
  eventJson?: string | null;
  entrypointId?: string | null;
  paneId?: string | null;
  extraEnv?: Record<string, string>;
}

export interface CallResult {
  exit_code: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

const PANE_PROTECTED_ENV = new Set([
  "SOCKET_PATH",
  "ENV",
  "PLUGIN_ID",
  "PLUGIN_ROOT",
  "PLUGIN_CONFIG_DIR",
  "PLUGIN_STATE_DIR",
  "PLUGIN_ENTRYPOINT_ID",
  "PLUGIN_CONTEXT_JSON",
  "BIN_PATH",
  "PANE_ID",
  "CONFIG_PATH",
]);

class CappedOutput {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  private truncated = false;

  add(chunk: Buffer): void {
    const room = OUTPUT_MAX_BYTES - this.size;
    if (chunk.length > room) this.truncated = true;
    if (room <= 0) return;
    this.chunks.push(chunk.subarray(0, room));
    this.size += Math.min(room, chunk.length);
  }

  toString(): string {
    const text = Buffer.concat(this.chunks).toString("utf8");
    return this.truncated ? `${text}\n[Handler truncated plugin output after ${OUTPUT_MAX_BYTES} bytes]` : text;
  }
}

export function requireProgram(program: string, env: Record<string, string>): void {
  const refuse = (reason: string) => new ApiFailure("plugin_pane_open_failed", reason);
  if (!/[\\/]/.test(program)) {
    if (!hasTool(program, { ...baseEnvironment(), ...env })) throw refuse(missingTool(program));
    return;
  }
  if (os.name === "windows" ? os.findProgram(program) === null : !existsSync(program)) throw refuse(`Unable to spawn ${program} because it does not exist`);
  if (os.name === "windows") return;
  if (statSync(program).isDirectory()) throw refuse(`Unable to spawn ${program} because it is a directory`);
  try {
    accessSync(program, constants.X_OK);
  } catch {
    throw refuse(`Unable to spawn ${program} because it is not executable`);
  }
}

export function pluginEnvName(key: string): string | null {
  return key.startsWith(HERDR_ENV_PREFIX) ? key.slice(HERDR_ENV_PREFIX.length) : envName(key);
}

export function baseEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith(HERDR_ENV_PREFIX)) continue;
    const name = envName(key);
    if (name !== null && !KEEP_ENV.has(name)) continue;
    if (isChildAgentEnvKey(key)) continue;
    env[key] = value;
  }
  if (PANE_SHELL_BIN) {
    env.PATH = env.PATH ? `${PANE_SHELL_BIN}:${env.PATH}` : PANE_SHELL_BIN;
    setEnv(env, "SHELL_BIN", PANE_SHELL_BIN);
  }
  return env;
}

export class PluginRuntime {
  private plugins = new Map<string, InstalledPluginInfo>();
  private registryMtime = -1;
  private logs: PluginCommandLogInfo[] = [];
  private nextLogId = 1;
  private inFlight = 0;
  private methodsInFlight = 0;

  constructor(private readonly env: RuntimeEnvironment) {}

  installed(): Map<string, InstalledPluginInfo> {
    this.refresh();
    return this.plugins;
  }

  refresh(force = false): void {
    let mtime = 0;
    try {
      mtime = statSync(registryPath()).mtimeMs;
    } catch {
      mtime = 0;
    }
    if (!force && mtime === this.registryMtime) return;
    try {
      this.plugins = withCoreParts(mtime === 0 ? new Map() : loadRegistry());
    } catch (err) {
      throw new ApiFailure("plugin_registry_load_failed", (err as Error).message);
    }
    this.registryMtime = mtime;
    for (const plugin of this.plugins.values()) this.hold(plugin, process.pid);
  }

  hold(plugin: InstalledPluginInfo, pid: number | undefined): void {
    if (!pid) return;
    try {
      holdInstallation(plugin.plugin_root, pid);
    } catch (err) {
      console.error(`plugin installation in use ${plugin.plugin_root}: ${(err as Error).message}`);
    }
  }

  invalidate(): void {
    this.registryMtime = -1;
  }

  resolveId(pluginId: string): string {
    return resolvePluginId(this.installed(), pluginId);
  }

  resolveAction(actionId: string): string {
    return resolveActionId(this.installed(), actionId);
  }

  plugin(pluginId: string): InstalledPluginInfo {
    const found = this.installed().get(this.resolveId(pluginId));
    if (!found) throw new ApiFailure("plugin_not_found", "plugin not found");
    return found;
  }

  logList(pluginId: string | null, limit: number): PluginCommandLogInfo[] {
    const filtered = this.logs.filter((log) => !pluginId || log.plugin_id === pluginId);
    return filtered.slice(Math.max(0, filtered.length - limit)).map((log) => withoutNulls(log));
  }

  private describe(env: Record<string, string>, plugin: InstalledPluginInfo, context: PluginInvocationContext): void {
    setEnv(env, "PLUGIN_ROOT", plugin.plugin_root);
    setEnv(env, "PLUGIN_CONFIG_DIR", pluginConfigDir(plugin.plugin_id));
    setEnv(env, "PLUGIN_STATE_DIR", pluginStateDir(plugin.plugin_id));
    setEnv(env, "SOCKET_PATH", this.env.socketPath);
    setEnv(env, "ENV", "1");
    setEnv(env, "PLUGIN_ID", plugin.plugin_id);
    env.HANDLER_LANGUAGE = language();
    setEnv(env, "PLUGIN_CONTEXT_JSON", JSON.stringify(withoutNulls(context)));
    setEnv(env, "PLUGIN_SETTINGS_JSON", JSON.stringify(pluginSettings(plugin)));
    if (this.env.binPath) setEnv(env, "BIN_PATH", this.env.binPath);
    if (isHerdrPlugin(plugin)) this.reachHerdr(env);
  }

  private asHerdr(env: Record<string, string>, plugin: InstalledPluginInfo): Record<string, string> {
    if (!isHerdrPlugin(plugin)) return env;
    mirrorHerdrEnv(env);
    env[`${HERDR_ENV_PREFIX}BIN_PATH`] = this.herdrCommand();
    return env;
  }

  herdrPlugins(): InstalledPluginInfo[] {
    return [...this.installed().values()].filter((plugin) => plugin.enabled && isHerdrPlugin(plugin));
  }

  openedPaneEnvironment(identity: { workspaceId: string; tabId: string; paneId: string }): Record<string, string> {
    const env: Record<string, string> = {};
    this.reachHerdr(env);
    setEnv(env, "ENV", "1");
    setEnv(env, "SOCKET_PATH", this.env.socketPath);
    setEnv(env, "WORKSPACE_ID", identity.workspaceId);
    setEnv(env, "TAB_ID", identity.tabId);
    setEnv(env, "PANE_ID", identity.paneId);
    mirrorHerdrEnv(env);
    env[`${HERDR_ENV_PREFIX}BIN_PATH`] = this.herdrCommand();
    return env;
  }

  private reachHerdr(env: Record<string, string>): void {
    const node = readEnv("NODE");
    if (node) setEnv(env, "NODE", node);
    env.PATH = [dirname(this.herdrCommand()), env.PATH ?? process.env.PATH].filter(Boolean).join(delimiter);
    env[`${HERDR_ENV_PREFIX}CONFIG_PATH`] = configPath();
  }

  private herdrCommand(): string {
    const beside = this.env.binPath ? join(dirname(this.env.binPath), "..", "herdr", "herdr") : "";
    return beside && existsSync(beside) ? beside : join(SHELL_DIR, "herdr", "herdr");
  }

  paneEnvironment(plugin: InstalledPluginInfo, entrypointId: string, cwd: string, given: Record<string, string>, context: PluginInvocationContext): Record<string, string> {
    const kept = Object.entries(given).filter(([key]) => !PANE_PROTECTED_ENV.has(pluginEnvName(key) ?? ""));
    const env: Record<string, string> = { PWD: cwd, ...Object.fromEntries(kept) };
    this.describe(env, plugin, context);
    setEnv(env, "PLUGIN_ENTRYPOINT_ID", entrypointId);
    return this.asHerdr(env, plugin);
  }

  commandEnvironment(run: CommandRun): Record<string, string> {
    const env = baseEnvironment();
    this.describe(env, run.plugin, run.context);
    if (run.actionId) setEnv(env, "PLUGIN_ACTION_ID", run.actionId);
    if (run.event) setEnv(env, "PLUGIN_EVENT", run.event);
    if (run.eventJson) setEnv(env, "PLUGIN_EVENT_JSON", run.eventJson);
    if (run.entrypointId) setEnv(env, "PLUGIN_ENTRYPOINT_ID", run.entrypointId);
    if (run.context.workspace_id) setEnv(env, "WORKSPACE_ID", run.context.workspace_id);
    if (run.context.tab_id) setEnv(env, "TAB_ID", run.context.tab_id);
    const paneId = run.paneId === undefined ? run.context.focused_pane_id : run.paneId;
    if (paneId) setEnv(env, "PANE_ID", paneId);
    if (run.context.clicked_url) setEnv(env, "PLUGIN_CLICKED_URL", run.context.clicked_url);
    if (run.context.link_handler_id) setEnv(env, "PLUGIN_LINK_HANDLER_ID", run.context.link_handler_id);
    return { ...this.asHerdr(env, run.plugin), ...(run.extraEnv ?? {}) };
  }

  startLog(run: CommandRun): PluginCommandLogInfo {
    const log = this.newLog(run);
    this.push(log);
    return log;
  }

  private newLog(run: CommandRun): PluginCommandLogInfo {
    return {
      log_id: `plugin-log-${this.nextLogId++}`,
      plugin_id: run.plugin.plugin_id,
      action_id: run.actionId ?? null,
      event: run.event ?? null,
      command: run.command,
      status: "running",
      started_unix_ms: Date.now(),
      finished_unix_ms: null,
      exit_code: null,
      stdout: null,
      stderr: null,
      error: null,
    };
  }

  start(run: CommandRun): PluginCommandLogInfo {
    ensurePluginUserDirs(run.plugin.plugin_id);
    const log = this.newLog(run);
    if (this.inFlight >= MAX_IN_FLIGHT) {
      const message = `maximum concurrent plugin commands reached (${MAX_IN_FLIGHT})`;
      this.push({ ...log, status: "failed", finished_unix_ms: log.started_unix_ms, stdout: "", stderr: "", error: message });
      throw new ApiFailure("plugin_command_limit_reached", message);
    }
    if (!hasTool(run.command[0]!, this.commandEnvironment(run))) {
      Object.assign(log, { status: "failed", finished_unix_ms: log.started_unix_ms, stdout: "", stderr: "", error: missingTool(run.command[0]!) });
      this.push(log);
      return withoutNulls(log);
    }
    this.push(log);
    this.inFlight += 1;
    const stdout = new CappedOutput();
    const stderr = new CappedOutput();
    let exitedAt: number | null = null;
    let settled = false;
    const finish = (exitCode: number | null, error: string | null) => {
      if (settled) return;
      settled = true;
      this.inFlight -= 1;
      log.finished_unix_ms = exitedAt ?? Date.now();
      log.exit_code = exitCode;
      log.stdout = stdout.toString();
      log.stderr = stderr.toString();
      log.error = error;
      log.status = error === null && exitCode === 0 ? "succeeded" : "failed";
    };
    try {
      const program = pluginProgram(run.plugin.plugin_root, run.command, this.commandEnvironment(run));
      const child = spawn(program.file, program.args, {
        ...program.options,
        cwd: run.plugin.plugin_root,
        env: this.commandEnvironment(run),
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
      this.hold(run.plugin, child.pid);
      child.stdout.on("data", (chunk: Buffer) => stdout.add(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.add(chunk));
      child.on("exit", () => (exitedAt = Date.now()));
      child.on("error", (err) => finish(null, err.message));
      child.on("close", (code) => finish(code, null));
      child.unref();
    } catch (err) {
      finish(null, `could not start plugin command: ${(err as Error).message}`);
    }
    return withoutNulls(log);
  }

  call(run: CommandRun, input: string | null, onData?: (stream: "stdout" | "stderr", data: string) => void): Promise<CallResult> {
    ensurePluginUserDirs(run.plugin.plugin_id);
    if (!hasTool(run.command[0]!, this.commandEnvironment(run))) return Promise.resolve({ exit_code: null, stdout: "", stderr: "", error: missingTool(run.command[0]!) });
    return new Promise((resolve) => {
      const stdout: Buffer[] = [];
      const stderr = new CappedOutput();
      let child;
      try {
        const program = pluginProgram(run.plugin.plugin_root, run.command, this.commandEnvironment(run));
        child = spawn(program.file, program.args, {
          ...program.options,
          cwd: run.plugin.plugin_root,
          env: this.commandEnvironment(run),
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (err) {
        resolve({ exit_code: null, stdout: "", stderr: "", error: (err as Error).message });
        return;
      }
      let settled = false;
      const done = (exitCode: number | null, error: string | null) => {
        if (settled) return;
        settled = true;
        resolve({ exit_code: exitCode, stdout: Buffer.concat(stdout).toString("utf8"), stderr: stderr.toString(), error });
      };
      child.stdout.on("data", (chunk: Buffer) => {
        stdout.push(chunk);
        onData?.("stdout", chunk.toString("utf8"));
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr.add(chunk);
        onData?.("stderr", chunk.toString("utf8"));
      });
      child.on("error", (err) => done(null, err.message));
      child.on("close", (code) => done(code, null));
      child.stdin.on("error", () => undefined);
      child.stdin.end(input ?? "");
    });
  }

  invoke(run: CommandRun, method: PluginManifestMethod, params: unknown): Promise<unknown> {
    const name = `${run.plugin.plugin_id}.${method.id}`;
    if (this.methodsInFlight >= MAX_IN_FLIGHT) return Promise.reject(new ApiFailure("plugin_command_limit_reached", `maximum concurrent plugin methods reached (${MAX_IN_FLIGHT})`));
    if (!hasTool(method.command[0]!, this.commandEnvironment(run))) return Promise.reject(new ApiFailure("plugin_method_failed", `${name}: ${missingTool(method.command[0]!)}`));
    ensurePluginUserDirs(run.plugin.plugin_id);
    this.methodsInFlight += 1;
    return new Promise<unknown>((resolve, reject) => {
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let size = 0;
      let errorSize = 0;
      let stopped: ApiFailure | null = null;
      const program = pluginProgram(run.plugin.plugin_root, method.command, this.commandEnvironment(run));
      const child = spawn(program.file, program.args, {
        ...program.options,
        cwd: run.plugin.plugin_root,
        env: this.commandEnvironment(run),
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      });
      const signal = (name: "SIGTERM" | "SIGKILL") => {
        if (child.pid && !os.stopTree(child.pid, name)) child.kill(name);
      };
      const stop = (failure: ApiFailure) => {
        if (stopped) return;
        stopped = failure;
        signal("SIGTERM");
        setTimeout(() => signal("SIGKILL"), METHOD_KILL_AFTER_MS).unref();
        reject(failure);
      };
      const timer = setTimeout(() => stop(new ApiFailure("plugin_method_timeout", `${name} did not finish in ${method.timeout_ms} ms`)), method.timeout_ms);
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > METHOD_OUTPUT_MAX_BYTES) stop(new ApiFailure("plugin_method_output_too_large", `${name} wrote more than ${METHOD_OUTPUT_MAX_BYTES} bytes`));
        else stdout.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        errorSize += chunk.length;
        if (errorSize <= OUTPUT_MAX_BYTES) stderr.push(chunk);
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(new ApiFailure("plugin_method_failed", `${name}: ${err.message}`));
      });
      child.on("close", (code, killed) => {
        clearTimeout(timer);
        if (stopped) return;
        if (code !== 0) {
          const message = Buffer.concat(stderr).toString("utf8").trim();
          reject(new ApiFailure("plugin_method_failed", message || `${name} ended with ${killed ?? `exit code ${code}`}`));
          return;
        }
        const text = Buffer.concat(stdout).toString("utf8").trim();
        try {
          resolve(text === "" ? null : JSON.parse(text));
        } catch {
          reject(new ApiFailure("plugin_method_bad_output", `${name} did not write JSON to stdout`));
        }
      });
      child.stdin.on("error", () => undefined);
      child.stdin.end(`${JSON.stringify(params ?? {})}\n`);
    }).finally(() => {
      this.methodsInFlight -= 1;
    });
  }

  runStartupHooks(): void {
    const snapshot = this.env.snapshot();
    const context = { ...currentContext(snapshot, "plugin.startup"), invocation_source: "startup" };
    const plugins = [...this.installed().values()]
      .filter((plugin) => plugin.enabled && manifestAvailable(plugin) && plugin.startup.length > 0 && missingTools(plugin).length === 0)
      .sort((a, b) => a.plugin_id.localeCompare(b.plugin_id));
    for (const plugin of plugins) {
      for (const startup of plugin.startup) {
        if (!platformSupported(startup.platforms, plugin.platforms)) continue;
        try {
          this.start({ plugin, command: startup.command, context, event: "startup" });
        } catch {
          continue;
        }
      }
    }
  }

  runEventHooks(event: EventEnvelope): void {
    const name = dotName(event.event);
    let installed: Map<string, InstalledPluginInfo>;
    try {
      installed = this.installed();
    } catch (err) {
      console.error(`plugin event hooks: ${(err as Error).message}`);
      return;
    }
    if (!(PLUGIN_HOOK_EVENTS as readonly string[]).includes(event.event) && ![...installed.values()].some((plugin) => plugin.daemon?.events.includes(name))) return;
    const plugins = [...installed.values()].filter(
      (plugin) => plugin.enabled && manifestAvailable(plugin) && plugin.events.some((hook) => hook.on === name) && missingTools(plugin).length === 0,
    );
    if (plugins.length === 0) return;
    const eventJson = JSON.stringify(event);
    const context = contextForEvent(this.env.snapshot(), event, name);
    for (const plugin of plugins) {
      for (const hook of plugin.events) {
        if (hook.on !== name || !platformSupported(hook.platforms, plugin.platforms)) continue;
        try {
          this.start({ plugin, command: hook.command, context, event: name, eventJson });
        } catch {
          continue;
        }
      }
    }
  }

  private push(log: PluginCommandLogInfo): void {
    this.logs.push(log);
    if (this.logs.length > LOG_LIMIT) this.logs.splice(0, this.logs.length - LOG_LIMIT);
  }
}
