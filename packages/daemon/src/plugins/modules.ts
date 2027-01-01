import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { addTalkPatterns, configDir, configSection, language, recordError, sessionDataDir, tr, translator, type EventEnvelope } from "@handler/shared";
import type { Dispose } from "@handler/shared/plugin-api";
import type { Link } from "@handler/shared/intercept-chain";
import { PluginServices } from "@handler/shared/plugin-services";
import type { DaemonApi, DaemonPaneKind, DaemonMethod, DaemonMethodOptions, DaemonModule, DaemonTerminal } from "@handler/shared/plugin-daemon";
import { talksFor } from "../agent/talks.js";
import type { Daemon, EventAudience, MethodContext } from "../daemon.js";
import { onOptions, options, userName } from "../options.js";
import { ApiFailure } from "../state.js";
import { addTabRoles } from "../tab-roles.js";
import { addTeamSetting } from "../team-settings.js";
import { readTyped } from "../typed-command.js";
import { fileInside } from "./extension.js";
import { addProvider } from "../agent/providers/catalog.js";
import { watchedFiles } from "./app-files.js";
import { placeIn } from "./place.js";
import { syntaxPlace } from "./syntax.js";
import { schedule } from "./schedule.js";
import { storageIn } from "./storage.js";
import { inBackground } from "../background.js";
import { pluginMessages } from "./locales.js";
import { manifestAvailable } from "./registry.js";
import { platformSupported } from "./manifest.js";
import { usageReadings } from "../usage-readings.js";
import { setAgentProfiles } from "../agent/runtime/profiles.js";
import { setUsageSource } from "../ext/usage.js";
import { ensurePluginUserDirs, pluginConfigDir, pluginStateDir } from "./paths.js";
import { baseEnvironment } from "./runtime.js";
import { missingTools } from "./tools.js";
import { dotName, eventKind, type InstalledPluginInfo } from "./types.js";
import type { WatchData, WatchedCode } from "./watch-main.js";

const ACTIVATE_LIMIT_MS = 10_000;
const BEAT_MS = 500;
const SAVE_LIMIT_MS = 1_000;
const NEVER_STOPPED = /^(plugin|client|server)\.|^agent\.ui\.(respond|trust)$/;
const ERROR_CODE = /^[a-z][a-z0-9_]*$/;

interface Running {
  plugin: InstalledPluginInfo;
  revision: string;
  disposers: Dispose[];
  ended: boolean;
}

function asFailure(err: unknown): unknown {
  const { code, message } = err as Error & { code?: unknown };
  return !(err instanceof ApiFailure) && typeof code === "string" && ERROR_CODE.test(code) ? new ApiFailure(code, message) : err;
}

function withCode<A extends unknown[], T>(run: (...args: A) => T): (...args: A) => T {
  return (...args) => {
    try {
      return run(...args);
    } catch (err) {
      throw asFailure(err);
    }
  };
}

function scriptPath(plugin: InstalledPluginInfo): string {
  const path = fileInside(plugin.plugin_root, plugin.daemon!.script);
  if (!path) throw new Error(`${plugin.daemon!.script} does not exist inside the plugin folder`);
  return path;
}

function revisionOf(plugin: InstalledPluginInfo): string {
  const stat = statSync(join(plugin.plugin_root, plugin.daemon!.script), { throwIfNoEntry: false });
  return [plugin.version, stat?.size, stat?.mtimeMs].join("-");
}

function folderUrl(plugin: InstalledPluginInfo): string {
  return `${pathToFileURL(dirname(scriptPath(plugin))).href}/`;
}

function watcherEntry(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const bundled = join(here, "plugin-watch.js");
  return existsSync(bundled) ? bundled : join(here, "watch-main.js");
}

