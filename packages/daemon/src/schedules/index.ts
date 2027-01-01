import { tr } from "@handler/shared/i18n";
import { describeScheduleWhen, dropEnv, schedulesDir, type Schedule, type ScheduleInput, type ScheduleRun } from "@handler/shared";
import type { Daemon } from "../daemon.js";
import { optNum, optStr, reqStr } from "../methods/params.js";
import { ApiFailure } from "../state.js";
import { paneEnvironment } from "../terminal.js";
import { ScheduleRunner } from "./runner.js";
import { scheduledProgram } from "./program.js";

const LISTED_RUNS = 20;
const ALERT_RETRY_MS = 5_000;
const ALERT_MAX_AGE_MS = 24 * 60 * 60_000;

interface Alert {
  title: string;
  body: string;
  at: number;
}

function failureText(schedule: Schedule, run: ScheduleRun): string {
  if (run.status === "timeout") return tr("schedules.stopped_after_running_longer_than_minute", { timeoutMinutes: schedule.timeout_minutes });
  return tr("schedules.exit_code", { exitCode: run.exit_code ?? tr("schedules.none"), when: describeScheduleWhen(schedule.when) });
}

export function startSchedules(daemon: Daemon): ScheduleRunner {
  let alerts: Alert[] = [];
  let timer: NodeJS.Timeout | null = null;

  const deliver = async (): Promise<void> => {
    timer = null;
    alerts = alerts.filter((alert) => Date.now() - alert.at < ALERT_MAX_AGE_MS);
    if (alerts.length > 0 && daemon.attachedClients > 0) {
      const [alert] = alerts;
      const result = await daemon.dispatch("notification.show", { title: alert!.title, body: alert!.body, sound: "request" }, { clientId: null });
      if (result.reason !== "rate_limited" && result.reason !== "no_foreground_client") alerts = alerts.filter((entry) => entry !== alert);
    }
    if (alerts.length > 0) schedule();
  };
  const schedule = (delayMs = ALERT_RETRY_MS): void => {
    if (timer) return;
    timer = setTimeout(() => void deliver().catch((err: Error) => console.error(`schedule alert: ${err.message}`)), delayMs);
    timer.unref();
  };

  const runner = new ScheduleRunner({
    dir: schedulesDir(),
    program: (command, exitPath) => scheduledProgram(daemon.terminalConfig.defaultShell.trim() || process.env.SHELL || "/bin/sh", command, exitPath),
    env: () => {
      const env = paneEnvironment(process.env, { workspaceId: "", tabId: "", paneId: null, socketPath: daemon.options.socketPath, binPath: daemon.options.binPath });
      for (const name of ["ENV", "WORKSPACE_ID", "TAB_ID"]) dropEnv(env, name);
      for (const key of ["TERM", "COLORTERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION"]) delete env[key];
      return env;
    },
    changed: () => daemon.publish("schedules_updated", {}),
    failed: (failedSchedule, run) => {
      alerts.push({ title: tr("schedules.schedule_failed", { name: failedSchedule.name }), body: failureText(failedSchedule, run), at: Date.now() });
      schedule(0);
    },
  });

  daemon.registerMethods({
    "schedule.list": () => ({ type: "schedule_list", schedules: runner.list(), runs: runner.runsOf(null, LISTED_RUNS) }),
    "schedule.runs": (params) => ({ type: "schedule_runs", runs: runner.runsOf(reqStr(params, "schedule_id"), optNum(params, "limit") ?? 100) }),
    "schedule.save": (params) => {
      const input = params.schedule;
      if (typeof input !== "object" || input === null || Array.isArray(input)) throw new ApiFailure("invalid_params", "missing schedule");
      return { type: "schedule_saved", schedule: runner.save(input as ScheduleInput) };
    },
    "schedule.delete": async (params) => {
      const id = reqStr(params, "schedule_id");
      await runner.remove(id);
      return { type: "schedule_deleted", schedule_id: id };
    },
    "schedule.run": (params) => ({ type: "schedule_started", run: runner.run(reqStr(params, "schedule_id")) }),
    "schedule.stop": async (params) => {
      const id = reqStr(params, "schedule_id");
      return { type: "schedule_stopped", schedule_id: id, stopped: await runner.stopRun(id) };
    },
    "schedule.log": (params) => {
      const runId = optStr(params, "run_id") ?? "";
      return { type: "schedule_log", run_id: runId, ...runner.log(runId) };
    },
  });
  runner.start();
  return runner;
}
