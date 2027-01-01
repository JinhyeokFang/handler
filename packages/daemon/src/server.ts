import { connect, createServer, type Server, type Socket } from "node:net";
import { AGENT_UI_METHODS, MCP_METHODS, readLines, type EventEnvelope, type Request, type Response, recordError, socketToReach } from "@handler/shared";
import { openAttach } from "./attach.js";
import type { Daemon, EventAudience } from "./daemon.js";
import { createSubscriber, SUBSCRIPTION_POLL_MS } from "./methods/events.js";
import { listenAt } from "./listen.js";
import { Outbox, PaneFeed } from "./outbox.js";
import { isAppWindow } from "./plugins/app-window.js";
import { callingPlugin, OPENS_PANES } from "./plugins/caller.js";
import { checkRequest } from "./request-check.js";
import { removeClientImages } from "./methods/server.js";
import { PaneSizes } from "./pane-sizes.js";
import type { Proving } from "./window-passes.js";
import { ApiFailure } from "./state.js";

function parseRequest(line: string): Request | { id: string; error: string } {
  try {
    const value = JSON.parse(line) as Partial<Request>;
    if (typeof value.id !== "string" || typeof value.method !== "string") {
      return { id: typeof value.id === "string" ? value.id : "", error: `invalid request: missing field \`${typeof value.id !== "string" ? "id" : "method"}\`` };
    }
    if (value.params === undefined) return { id: value.id, error: "invalid request: missing field `params`" };
    return { id: value.id, method: value.method, params: (value.params ?? {}) as Record<string, unknown> };
  } catch (err) {
    return { id: "", error: `invalid request: ${(err as Error).message}` };
  }
}

async function run(daemon: Daemon, request: Request, clientId: string | null, gone?: () => boolean, fromApp?: () => Promise<boolean>): Promise<Response> {
  try {
    if (clientId === null) checkRequest(request.method, request.params);
    return { id: request.id, result: await daemon.dispatch(request.method, request.params, { clientId, gone, requestId: request.id, fromApp }) };
  } catch (err) {
    if (err instanceof ApiFailure) return { id: request.id, error: { code: err.code, message: err.message } };
    recordError(`api:${request.method}`, err, typeof request.params?.pane_id === "string" ? request.params.pane_id : null);
    return { id: request.id, error: { code: "internal_error", message: (err as Error).message } };
  }
}

async function runFromSocket(daemon: Daemon, socket: Socket, request: Request): Promise<Response> {
  const answer = () => run(daemon, request, null, () => socket.destroyed);
  if (!OPENS_PANES.has(request.method) || !daemon.herdrPlugins?.any()) return answer();
  const pluginId = await callingPlugin(socket);
  const response = await daemon.openingForHerdrPlugin.run(pluginId !== null && daemon.herdrPlugins.has(pluginId), answer);
  socket.resume();
  return response;
}

export function isSocketLive(path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const probe = connect(path);
    probe.once("connect", () => {
      probe.end();
      resolve(true);
    });
    probe.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ECONNREFUSED" || err.code === "ENOENT") resolve(false);
      else reject(new Error(`cannot tell whether a Handler daemon owns ${path}: ${err.message}`));
    });
  });
}

async function listen(server: Server, path: string): Promise<void> {
  if (await isSocketLive(socketToReach(path))) throw new Error(`Handler daemon is already running (socket busy at ${path})`);
  await listenAt(server, path);
}

export async function startApiServer(daemon: Daemon, path: string): Promise<Server> {
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    const outbox = new Outbox(socket);
    let handled = false;
    let more: ((line: string) => void) | null = null;
    readLines(socket, "api connection", (line) => {
      if (more) return more(line);
      if (handled) return;
      handled = true;
      const request = parseRequest(line);
      if ("error" in request) {
        outbox.send({ id: request.id, error: { code: "invalid_request", message: request.error } });
        socket.end();
        return;
      }
      if (request.method === "events.subscribe") {
        subscribe(daemon, socket, outbox, request);
        return;
      }
      if (request.method === "terminal.attach") {
        more = openAttach(daemon, socket, outbox, request);
        return;
      }
      if (request.method === "server.ssh_agent.register") {
        registerSshAgent(daemon, socket, outbox, request);
        return;
      }
      if (!takesNoTurn(daemon, request.method)) {
        daemon.answering += 1;
        socket.once("close", () => (daemon.answering -= 1));
      }
      void runFromSocket(daemon, socket, request).then((response) => {
        outbox.send(response);
        socket.end();
      });
    });
  });
  await listen(server, path);
  return server;
}