function terminalOf(daemon: Daemon, paneId: string): DaemonTerminal | null {
  const terminal = daemon.terminals.get(paneId);
  if (!terminal || terminal.exited) {
    const pid = daemon.agentPanes?.processId(paneId) ?? 0;
    return pid > 0 ? { pid, activeAt: 0, env: null, lastCommand: () => null, write: () => undefined, paste: () => undefined, read: () => Promise.resolve("") } : null;
  }
  return {
    get pid() {
      return terminal.pid;
    },
    get activeAt() {
      return terminal.activeAt;
    },
    env: daemon.paneEnv.get(paneId) ?? null,
    lastCommand: () => readTyped(paneId),
    write: (text) => terminal.write(text),
    paste: (text) => terminal.write(terminal.pasteText(text)),
    read: async (lines) => {
      await terminal.flush();
      return terminal.read("recent_unwrapped", "text", lines).text;
    },
  };
}

export class DaemonModules {
  private readonly running = new Map<string, Running>();
  private readonly problems = new Map<string, string>();
  private readonly folders = new Map<string, string>();
  private readonly beat = new Int32Array(new SharedArrayBuffer(4));
  private readonly stoppedPath = join(sessionDataDir(), "plugin-stopped.json");
  private readonly stopped: Map<string, string>;
  private watcher: Worker | null = null;
  private beating: NodeJS.Timeout | null = null;
  private queue: Promise<void> = Promise.resolve();
  private begin: () => void = () => undefined;
  private closed = false;
  private leaving = false;
  private unsettled = 0;
  private plugins: InstalledPluginInfo[] = [];
  private readonly pluginListeners = new Set<() => void>();
  private readonly agents: { owner: string; agent: string; name: string }[] = [];
  private readonly services = new PluginServices((owner, error) => this.failed(owner, "service", error));

  constructor(
    private readonly daemon: Daemon,
    private readonly changed: () => void,
  ) {
    this.stopped = this.readStopped();
  }

  get ready(): Promise<void> {
    return this.settled();
  }

  get settling(): boolean {
    return this.unsettled > 0;
  }

  private async settled(): Promise<void> {
    for (let waited: Promise<void> | null = null; waited !== this.queue; ) await (waited = this.queue);
  }

  expect(): void {
    this.unsettled += 1;
    this.queue = new Promise((resolve) => {
      this.begin = () => {
        this.unsettled -= 1;
        this.begin = () => undefined;
        resolve();
      };
    });
    process.on("uncaughtException", (error) => this.uncaught(error));
    process.on("unhandledRejection", (reason) => this.rejected(reason));
  }

  problem(pluginId: string): string | null {
    return this.problems.get(pluginId) ?? null;
  }

  forgive(pluginId: string): void {
    if (this.stopped.delete(pluginId)) this.writeStopped();
  }

  giveUp(): void {
    this.begin();
  }

  sync(plugins: InstalledPluginInfo[]): Promise<void> {
    this.unsettled += 1;
    this.begin();
    this.queue = this.queue
      .then(() => this.arrange(plugins))
      .catch((err: Error) => console.error(`daemon plugins: ${err.message}`))
      .finally(() => (this.unsettled -= 1));
    return this.queue;
  }

  close(): void {
    this.closed = true;
    for (const id of [...this.running.keys()]) this.end(id);
    if (this.beating) clearInterval(this.beating);
    void this.watcher?.terminate();
  }

  private async arrange(plugins: InstalledPluginInfo[]): Promise<void> {
    if (this.closed) return;
    this.plugins = plugins;
    const wanted = new Map(
      plugins.filter((plugin) => plugin.daemon && plugin.enabled && manifestAvailable(plugin) && platformSupported(null, plugin.platforms) && missingTools(plugin).length === 0).map((plugin) => [plugin.plugin_id, plugin]),
    );
    const before = JSON.stringify([...this.problems]);
    for (const [id, module] of this.running) {
      const plugin = wanted.get(id);
      if (!plugin || revisionOf(plugin) !== module.revision) this.end(id);
    }
    for (const id of this.problems.keys()) if (!wanted.has(id)) this.problems.delete(id);
    const starting = [...wanted.values()].filter((plugin) => !this.running.has(plugin.plugin_id));
    this.watch([...this.running.values()].map(({ plugin }) => plugin).concat(starting));
    for (const plugin of starting) await this.start(plugin);
    for (const listener of [...this.pluginListeners]) listener();
    if (JSON.stringify([...this.problems]) !== before) this.changed();
  }

