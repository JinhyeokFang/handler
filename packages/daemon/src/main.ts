import { outliving } from "./windows/hidden.js";
import { followManifestCatalog } from "./agent/manifest-update.js";
import { reloadManifests } from "./agent/manifest.js";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync, mkdirSync } from "node:fs";
import type { Socket } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { adoptLoginShellEnvironment, apiSocketPath, clientSocketPath, daemonLogPath, daemonPidPath, sessionDataDir, dropEnv, isDaemonRunning, loadConfig, openDaemonLog, os, readEnv, recordError, sessionPath, setEnv } from "@handler/shared";
import { setOptions } from "./options.js";
import { ApiFailure } from "./state.js";
import { HeapTrimmer } from "./heap.js";
import { HolderLink } from "./holder/link.js";
import { readUtf8 } from "./linux/locale.js";
import { Daemon } from "./daemon.js";
import { registerAllMethods } from "./methods/index.js";
import { AgentPaneHost } from "./agent/runtime/host.js";
import { findClaudeExecutable } from "./agent/runtime/executable.js";
import { settingsMethods } from "./settings/index.js";
import { mcpMethods } from "./settings/mcp.js";
import { withMcpSeats } from "./settings/mcp-seat.js";
import { loadClaudeSdk } from "./agent/claude-sdk.js";
import { preparePlugins, startPlugins } from "./plugins/index.js";
import { startSchedules } from "./schedules/index.js";
import { startStayAwake } from "./stay-awake.js";
import { startPulls } from "./pulls.js";
import { startMade } from "./made.js";
import { talksFor } from "./agent/talks.js";
import { reqStr, requireWorkspace } from "./methods/params.js";
import { searchIndex } from "./search/service.js";
import { loadHistory, loadSession, restoreSession, SessionStore, SessionWriter } from "./persist.js";
import { startApiServer, startClientServer } from "./server.js";
import { SessionState } from "./state.js";
import { SHELL_DIR } from "./terminal.js";
import { receivePasses } from "./window-passes.js";
import { planAgentResumes, startAgentResumes } from "./agent-resume.js";
import { terminalConfigFrom } from "./terminal-config.js";

const HANDOFF_TIMEOUT_MS = 30_000;
const TAKEOVER_POLL_MS = 200;
const OLD_DAEMON_EXIT_TIMEOUT_MS = 20_000;
const EXIT_POLL_MS = 10;
const ANSWER_WAIT_MS = 200;
const TYPING_MS = 3_000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!alive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, EXIT_POLL_MS));
  }
  return !alive(pid);
}

function daemonBuildId(entry: string | undefined = process.argv[1]): string | null {
  if (!entry) return null;
  try {
    const info = statSync(entry);
    return `${info.size}:${Math.floor(info.mtimeMs)}`;
  } catch {
    return null;
  }
}

function commandPath(): string | null {
  const given = readEnv("BIN_PATH");
  if (!given) return existsSync(join(SHELL_DIR, "bin", os.commandFile)) ? join(SHELL_DIR, "bin", os.commandFile) : null;
  return given;
}