function registerSshAgent(daemon: Daemon, socket: Socket, outbox: Outbox, request: Request): void {
  const path = request.params.socket_path;
  const registry = daemon.sshAgents;
  if (typeof path !== "string") {
    outbox.send({ id: request.id, error: { code: "invalid_request", message: "invalid request: missing field `socket_path`" } });
    socket.end();
    return;
  }
  if (!registry) {
    outbox.send({ id: request.id, error: { code: "ssh_agent_unavailable", message: "SSH agent registration is unavailable" } });
    socket.end();
    return;
  }
  registry.register(path).then(
    (release) => {
      socket.on("close", () => void release());
      outbox.send({ id: request.id, result: { type: "ok" } });
    },
    (err: Error & { code?: string }) => {
      outbox.send({ id: request.id, error: { code: err.code === "invalid_ssh_agent" ? "invalid_ssh_agent" : "ssh_agent_unavailable", message: err.message } });
      socket.end();
    },
  );
}

function subscribe(daemon: Daemon, socket: Socket, outbox: Outbox, request: Request): void {
  void createSubscriber(daemon, request.params).then(
    ({ subscriber, initial }) => {
      if (socket.destroyed) {
        subscriber.close();
        return;
      }
      const onEvent = (event: EventEnvelope, audience?: EventAudience) => {
        if (audience === "window") return;
        for (const out of subscriber.onEvent(event)) outbox.send(out);
      };
      const onOutput = (paneId: string, data: string) => {
        for (const out of subscriber.onOutput(paneId, data)) outbox.send(out);
      };
      let polling = false;
      const timer = setInterval(() => {
        if (polling) return;
        polling = true;
        void subscriber.poll().then((events) => {
          polling = false;
          for (const out of events) outbox.send(out);
        });
      }, SUBSCRIPTION_POLL_MS);
      daemon.on("event", onEvent);
      daemon.on("output", onOutput);
      socket.on("close", () => {
        clearInterval(timer);
        daemon.off("event", onEvent);
        daemon.off("output", onOutput);
        subscriber.close();
      });
      outbox.send({ id: request.id, result: { type: "subscription_started" } });
      for (const out of initial) outbox.send(out);
    },
    (err) => {
      const error = err instanceof ApiFailure ? { code: err.code, message: err.message } : { code: "internal_error", message: (err as Error).message };
      outbox.send({ id: request.id, error });
      socket.end();
    },
  );
}

let clientCounter = 0;

function handleClientNotification(daemon: Daemon, request: Request, clientId: string): boolean {
  const params = request.params;
  if (request.method === "pane.set_scroll") {
    const terminal = daemon.terminals.get(String(params.pane_id ?? ""));
    if (terminal) terminal.setScrollOffset(Number(params.offset_from_bottom ?? 0));
    return true;
  }
  if (request.method === "agent.ui.typing" && !daemon.hasMethod(request.method)) {
    daemon.publish("agent_typing", { pane_id: params.pane_id, typing: params.typing === true, client_id: clientId }, "api");
    return true;
  }
  if (request.method === "app.quitting") {
    daemon.publish("app_quitting", {}, "api");
    return true;
  }
  if (request.method === "client.ui_state.set") {
    daemon.state.setUiState(params);
    daemon.scheduleAutomaticSave();
    return true;
  }
  return false;
}

const MAIN_LANE = "main";
const UNORDERED = new Set<string>(["ext.conversation.search", "ext.fs.find", "ext.fs.search", "events.wait", "agent.wait", "agent.wait_children", "pane.wait_for_output"]);
const AGENT_IN_MAIN_LANE = new Set<string>([AGENT_UI_METHODS.open, AGENT_UI_METHODS.convert, AGENT_UI_METHODS.writeSettings, AGENT_UI_METHODS.writeFile]);
const AGENT_IN_PANE_LANE = new Set<string>([
  AGENT_UI_METHODS.send,
  AGENT_UI_METHODS.draft,
  AGENT_UI_METHODS.respond,
  AGENT_UI_METHODS.interrupt,
  AGENT_UI_METHODS.setModel,
  AGENT_UI_METHODS.setEffort,
  AGENT_UI_METHODS.setProfile,
  AGENT_UI_METHODS.setPermissionMode,
  AGENT_UI_METHODS.unqueue,
  AGENT_UI_METHODS.rewind,
  AGENT_UI_METHODS.attachImage,
  AGENT_UI_METHODS.limitResume,
  AGENT_UI_METHODS.resume,
  AGENT_UI_METHODS.close,
  AGENT_UI_METHODS.control,
  AGENT_UI_METHODS.trust,
  AGENT_UI_METHODS.todo,
  AGENT_UI_METHODS.addDir,
  AGENT_UI_METHODS.cd,
  AGENT_UI_METHODS.remote,
]);
const WORKTREE_CHANGES = new Set(["cleanup.run", "worktree.create", "worktree.open", "worktree.remove"]);
const OWN_LANE = new Set(["claude_sdk.install", "cleanup.plan", "pane.process_info", "plugin.pane.call", "schedule.log", "server.update_agent_manifests", "worktree.list"]);