  private async start(plugin: InstalledPluginInfo): Promise<void> {
    const id = plugin.plugin_id;
    const revision = revisionOf(plugin);
    if (this.stopped.get(id) === revision) {
      this.problems.set(id, tr("plugins.daemon_code_stopped"));
      return;
    }
    const module: Running = { plugin, revision, disposers: [], ended: false };
    this.running.set(id, module);
    try {
      ensurePluginUserDirs(id);
      this.folders.set(folderUrl(plugin), id);
      const code = (await import(`${pathToFileURL(scriptPath(plugin)).href}?v=${encodeURIComponent(revision)}`)) as Partial<DaemonModule>;
      if (typeof code.activate !== "function") throw new Error(`${plugin.daemon!.script} has no activate function`);
      const activated = Promise.resolve(code.activate(this.apiOf(module)));
      const limit = new Promise<never>((_, fail) => setTimeout(() => fail(new Error(`activate did not finish in ${ACTIVATE_LIMIT_MS}ms`)), ACTIVATE_LIMIT_MS).unref());
      const tracked = activated.then((dispose) => {
        if (typeof dispose === "function") this.guard(id, "dispose", () => void this.track(module, dispose));
      });
      await Promise.race([tracked, limit]);
      this.problems.delete(id);
    } catch (err) {
      this.failed(id, "activate", err);
      this.end(id);
      this.problems.set(id, tr("plugins.daemon_code_failed", { error: [this.placeOf(id, err) ?? (await this.syntaxOf(plugin, err)), (err as Error).message].filter(Boolean).join(" · ") }));
    }
  }

  private end(id: string): void {
    const module = this.running.get(id);
    if (!module) return;
    this.running.delete(id);
    module.ended = true;
    for (const dispose of [...module.disposers].reverse()) this.guard(id, "dispose", dispose);
  }

  private track(module: Running, dispose: () => unknown): Dispose {
    const once = () => {
      const at = module.disposers.indexOf(once);
      if (at < 0) return;
      module.disposers.splice(at, 1);
      dispose();
    };
    if (module.ended) {
      dispose();
      return () => undefined;
    }
    module.disposers.push(once);
    return once;
  }

  agentsOf(id: string): { id: string; name: string }[] {
    return this.agents.filter(({ owner }) => owner === id).map(({ agent, name }) => ({ id: agent, name }));
  }

  private async syntaxOf(plugin: InstalledPluginInfo, err: unknown): Promise<string | null> {
    if (!(err instanceof SyntaxError)) return null;
    const root = realpathSync(plugin.plugin_root);
    const script = scriptPath(plugin);
    const others = watchedFiles(root).filter((file) => /\.m?js$/.test(file)).map((file) => join(root, file));
    return syntaxPlace(root, [script, ...others.filter((file) => file !== script)]);
  }

  private placeOf(id: string, err: unknown): string | null {
    const root = this.plugins.find((plugin) => plugin.plugin_id === id)?.plugin_root;
    return root ? placeIn(`${pathToFileURL(realpathSync(root)).href}/`, err) : null;
  }

  private failed(id: string, what: string, err: unknown): void {
    const place = this.placeOf(id, err);
    recordError(`plugin:${id} ${what}${place ? ` (${place})` : ""}`, err, null);
  }

  private guard(id: string, what: string, run: () => unknown): void {
    try {
      const answer = run();
      if (answer instanceof Promise) answer.catch((err: unknown) => this.failed(id, what, err));
    } catch (err) {
      this.failed(id, what, err);
    }
  }