async function main(): Promise<void> {
  mkdirSync(sessionDataDir(), { recursive: true, mode: 0o700 });
  const writeLog = console.log.bind(console);
  const writeError = console.error.bind(console);
  console.log = (...args: unknown[]) => writeLog(new Date().toISOString(), ...args);
  console.error = (...args: unknown[]) => {
    writeError(new Date().toISOString(), ...args);
    recordError("daemon", args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "));
  };
  const steps: string[] = [];
  let stepAt = 0;
  const step = (name: string) => {
    const now = performance.now();
    steps.push(`${name} ${Math.round(now - stepAt)}ms`);
    stepAt = now;
  };
  step("load");
  if (!readEnv("LOGIN_ENV")) await adoptLoginShellEnvironment();
  if (os.name === "linux") readUtf8(process.env);
  step("environment");
  dropEnv(process.env, "LOGIN_ENV");
  const { config, diagnostics } = loadConfig();
  setOptions(config);
  for (const line of diagnostics) console.error(`config: ${line}`);
  const handoffFrom = Number(readEnv("HANDOFF_FROM") ?? "") || null;
  dropEnv(process.env, "HANDOFF_FROM");
  const handedPasses = handoffFrom === null ? Promise.resolve([]) : receivePasses();
  if (handoffFrom === null && (await isDaemonRunning())) throw new Error(`Handler daemon is already running (socket busy at ${apiSocketPath()})`);
  const stoppingPath = `${daemonPidPath()}.stopping`;
  const stoppingPid = handoffFrom === null && existsSync(stoppingPath) ? Number(readFileSync(stoppingPath, "utf8")) : 0;
  if (stoppingPid > 0) {
    if (!(await waitForExit(stoppingPid, OLD_DAEMON_EXIT_TIMEOUT_MS))) console.error(`daemon ${stoppingPid} is still stopping`);
    step("old daemon");
  }
  await loadClaudeSdk();
  step("claude sdk");
  const holder = await HolderLink.open();
  await holder.hello();
  step("holder");
  if (handoffFrom !== null && !(await waitForExit(handoffFrom, OLD_DAEMON_EXIT_TIMEOUT_MS))) console.error(`handoff: daemon ${handoffFrom} did not exit in time`);
  if (handoffFrom !== null) step("old daemon");
  const socketPath = apiSocketPath();
  const clientPath = clientSocketPath();

  preparePlugins();
  step("plugins");

  const loaded = await loadSession(sessionPath());
  if (loaded.status !== "ok" && loaded.status !== "missing") console.error(`session file ${loaded.status}: ${loaded.error ?? ""}`);
  const history = config.experimental.pane_history ? await loadHistory(join(dirname(sessionPath()), "session-history.json")) : null;
  const restored = loaded.snapshot ? restoreSession(loaded.snapshot, history) : { state: new SessionState(), history: new Map<string, string>() };
  const resumes = config.session.resume_agents_on_restore ? planAgentResumes(restored.state) : [];
  for (const plan of resumes) restored.history.delete(plan.paneId);
  const terminalResumes = resumes.filter((plan) => restored.state.panes.get(plan.paneId)?.kind === "terminal");

  const pluginTerminals = [...restored.state.panes.values()].filter((pane) => pane.kind === "terminal" && pane.plugin).map((pane) => pane.id);

  step("session");

  const daemon = new Daemon(restored.state, {
    socketPath,
    sessionPath: sessionPath(),
    binPath: commandPath(),
    initialHistory: restored.history,
    holder,
    terminalConfig: terminalConfigFrom(config),
    newAgentPermissionMode: config.session.new_agent_permission_mode,
    todoTools: config.session.todo_tools,
    remoteControl: config.session.remote_control,
    resumePanes: new Set([...terminalResumes.map((plan) => plan.paneId), ...pluginTerminals]),
  });
  if (handoffFrom !== null) daemon.windowPasses.take(await handedPasses);
  const writer = new SessionWriter(sessionPath(), loaded.status !== "ok" && loaded.status !== "missing");
  const store = new SessionStore(
    {
      state: daemon.state,
      terminals: daemon.terminals,
      paneCwdChanged: (paneId) => daemon.publish("pane_updated", { pane: daemon.paneInfo(daemon.state.pane(paneId)) }),
    },
    writer,
    { paneHistory: () => config.experimental.pane_history },
  );
  daemon.saveNow = () => store.saveNow();
  daemon.on("dirty", () => store.schedule());
  daemon.on("automatic_dirty", () => store.scheduleAutomatic());
  daemon.on("pane_exit_checkpoint", () => store.checkpointPaneExit());
  daemon.on("pane_exit_checkpointed", () => store.finishPaneExit());
  registerAllMethods(daemon);
  const agentPanes = new AgentPaneHost(daemon, {
    resumeOnRestore: config.session.resume_agents_on_restore,
    continueInterrupted: config.session.continue_interrupted_on_restore,
    keepAlive: config.session.keep_agents_alive,
    holder,
    startupDelayMs: config.session.startup_per_agent_delay_ms,
    claudeExecutable: findClaudeExecutable,
  });
  daemon.agentPanes = agentPanes;
  daemon.pluginCode?.expect();
  agentPanes.register();
  const settingsPort = { sessions: () => agentPanes.liveSessions(), seat: (paneId: string) => agentPanes.providers.session(paneId)?.mcp ?? null, ended: (paneId: string) => agentPanes.session(paneId)?.status === "exited", claudeExecutable: findClaudeExecutable };
  daemon.registerMethods(settingsMethods(settingsPort));
  daemon.registerMethods(withMcpSeats(settingsPort, mcpMethods(settingsPort)));
  agentPanes.attachSink(daemon.agentRuntimeSink);
  const schedules = startSchedules(daemon);
  const stayAwake = startStayAwake(daemon);
  const pulls = startPulls(daemon);
  const made = startMade(daemon, pulls);

  const apiServer = await startApiServer(daemon, socketPath);
  const clientServer = await startClientServer(daemon, clientPath);
  step("listen");
  const windows = new Set<Socket>();
  clientServer.on("connection", (socket) => {
    windows.add(socket);
    socket.on("close", () => windows.delete(socket));
  });
  daemon.start();
  void startAgentResumes(terminalResumes, (paneId) => (daemon.stopping ? undefined : daemon.terminals.get(paneId)), config.session.startup_per_agent_delay_ms);
  holder.releaseUnclaimed(new Set(daemon.state.panes.keys()));
  startPlugins(daemon);
  void daemon.pluginCode!.ready.then(() => stopping || searchIndex.start());
  followManifestCatalog(() => reloadManifests());
  daemon.on("event", ({ event, data }) => {
    if (event === "pane_agent_status_changed" && (data as { agent_status?: string }).agent_status !== "working") searchIndex.turnEnded();
  });
  mkdirSync(dirname(daemonPidPath()), { recursive: true });
  writeFileSync(daemonPidPath(), `${process.pid}\n`);
  new HeapTrimmer(() => [...daemon.terminals.values()].some((terminal) => Date.now() - terminal.lastInputAt < TYPING_MS)).start();
  step("panes");

  daemon.on("cwds", (cwds) => {
    if (!daemon.stopping && store.applyCwds(cwds)) store.scheduleAutomatic();
  });

  let stopping = false;
  let pendingHandoff: { resolve: (pid: number) => void; reject: (err: Error) => void; pid: number } | null = null;
  const removePidFile = () => {
    try {
      if (readFileSync(daemonPidPath(), "utf8").trim() === String(process.pid)) unlinkSync(daemonPidPath());
    } catch {
      void 0;
    }
  };
  const watchTakeover = () => {
    const watch = setInterval(() => {
      if (!pendingHandoff || stopping || holder.connected) {
        clearInterval(watch);
        return;
      }
      void holder.reachable().then((live) => {
        if (live && pendingHandoff) void handOff();
      });
    }, TAKEOVER_POLL_MS);
  };
  const handOff = async () => {
    if (stopping) return;
    stopping = true;
    daemon.stopping = true;
    daemon.pluginCode?.close();
    apiServer.close();
    clientServer.close();
    for (const socket of windows) socket.end();
    await store.saveNow(false);
    await daemon.agentPanes?.shutdown(true);
    await schedules.close(true);
    stayAwake.release();
    pulls.close();
    made.close();
    searchIndex.close();
    daemon.sshAgents?.stop();
    pendingHandoff?.resolve(pendingHandoff.pid);
    console.log(`Handler daemon ${process.pid} handed off`);
    const deadline = Date.now() + ANSWER_WAIT_MS;
    while (daemon.answering > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, EXIT_POLL_MS));
    if (pendingHandoff?.pid) writeFileSync(daemonPidPath(), `${pendingHandoff.pid}\n`);
    else removePidFile();
    process.exit(0);
  };
  holder.on("replaced", () => void handOff());
  holder.on("lost", () => {
    console.error("Handler holder connection lost; held panes have ended");
    if (pendingHandoff) watchTakeover();
  });
  holder.on("restored", () => {
    if (stopping) return;
    console.error("Handler holder connection restored");
    daemon.reopenLostPanes();
    agentPanes.holderRestored();
    holder.releaseUnclaimed(new Set(daemon.state.panes.keys()));
  });
  holder.on("unavailable", (reason) => {
    if (!stopping) daemon.failLostPanes(reason);
  });
  daemon.liveHandoff = async (params) => {
    if (stopping || pendingHandoff) throw new ApiFailure("live_handoff_busy", "a handoff or stop is already in progress");
    const runtime = typeof params.runtime === "string" ? params.runtime : process.execPath;
    const entry = typeof params.entry === "string" ? params.entry : process.argv[1]!;
    if (!existsSync(entry)) throw new ApiFailure("live_handoff_failed", `daemon entry ${entry} not found`);
    await holder.ready().catch(() => undefined);
    if (stopping || pendingHandoff) throw new ApiFailure("live_handoff_busy", "a handoff or stop is already in progress");
    holder.pause();
    await store.saveNow();
    const env: NodeJS.ProcessEnv = { ...process.env };
    setEnv(env, "HANDOFF_FROM", String(process.pid));
    if (params.electron_as_node === true) env.ELECTRON_RUN_AS_NODE = "1";
    else if (params.electron_as_node === false) delete env.ELECTRON_RUN_AS_NODE;
    const log = openDaemonLog();
    const child = outliving(() => spawn(runtime, [entry], { detached: true, stdio: ["ignore", log, log, ...(os.name === "macos" ? [] : (["ipc"] as const))], env, cwd: homedir() }));
    child.send?.({ window_passes: daemon.windowPasses.handOver() }, (error) => error && console.error(`handoff: windows: ${error.message}`));
    child.channel?.unref();
    child.unref();
    const newPid = await new Promise<number>((resolve, reject) => {
      pendingHandoff = { resolve, reject, pid: child.pid ?? 0 };
      if (!holder.connected) watchTakeover();
      const timeout = setTimeout(() => {
        pendingHandoff = null;
        if (child.pid && alive(child.pid)) child.kill("SIGTERM");
        reject(new ApiFailure("live_handoff_failed", `new daemon did not take over within ${HANDOFF_TIMEOUT_MS / 1000}s; see ${daemonLogPath()}`));
      }, HANDOFF_TIMEOUT_MS);
      const failed = (reason: string) => {
        if (!pendingHandoff) return;
        clearTimeout(timeout);
        pendingHandoff = null;
        reject(new ApiFailure("live_handoff_failed", `${reason}; see ${daemonLogPath()}`));
      };
      child.once("error", (err) => failed(`new daemon did not start: ${err.message}`));
      child.once("exit", (code) => failed(`new daemon exited with ${code}`));
      const done = pendingHandoff.resolve;
      pendingHandoff.resolve = (pid) => {
        clearTimeout(timeout);
        done(pid);
      };
    }).catch((err: Error) => {
      holder.resume();
      throw err;
    });
    return { type: "live_handoff", old_pid: process.pid, new_pid: newPid };
  };
  daemon.buildId = daemonBuildId();
  const stop = async (reason: "server.stop" | NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    console.log(`Handler daemon ${process.pid} stopping: ${reason}`);
    daemon.stopping = true;
    writeFileSync(stoppingPath, `${process.pid}\n`);
    daemon.pluginCode?.close();
    apiServer.close();
    clientServer.close();
    await store.saveNow(reason !== "server.stop");
    const terminating = [...daemon.terminals.values()].map((terminal) => terminal.terminate());
    await Promise.all([daemon.shutdown(), schedules.close(false)]);
    await Promise.all(terminating);
    stayAwake.release();
    pulls.close();
    made.close();
    searchIndex.close();
    holder.goodbye();
    removePidFile();
    rmSync(stoppingPath, { force: true });
    process.exit(0);
  };
  daemon.on("stop", () => void stop("server.stop"));
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  process.on("SIGHUP", () => daemon.noteHangup());
  console.log(`Handler daemon ${process.pid} listening on ${socketPath} (${steps.join(", ")})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
