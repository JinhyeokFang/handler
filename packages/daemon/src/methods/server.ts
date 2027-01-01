import { closeSync, mkdirSync, openSync, readdirSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { HANDLER_VERSION, HERDR_VERSION, PROTOCOL_VERSION, keyDiagnostics, language, loadConfig, recentErrors, recentNotifications, recordNotification } from "@handler/shared";
import type { Daemon } from "../daemon.js";
import { options, setOptions } from "../options.js";
import { ApiFailure } from "../state.js";
import { terminalConfigFrom } from "../terminal-config.js";
import { optEnum, optStr, reqStr, requireTab } from "./params.js";

const NOTIFICATION_RATE_LIMIT_MS = 1_000;
const MAX_CLIPBOARD_IMAGE_BYTES = 16 * 1024 * 1024;
const STAGED_IMAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const IMAGE_EXTENSIONS: Record<string, string> = { png: "png", jpg: "jpg", jpeg: "jpg", gif: "gif", webp: "webp", bmp: "bmp" };
const stagedImages = new Map<string, string[]>();

function stagingDir(): string {
  const dir = join(tmpdir(), `handler-clipboard-images-${process.getuid?.() ?? process.pid}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const now = Date.now();
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    try {
      if (now - statSync(path).mtimeMs > STAGED_IMAGE_MAX_AGE_MS) rmSync(path, { force: true });
    } catch {
      continue;
    }
  }
  return dir;
}

function stageImage(clientId: string, extension: string, data: Buffer): string {
  const ext = IMAGE_EXTENSIONS[extension.toLowerCase()] ?? "png";
  const dir = stagingDir();
  const unique = `${Date.now()}${String(process.hrtime.bigint() % 1000000n)}`;
  for (let attempt = 0; attempt < 100; attempt++) {
    const path = join(dir, `${clientId}-clipboard-${unique}-${attempt}.${ext}`);
    let fd: number;
    try {
      fd = openSync(path, "wx", 0o600);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw err;
    }
    try {
      writeSync(fd, data);
    } finally {
      closeSync(fd);
    }
    return path;
  }
  throw new ApiFailure("clipboard_image_failed", "failed to allocate unique clipboard image staging path");
}

const pendingShots = new Map<string, (result: { path: string | null; error: string | null }) => void>();

export function removeClientImages(clientId: string): void {
  for (const path of stagedImages.get(clientId) ?? []) rmSync(path, { force: true });
  stagedImages.delete(clientId);
}
const POSITIONS = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"] as const;
const SOUNDS = ["none", "done", "request"] as const;

export function sanitizeNotificationText(value: string, maxChars: number): string | null {
  let out = "";
  let previousSpace = false;
  for (const raw of value) {
    let ch: string | null = raw === "\n" || raw === "\r" || raw === "\t" ? " " : /\p{Cc}/u.test(raw) ? null : raw;
    if (ch === null) continue;
    if (/\s/u.test(ch)) {
      if (previousSpace) continue;
      previousSpace = true;
      ch = " ";
    } else previousSpace = false;
    out += ch;
    if ([...out].length >= maxChars) break;
  }
  const trimmed = out.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function registerServerMethods(daemon: Daemon): void {
  let lastNotificationAt = 0;
  let surfaceRevision = 0;
  const windowCommands = new Map<string | null, Set<string>>();
  daemon.on("window_gone", (clientId) => windowCommands.delete(clientId));

  daemon.registerMethods({
    ping: () => ({
      type: "pong",
      version: HERDR_VERSION,
      handler_version: HANDLER_VERSION,
      protocol: PROTOCOL_VERSION,
      build: daemon.buildId,
      capabilities: { live_handoff: daemon.liveHandoff !== null, detached_server_daemon: true, endpoint_protocol_generation: 1, surface_interest: false, health_check: true, ssh_agent_registration: true },
    }),

    "server.stop": async () => {
      await daemon.saveNow();
      setImmediate(() => daemon.emit("stop"));
      return { type: "ok" };
    },

    "server.live_handoff": async (params) => {
      if (!daemon.liveHandoff) throw new ApiFailure("unsupported_in_app_mode", "live handoff is not available in this daemon");
      return await daemon.liveHandoff(params);
    },

    "server.ssh_agent.register": () => {
      throw new ApiFailure("connection_local_only", "SSH agent registration requires a persistent local JSON API connection");
    },

    "server.config": () => ({ type: "server_config", config: options(), language: language() }),

    "server.reload_config": () => {
      let status: "applied" | "partial" | "failed" = "applied";
      let diagnostics: string[] = [];
      try {
        const loaded = loadConfig(options());
        diagnostics = [...loaded.diagnostics, ...keyDiagnostics(loaded.config)];
        setOptions(loaded.config);
        daemon.terminalConfig = terminalConfigFrom(loaded.config);
        daemon.newAgentPermissionMode = loaded.config.session.new_agent_permission_mode;
        daemon.remoteControl = loaded.config.session.remote_control;
        if (daemon.todoTools !== loaded.config.session.todo_tools) {
          daemon.todoTools = loaded.config.session.todo_tools;
          daemon.agentPanes?.applyTodoTools();
        }
        if (diagnostics.some((line) => line.endsWith("; keeping current config"))) status = "failed";
        else if (diagnostics.length > 0) status = "partial";
      } catch (err) {
        status = "failed";
        diagnostics = [(err as Error).message];
      }
      daemon.publish("config_reloaded", { status, diagnostics });
      return { type: "config_reload", status, diagnostics };
    },

    "session.snapshot": () => ({ type: "session_snapshot", snapshot: daemon.snapshot() }),

    "client.state": () => ({ type: "client_state", snapshot: daemon.snapshot(), tab_layouts: daemon.tabLayouts(), ui_state: daemon.state.uiState(), clients: daemon.attachedClients, pane_sizes: daemon.paneSizes(), stamp: daemon.stateStamp() }),

    "tab.set_area": (params) => {
      requireTab(daemon, reqStr(params, "tab_id"));
      daemon.setTerminalArea({ x: 0, y: 0, width: Number(params.width), height: Number(params.height) });
      return { type: "ok" };
    },

    "notification.show": (params) => {
      const title = sanitizeNotificationText(reqStr(params, "title"), 80);
      if (title === null) throw new ApiFailure("invalid_params", "notification title is empty");
      const bodyRaw = optStr(params, "body");
      const body = bodyRaw === null ? null : sanitizeNotificationText(bodyRaw, 240);
      const position = params.position === undefined || params.position === null ? null : optEnum(params, "position", POSITIONS, "top-right");
      const sound = optEnum(params, "sound", SOUNDS, "none");
      let delivery = "off";
      try {
        delivery = loadConfig().config.ui.toast.delivery;
      } catch {
        delivery = "off";
      }
      let reason: "shown" | "disabled" | "rate_limited" | "no_foreground_client" | "busy";
      const now = Date.now();
      if (delivery === "off") reason = "disabled";
      else if (daemon.attachedClients === 0) reason = "no_foreground_client";
      else if (now - lastNotificationAt < NOTIFICATION_RATE_LIMIT_MS) reason = "rate_limited";
      else {
        lastNotificationAt = now;
        reason = "shown";
        daemon.publish("notification", { title, body, position, sound, pane_id: null, delivery });
      }
      recordNotification("daemon", title, body, reason === "shown" ? "published" : "skipped", reason === "shown" ? null : reason);
      return { type: "notification_show", shown: reason === "shown", reason };
    },

    "app.open_window": (params) => daemon.windowPasses.open(params),

    "app.shot": async (params) => {
      const path = reqStr(params, "path");
      if (!isAbsolute(path) || !path.endsWith(".png")) throw new ApiFailure("invalid_params", "screenshot path must be absolute and end in .png");
      if (daemon.attachedClients === 0) throw new ApiFailure("no_window", "no Handler window is open");
      const requestId = `shot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const saved = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingShots.delete(requestId);
          reject(new ApiFailure("shot_timeout", "the window did not save a screenshot within 10s"));
        }, 10_000);
        pendingShots.set(requestId, (result) => {
          clearTimeout(timer);
          pendingShots.delete(requestId);
          if (result.error) reject(new ApiFailure("shot_failed", result.error));
          else resolve(result.path ?? path);
        });
        daemon.publish("app_shot_requested", { request_id: requestId, path });
      });
      return { type: "app_shot", path: saved };
    },

    "client.shot_result": (params) => {
      pendingShots.get(reqStr(params, "request_id"))?.({ path: optStr(params, "path"), error: optStr(params, "error") });
      return { type: "ok" };
    },

    "server.errors": (params) => ({ type: "error_log", errors: recentErrors(Math.min(1000, Math.max(1, Number(params.limit ?? 200)))) }),

    "notification.log": (params) => ({ type: "notification_log", records: recentNotifications(Math.min(1000, Math.max(1, Number(params.limit ?? 100)))) }),

    "product_announcement.dismiss": () => {
      throw new ApiFailure("stale_announcement", "the product announcement is no longer current");
    },

    "release_notes.dismiss": () => {
      throw new ApiFailure("stale_release_notes", "the release notes are no longer current");
    },

    "command.invoke": (params) => {
      const commandId = reqStr(params, "command_id");
      if (daemon.attachedClients === 0 || ![...windowCommands.values()].at(-1)?.has(commandId)) throw new ApiFailure("command_not_found", "custom command manifest is stale; reload configuration");
      daemon.publish("command_invoked", {
        command_id: commandId,
        pane_id: optStr(params, "pane_id"),
        tab_id: optStr(params, "tab_id"),
        workspace_id: optStr(params, "workspace_id"),
        selection: params.selection ?? null,
      });
      return { type: "ok" };
    },

    "client.paste_image": (params, context) => {
      const paneId = reqStr(params, "pane_id");
      const terminal = daemon.terminals.get(paneId);
      if (!terminal) throw new ApiFailure("pane_not_found", `pane ${paneId} not found`);
      const data = Buffer.from(reqStr(params, "data"), "base64");
      if (data.length === 0 || data.length > MAX_CLIPBOARD_IMAGE_BYTES) throw new ApiFailure("invalid_clipboard_image", "clipboard image is empty or larger than 16MB");
      const clientId = context.clientId ?? "api";
      const path = stageImage(clientId, optStr(params, "extension") ?? "png", data);
      if (context.clientId) stagedImages.set(context.clientId, [...(stagedImages.get(context.clientId) ?? []), path]);
      terminal.write(terminal.pasteText(path));
      return { type: "image_pasted", path };
    },

    "client.commands.set": (params, { clientId }) => {
      const ids = Array.isArray(params.command_ids) ? params.command_ids.filter((id): id is string => typeof id === "string") : [];
      windowCommands.delete(clientId);
      windowCommands.set(clientId, new Set(ids));
      return { type: "ok" };
    },

    "client.window_title.set": (params) => {
      const title = reqStr(params, "title");
      if (daemon.attachedClients === 0) return { type: "client_window_title", changed: false, reason: "no_foreground_client" };
      daemon.publish("window_title", { title });
      return { type: "client_window_title", changed: true, reason: "set" };
    },

    "client.window_title.clear": () => {
      if (daemon.attachedClients === 0) return { type: "client_window_title", changed: false, reason: "no_foreground_client" };
      daemon.publish("window_title", { title: null });
      return { type: "client_window_title", changed: true, reason: "cleared" };
    },

    "client_shell.surface.set": (params) => {
      const active = params.active === true;
      surfaceRevision += 1;
      return { type: "client_shell_surface_set", active, projection_revision: surfaceRevision };
    },
  });
}