  private apiOf(module: Running): DaemonApi {
    const { plugin } = module;
    const { plugin_id: id, plugin_root: root } = plugin;
    const talks = talksFor(id);
    this.track(module, () => talks.end());
    const fileOf = (file: string) => {
      const path = fileInside(root, file);
      if (!path) throw new Error(`${file} does not exist inside the plugin folder`);
      return path;
    };
    const startable = (file: string) => {
      if (module.ended) throw new Error(`${file} was not started because the plugin is off`);
      return fileOf(file);
    };
    const listen = (listener: (event: EventEnvelope, audience?: EventAudience) => void) => {
      this.daemon.on("event", listener);
      return this.track(module, () => this.daemon.off("event", listener));
    };
    return {
      id,
      root,
      paths: { config: pluginConfigDir(id), state: pluginStateDir(id), session: sessionDataDir(), handlerConfig: configDir() },
      events: {
        publish: (name, data) => {
          if (!plugin.daemon!.events.includes(name)) throw new Error(`event '${name}' is not listed in [daemon] events`);
          if (!module.ended) this.daemon.publish(eventKind(name), data);
        },
        on: (name, listener) => listen((event, audience) => void (audience !== "window" && dotName(event.event) === name && this.guard(id, `event ${name}`, () => listener(event.data)))),
        onWindow: (listener) => {
          const attached = (clientId: string) => this.guard(id, "window", () => listener({ clientId, attached: true }));
          const gone = (clientId: string) => this.guard(id, "window", () => listener({ clientId, attached: false }));
          this.daemon.on("window_attached", attached);
          this.daemon.on("window_gone", gone);
          return this.track(module, () => {
            this.daemon.off("window_attached", attached);
            this.daemon.off("window_gone", gone);
          });
        },
      },
      talks: {
        attach: (guest) => this.track(module, talks.attach(guest)),
        get: talks.get,
        leadOf: talks.leadOf,
        rules: (make) => this.track(module, talks.rules(make)),
        opener: (name, opener) => this.track(module, talks.opener(name, { check: withCode((given, from) => opener.check(given, from)), opened: (paneId, checked) => opener.opened(paneId, checked) })),
      },
      config: options,
      section: <T extends object>(name: string) => configSection(options(), name) as T,
      onConfig: (listener) => this.track(module, onOptions(() => this.guard(id, "onConfig", listener))),
      storage: storageIn(pluginStateDir(id)),
      intercept: (method, handler, given) => {
        if (NEVER_STOPPED.test(method)) throw new Error(`${method} cannot be intercepted`);
        return this.track(module, this.daemon.intercepts.add(id, method, handler as unknown as Link["run"], given?.order));
      },
      schedule: (name, when, run) => this.track(module, schedule(when, () => this.guard(id, `schedule ${name}`, run))),
      registerAgent: ({ id: agent, name, command, args = [], login = null, install = "", protocol = "acp", env, files, connect }) => {
        if (!/^[a-z][a-z0-9-]{0,39}$/.test(agent)) throw new Error("agent id must use lowercase letters, digits or hyphen");
        const own = (part: string) => (part.startsWith("./") ? fileOf(part.slice(2)) : part);
        const off = addProvider({ agent, name, link: protocol, command: own(command), args: args.map(own), login, install, env, files, connect });
        const row = { owner: id, agent, name };
        this.agents.push(row);
        this.changed();
        return this.track(module, () => {
          this.agents.splice(this.agents.indexOf(row), 1);
          off();
        });
      },
      registerPaneKind: (entrypoint, kind) => this.track(module, this.followPanes(id, entrypoint, kind)),
      provide: (service, version, value) => this.track(module, this.services.provide(id, service, version, value)),
      use: <T>(service: string, version?: string) => this.services.use(service, version) as T | null,
      onService: <T>(service: string, version: string, listener: (value: T | null) => void) => this.track(module, this.services.on(id, service, version, listener as (value: unknown) => void)),
      registerMethod: (name, handler, given = {}) => this.track(module, this.daemon.addMethod(name, this.methodOf(id, name, handler, given), given)),
      spawn: (file, args = [], given = {}) => {
        const command = [process.execPath, startable(file), ...args];
        const [program, ...rest] = given.background ? inBackground(command) : command;
        const child: ChildProcess = spawn(program!, rest, { stdio: ["pipe", "pipe", "pipe", ...(given.ipc ? (["ipc"] as const) : [])], env: { ...process.env, ...given.env }, cwd: root });
        child.on("error", (err) => this.failed(id, `spawn ${file}`, err));
        const off = this.track(module, () => child.kill());
        child.once("close", () => module.disposers.includes(off) && module.disposers.splice(module.disposers.indexOf(off), 1));
        return child;
      },
      worker: (file, data) => {
        const worker = new Worker(startable(file), { workerData: data });
        worker.on("error", (err) => this.failed(id, `worker ${file}`, err));
        this.track(module, () => void worker.terminate());
        return worker;
      },
      snapshot: () => this.daemon.snapshot(),
      pane: (paneId) => {
        const pane = this.daemon.state.panes.get(this.daemon.paneAliases.get(paneId) ?? paneId);
        return pane ? this.daemon.paneInfo(pane) : null;
      },
      panes: () => [...this.daemon.state.panes.values()].map((pane) => this.daemon.paneInfo(pane)),
      terminal: (paneId) => terminalOf(this.daemon, paneId),
      environment: () => baseEnvironment(),
      request: async <T>(method: string, params: Record<string, unknown> = {}) => (await this.daemon.dispatch(method, params, { clientId: null, plugin: id })) as unknown as T,
      tables: (name) => this.plugins.filter((each) => each.enabled && manifestAvailable(each) && each.tables[name] !== undefined).map((each) => ({ pluginId: each.plugin_id, root: each.plugin_root, value: each.tables[name] })),
      onPluginsChanged: (listener) => {
        const run = () => this.guard(id, "onPluginsChanged", listener);
        this.pluginListeners.add(run);
        return this.track(module, () => this.pluginListeners.delete(run));
      },
      teamSettings: (workspaceId) => ({ ...this.daemon.state.workspace(workspaceId).settings }),
      registerTeamSetting: (key, read) => this.track(module, addTeamSetting(key, withCode(read))),
      registerTabRoles: (find) => {
        const off = addTabRoles((tab) => {
          try {
            return find(tab);
          } catch (err) {
            this.failed(id, "tab roles", err);
            return null;
          }
        });
        const changed = () => this.daemon.publish("tab_roles_changed", {}, "window");
        changed();
        return this.track(module, () => {
          off();
          changed();
        });
      },
      registerTalkPatterns: (patterns) => this.track(module, addTalkPatterns(patterns)),
      registerUsageSource: (source) => this.track(module, setUsageSource(source)),
      registerAgentProfiles: (agent, profiles) => this.track(module, setAgentProfiles(agent, profiles)),
      registerClaudeProfiles: (profiles) => this.track(module, setAgentProfiles("claude", profiles)),
      usageOf: (profile) => usageReadings.of(profile),
      claudeSessions: () => this.daemon.agentPanes?.claudeSessions() ?? [],
      language: () => language(),
      t: translator(() => pluginMessages(plugin.plugin_root)),
      userName: () => userName(),
      log: (message) => console.log(`plugin ${id}: ${message}`),
      onDispose: (run) => this.track(module, run),
    };
  }