function takesNoTurn(daemon: Daemon, method: string): boolean {
  return UNORDERED.has(method) || daemon.methodOptions.get(method)?.together === true;
}

function laneOf(daemon: Daemon, { method, params }: Request): string {
  const given = daemon.methodOptions.get(method);
  if (given) return (typeof given.lane === "function" ? given.lane(params) : given.lane) ?? method;
  if (method.startsWith("agent.ui.")) {
    if (AGENT_IN_MAIN_LANE.has(method)) return MAIN_LANE;
    return `${AGENT_IN_PANE_LANE.has(method) ? "agent.ui" : method} ${String(params.pane_id ?? "")}`;
  }
  if (method.startsWith("mcp.")) return [method === MCP_METHODS.list ? method : "mcp", params.pane_id, params.cwd, params.profile, params.name].map((part) => String(part ?? "")).join("\0");
  if (WORKTREE_CHANGES.has(method)) return "worktree";
  return method.startsWith("ext.") || OWN_LANE.has(method) ? method : MAIN_LANE;
}

export async function startClientServer(daemon: Daemon, path: string): Promise<Server> {
  let attachedClients = 0;
  const windows = new Map<string, Outbox>();
  const sizes = new PaneSizes(
    (paneId, { cols, rows }) => void run(daemon, { id: "", method: "pane.set_size", params: { pane_id: paneId, cols, rows } }, null),
    (clientId, paneId, size) => windows.get(clientId)?.send({ event: "pane_limit", data: { type: "pane_limit", pane_id: paneId, size } }),
  );
  daemon.windowSizes = sizes;
  daemon.on("event", (event) => {
    if (event.event === "pane_closed") sizes.forget(event.data.pane_id as string);
    if (attachedClients > 0 && event.event === "workspace_closed" && daemon.state.workspaces.length === 0) {
      setImmediate(() => {
        if (attachedClients > 0 && daemon.state.workspaces.length === 0) daemon.ensureDefaultWorkspace();
      });
    }
  });
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    const outbox = new Outbox(socket);
    const watched = new Map<string, number>();
    const feed = new PaneFeed(outbox, (paneId) => daemon.paneScreen(paneId, watched.get(paneId)));
    const clientId = `client-${++clientCounter}`;
    let attached = false;
    let guest = false;
    const guestSizes = new Set<string>();
    let steered = false;
    let proving: Proving | null = null;
    let proven = false;
    let app: Promise<boolean> | null = null;
    const prove = (request: Request): Response => {
      if (proving && request.params.proof !== undefined) {
        proven = daemon.windowPasses.proves(proving, request.params.proof);
        proving = null;
        if (proven) return { id: request.id, result: { type: "window_proven" } };
      } else {
        const begun = daemon.windowPasses.begin(request.params);
        proving = begun?.proving ?? null;
        if (begun) return { id: request.id, result: begun.answer };
      }
      return { id: request.id, error: { code: "unknown_window", message: "this connection is not from a window that Handler opened" } };
    };
    const fromApp = async () => {
      if (proven) return !steered;
      app ??= isAppWindow(socket).catch((err: Error) => {
        console.error(`window that sent a request: ${err.message}`);
        return false;
      });
      const found = await app;
      if (!found) app = null;
      return found && !steered;
    };
    const onEvent = (event: EventEnvelope, audience?: EventAudience) => {
      if (!attached || audience === "api") return;
      outbox.send(event);
      if (event.event === "pane_created" && !guest) void feed.sync((event.data.pane as { pane_id: string }).pane_id);
      if (event.event === "pane_closed") feed.drop(event.data.pane_id as string);
      if (event.event === "pane_cleared") feed.refresh(event.data.pane_id as string);
    };
    const onOutput = (paneId: string, data: string, revision: number) => feed.output(paneId, data, revision);
    daemon.on("event", onEvent);
    daemon.on("output", onOutput);
    socket.on("close", () => {
      daemon.off("event", onEvent);
      daemon.off("output", onOutput);
      removeClientImages(clientId);
      if (attached && !guest) attachedClients -= 1;
      daemon.attachedClients = attachedClients;
      windows.delete(clientId);
      for (const paneId of guestSizes) daemon.wantPaneSize(clientId, paneId, null);
      sizes.leave(clientId);
      daemon.emit("window_gone", clientId);
    });

    const attachGuest = async (request: Request) => {
      guest = true;
      attached = true;
      windows.set(clientId, outbox);
      daemon.emit("window_attached", clientId);
      await run(daemon, { id: "", method: "client.shown_panes.set", params: { pane_ids: [] } }, clientId);
      outbox.send({ id: request.id, result: { type: "client_attached", snapshot: daemon.snapshot(), tab_layouts: daemon.tabLayouts(), ui_state: daemon.state.uiState(), clients: daemon.attachedClients, pane_sizes: daemon.paneSizes(), stamp: daemon.stateStamp(), redraws: true } });
    };

    const attach = async (request: Request) => {
      if (!attached && request.params.guest === true) return attachGuest(request);
      if (!attached) attachedClients += 1;
      attached = true;
      windows.set(clientId, outbox);
      void fromApp();
      daemon.attachedClients = attachedClients;
      daemon.emit("window_attached", clientId);
      if (daemon.state.workspaces.length === 0) daemon.ensureDefaultWorkspace();
      const workspace = daemon.state.focusedWorkspace();
      const shownTab = workspace ? daemon.state.activeTab(workspace).id : null;
      const shown = (paneId: string) => daemon.state.panes.get(paneId)?.tabId === shownTab;
      const sync = async (paneIds: string[]) => {
        for (const paneId of paneIds) {
          await outbox.ready();
          if (outbox.closed) return;
          if (daemon.terminals.has(paneId)) await feed.sync(paneId);
        }
      };
      await sync([...daemon.terminals.keys()].filter(shown));
      outbox.send({ id: request.id, result: { type: "client_attached", snapshot: daemon.snapshot(), tab_layouts: daemon.tabLayouts(), ui_state: daemon.state.uiState(), clients: daemon.attachedClients, redraws: true } });
      void sync([...daemon.terminals.keys()].filter((paneId) => !shown(paneId)));
    };
    const lanes = new Map<string, Request[]>();
    const drain = async (lane: string, waiting: Request[]) => {
      for (let request = waiting.shift(); request; request = waiting.shift()) {
        if (request.method === "client.attach") await attach(request);
        else outbox.send(await run(daemon, request, clientId, undefined, fromApp));
      }
      lanes.delete(lane);
    };
    readLines(socket, "window connection", (line) => {
      const request = parseRequest(line);
      if ("error" in request) {
        outbox.send({ id: request.id, error: { code: "invalid_request", message: request.error } });
        return;
      }
      if (handleClientNotification(daemon, request, clientId)) {
        outbox.send({ id: request.id, result: { type: "ok" } });
        if (request.method === "client.ui_state.set") for (const [other, each] of windows) if (other !== clientId) each.send({ event: "ui_state_changed", data: { type: "ui_state_changed" } });
        return;
      }
      if (request.method === "client.prove") {
        outbox.send(prove(request));
        return;
      }
      if (request.method === "client.steered") {
        steered = true;
        return;
      }
      if (request.method === "pane.watch") {
        const paneId = String(request.params.pane_id ?? "");
        const off = request.params.on === false;
        if (!guest || (!off && !daemon.terminals.has(paneId))) {
          outbox.send({ id: request.id, error: { code: "pane_not_found", message: `pane ${paneId} not found` } });
          return;
        }
        if (off) {
          feed.drop(paneId);
          watched.delete(paneId);
        } else {
          watched.set(paneId, Math.max(0, Math.floor(Number(request.params.history) || 0)));
          void feed.sync(paneId);
        }
        outbox.send({ id: request.id, result: { type: "ok" } });
        return;
      }
      if (request.method === "pane.redraw") {
        const paneId = String(request.params.pane_id ?? "");
        outbox.send(feed.refresh(paneId) ? { id: request.id, result: { type: "ok" } } : { id: request.id, error: { code: "pane_not_found", message: `pane ${paneId} not found` } });
        return;
      }
      if (request.method === "pane.set_size") {
        const { cell_width: width, cell_height: height } = request.params;
        if (typeof width === "number" && typeof height === "number") daemon.setCellPixels({ width, height });
        const paneId = String(request.params.pane_id ?? "");
        const size = { cols: Number(request.params.cols), rows: Number(request.params.rows) };
        if (guest) {
          const wants = size.cols > 0 && size.rows > 0;
          if (!wants && !guestSizes.has(paneId)) return;
          if (wants) guestSizes.add(paneId);
          else guestSizes.delete(paneId);
          daemon.wantPaneSize(clientId, paneId, wants ? size : null);
          return;
        }
        sizes.want(clientId, paneId, size);
        return;
      }
      if (request.method === "pane.write") {
        void run(daemon, request, clientId);
        return;
      }
      if (takesNoTurn(daemon, request.method) || (request.method.startsWith("ext.") && !daemon.hasMethod(request.method))) {
        void run(daemon, request, clientId, () => socket.destroyed, fromApp).then((response) => outbox.send(response));
        return;
      }
      const lane = laneOf(daemon, request);
      const waiting = lanes.get(lane);
      if (waiting) {
        waiting.push(request);
        return;
      }
      const started = [request];
      lanes.set(lane, started);
      void drain(lane, started);
    });
  });
  await listen(server, path);
  return server;
}
