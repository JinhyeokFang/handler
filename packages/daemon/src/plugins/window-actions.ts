import type { Daemon } from "../daemon.js";
import { ApiFailure } from "../state.js";
import { withoutNulls } from "./context.js";
import type { PluginRuntime } from "./runtime.js";
import type { InstalledPluginInfo, PluginCommandLogInfo, PluginInvocationContext, PluginManifestAction } from "./types.js";

const TAKEN_WITHIN_MS = 3000;

export interface ActionReport {
  logId: string;
  status: "running" | "succeeded" | "failed";
  error: string | null;
}

interface Asked {
  log: PluginCommandLogInfo;
  told(report: ActionReport): void;
}

export class WindowActions {
  private readonly asked = new Map<string, Asked>();

  constructor(
    private readonly daemon: Daemon,
    private readonly runtime: PluginRuntime,
    private readonly takenWithin = TAKEN_WITHIN_MS,
  ) {}

  async start(plugin: InstalledPluginInfo, action: PluginManifestAction, context: PluginInvocationContext): Promise<PluginCommandLogInfo> {
    const id = `${plugin.plugin_id}.${action.id}`;
    const log = this.runtime.startLog({ plugin, command: [], context, actionId: action.id });
    await new Promise<void>((resolve, reject) => {
      const refuse = (error: string) => {
        this.end(log, error);
        reject(new ApiFailure("plugin_action_needs_app", error));
      };
      const timer = setTimeout(() => refuse(`action '${id}' runs only in the Handler window, and no window answered`), this.takenWithin);
      this.asked.set(log.log_id, {
        log,
        told: ({ status, error }) => {
          clearTimeout(timer);
          if (status === "failed") return refuse(error ?? `action '${id}' failed`);
          if (status === "succeeded") this.end(log, null);
          resolve();
        },
      });
      this.daemon.publish("plugin_action_requested", { log_id: log.log_id, action_id: id, context: withoutNulls(context) }, "window");
    });
    return withoutNulls(log);
  }

  report(report: ActionReport): void {
    this.asked.get(report.logId)?.told(report);
  }

  private end(log: PluginCommandLogInfo, error: string | null): void {
    this.asked.delete(log.log_id);
    Object.assign(log, { status: error === null ? "succeeded" : "failed", finished_unix_ms: Date.now(), error });
  }
}