  private followPanes(id: string, entrypoint: string, kind: DaemonPaneKind): Dispose {
    const open = new Map<string, Dispose>();
    const look = () => {
      const now = new Set<string>();
      for (const pane of this.daemon.state.panes.values()) {
        const info = this.daemon.paneInfo(pane);
        if (info.plugin?.plugin_id !== id || info.plugin.entrypoint_id !== entrypoint) continue;
        now.add(pane.id);
        if (open.has(pane.id)) continue;
        open.set(pane.id, () => undefined);
        this.guard(id, `pane ${entrypoint}`, () => {
          const closed = kind.opened(info);
          if (typeof closed === "function") open.set(pane.id, closed);
        });
      }
      for (const [paneId, closed] of [...open]) {
        if (now.has(paneId)) continue;
        open.delete(paneId);
        this.guard(id, `pane ${entrypoint}`, closed);
      }
    };
    const heard = (event: EventEnvelope) => /^(pane|tab|workspace|popup)_(created|closed|exited|opened)$/.test(event.event) && queueMicrotask(look);
    this.daemon.on("event", heard);
    queueMicrotask(look);
    return () => {
      this.daemon.off("event", heard);
      for (const closed of open.values()) this.guard(id, `pane ${entrypoint}`, closed);
      open.clear();
    };
  }

  private methodOf(id: string, name: string, handler: DaemonMethod, given: DaemonMethodOptions) {
    return async (params: Record<string, unknown>, context: MethodContext) => {
      if (given.windowOnly && !(context.clientId !== null && (await context.fromApp?.()))) throw new ApiFailure("window_only", tr("plugins.window_only", { name }));
      try {
        const answer = await handler(params, { clientId: context.clientId, gone: context.gone ?? (() => false) });
        return typeof answer === "object" && answer !== null && typeof (answer as { type?: unknown }).type === "string" ? (answer as { type: string }) : { type: "plugin_method_result", result: answer ?? null };
      } catch (err) {
        const failure = asFailure(err);
        if (failure instanceof ApiFailure) throw failure;
        this.failed(id, name, err);
        throw new ApiFailure("plugin_method_failed", `${name}: ${(err as Error).message}`);
      }
    };
  }

  private ownerOf(stack: string): [string, string] | undefined {
    return [...this.folders].find(([folder]) => stack.includes(folder));
  }

  private rejected(reason: unknown): void {
    const owner = this.ownerOf(String((reason as Error)?.stack ?? reason));
    if (owner) this.failed(owner[1], "unhandled", reason);
    else this.daemon.noteFailure("unhandled", reason);
  }

  private uncaught(error: Error): void {
    const stack = String(error?.stack ?? error);
    const owner = this.ownerOf(stack);
    if (owner) {
      this.failed(owner[1], "uncaught", error);
      return;
    }
    console.error(`uncaught ${stack}`);
    if (this.leaving) return;
    this.leaving = true;
    const limit = new Promise<void>((done) => setTimeout(done, SAVE_LIMIT_MS));
    void Promise.race([this.daemon.saveNow(), limit])
      .catch(() => undefined)
      .finally(() => process.kill(process.pid, "SIGKILL"));
  }

  private watch(plugins: InstalledPluginInfo[]): void {
    const code = plugins.flatMap((plugin): WatchedCode[] => {
      try {
        return [{ id: plugin.plugin_id, folder: folderUrl(plugin), revision: revisionOf(plugin) }];
      } catch {
        return [];
      }
    });
    if (code.length > 0 && !this.watcher) {
      this.beating = setInterval(() => Atomics.add(this.beat, 0, 1), BEAT_MS);
      this.beating.unref();
      this.watcher = new Worker(watcherEntry(), { workerData: { beat: this.beat, code, stoppedPath: this.stoppedPath } satisfies WatchData });
      this.watcher.unref();
      this.watcher.on("error", (err) => console.error(`plugin watch: ${(err as Error).message}`));
    } else this.watcher?.postMessage(code);
  }

  private readStopped(): Map<string, string> {
    if (!existsSync(this.stoppedPath)) return new Map();
    try {
      return new Map(Object.entries(JSON.parse(readFileSync(this.stoppedPath, "utf8")) as Record<string, string>));
    } catch (err) {
      console.error(`${this.stoppedPath}: ${(err as Error).message}`);
      return new Map();
    }
  }

  private writeStopped(): void {
    if (this.stopped.size === 0) rmSync(this.stoppedPath, { force: true });
    else writeFileSync(this.stoppedPath, `${JSON.stringify(Object.fromEntries(this.stopped), null, 2)}\n`, { mode: 0o600 });
  }
}
