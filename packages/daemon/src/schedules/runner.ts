import { tr } from "@handler/shared/i18n";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { os, setEnv, nextScheduleRun, parseScheduleTimes, type Schedule, type ScheduleInfo, type ScheduleInput, type ScheduleRun, type ScheduleRunStatus, type ScheduleWhen } from "@handler/shared";
import { processTable } from "../os.js";
import { ApiFailure } from "../state.js";
import { outliving } from "../windows/hidden.js";
import type { ScheduledProgram } from "./program.js";

const TICK_MS = 30_000;
const FIRST_TICK_MS = 5_000;
const POLL_MS = 1_000;
const KILL_AFTER_MS = 10_000;
const CLOSE_WAIT_MS = 3_000;
const KEEP_RUNS = 100;
const LOG_LIMIT_BYTES = 300_000;
const TAIL_BYTES = 4_000;
const TAIL_LINES = 12;
const MAX_MINUTES = 525_600;
const MAX_TIMER_MS = 2 ** 31 - 1;

type Ending = "stopped" | "timeout" | "interrupted";

interface LiveRun {
  pid: number;
  ending: Ending | null;
  timers: NodeJS.Timeout[];
}

export interface ScheduleRunnerOptions {
  dir: string;
  program: (command: string, exitPath: string) => ScheduledProgram;
  env: () => NodeJS.ProcessEnv;
  changed: () => void;
  failed: (schedule: Schedule, run: ScheduleRun) => void;
}

function readJson<T>(path: string, fallback: T): T {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw err;
  }
  try {
    return JSON.parse(text) as T;
  } catch (err) {
    renameSync(path, `${path}.broken-${Date.now()}`);
    console.error(`schedules: ${path} is not valid JSON and was set aside: ${(err as Error).message}`);
    return fallback;
  }
}

function writeJson(path: string, value: unknown): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 1), { mode: 0o600 });
  renameSync(temp, path);
}

function readTail(path: string, bytes: number): { text: string; truncated: boolean } {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return { text: "", truncated: false };
  }
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString("utf8", 0, read);
    return size > length ? { text: text.slice(text.indexOf("\n") + 1), truncated: true } : { text, truncated: false };
  } finally {
    closeSync(fd);
  }
}

function commandLine(pid: number): string {
  if (processTable) return processTable.commandLine(pid);
  try {
    return execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  } catch {
    return "";
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function invalid(message: string): ApiFailure {
  return new ApiFailure("invalid_schedule", message);
}

function checkedWhen(when: ScheduleWhen | undefined): ScheduleWhen {
  if (when?.kind === "every") {
    if (!Number.isInteger(when.minutes) || when.minutes < 1 || when.minutes > MAX_MINUTES) throw invalid(tr("schedules.the_interval_must_be_at_least"));
    return { kind: "every", minutes: when.minutes };
  }
  if (when?.kind === "daily") {
    const times = parseScheduleTimes(Array.isArray(when.times) ? when.times.join(",") : "");
    const days = [...new Set(Array.isArray(when.days) ? when.days : [])].filter((day) => Number.isInteger(day) && day >= 0 && day <= 6).sort();
    if (times.length === 0 || days.length === 0) throw invalid(tr("schedules.choose_at_least_one_time_and"));
    return { kind: "daily", times, days };
  }
  throw invalid(tr("schedules.choose_when_to_run_it"));
}

export class ScheduleRunner {
  private schedules: Schedule[] = [];
  private runs: ScheduleRun[] = [];
  private readonly live = new Map<string, LiveRun>();
  private readonly timers: NodeJS.Timeout[] = [];
  private closed = false;

  constructor(private readonly options: ScheduleRunnerOptions) {}

  start(): void {
    mkdirSync(this.options.dir, { recursive: true, mode: 0o700 });
    this.schedules = readJson<Schedule[]>(this.schedulesPath, []);
    this.runs = readJson<ScheduleRun[]>(this.runsPath, []);
    for (const run of this.runs.filter((entry) => entry.status === "running")) this.adopt(run);
    this.timers.push(setTimeout(() => this.tick(), FIRST_TICK_MS), setInterval(() => this.tick(), TICK_MS));
    for (const timer of this.timers) timer.unref();
  }

  list(): ScheduleInfo[] {
    const running = new Set(this.runs.filter((run) => run.status === "running").map((run) => run.schedule_id));
    return this.schedules.map((schedule) => ({ ...schedule, next: nextScheduleRun(schedule)?.toISOString() ?? null, running: running.has(schedule.id) }));
  }

  runsOf(scheduleId: string | null, limit: number): ScheduleRun[] {
    const count = new Map<string, number>();
    return this.runs.filter((run) => {
      if (scheduleId !== null && run.schedule_id !== scheduleId) return false;
      const seen = (count.get(run.schedule_id) ?? 0) + 1;
      count.set(run.schedule_id, seen);
      return seen <= limit;
    });
  }

  save(input: ScheduleInput): ScheduleInfo {
    const old = input.id === undefined ? null : this.schedule(input.id);
    const merged = { cwd: "", enabled: true, timeout_minutes: 60, notify_on_fail: true, catch_up: true, ...old, ...input };
    const name = String(merged.name ?? "").trim();
    const command = String(merged.command ?? "").trim();
    if (!name) throw invalid(tr("schedules.enter_a_name"));
    if (!command) throw invalid(tr("schedules.enter_a_command_to_run"));
    const cwd = String(merged.cwd).trim().replace(/^~(?=\/|$)/, homedir()) || homedir();
    if (!isDirectory(cwd)) throw invalid(tr("schedules.the_folder_doesnt_exist", { cwd }));
    const when = checkedWhen(merged.when);
    const timeout = Number(merged.timeout_minutes);
    if (!Number.isFinite(timeout) || timeout < 0) throw invalid(tr("schedules.the_time_limit_must_be_0"));
    const now = new Date().toISOString();
    const enabled = merged.enabled === true;
    const restart = !old || JSON.stringify(old.when) !== JSON.stringify(when) || (!old.enabled && enabled);
    const next: Schedule = {
      id: old?.id ?? randomUUID().slice(0, 8),
      name,
      command,
      cwd,
      when,
      enabled,
      timeout_minutes: timeout,
      notify_on_fail: merged.notify_on_fail === true,
      catch_up: merged.catch_up === true,
      created_at: old?.created_at ?? now,
      last_due: restart ? now : old.last_due,
    };
    this.schedules = old ? this.schedules.map((schedule) => (schedule.id === old.id ? next : schedule)) : [...this.schedules, next];
    this.saveSchedules();
    this.options.changed();
    return this.list().find((schedule) => schedule.id === next.id)!;
  }

  async remove(id: string): Promise<void> {
    this.schedule(id);
    const stopping = this.runs.filter((run) => run.schedule_id === id && run.status === "running").map((run) => this.end(run.id, "stopped", CLOSE_WAIT_MS));
    this.schedules = this.schedules.filter((schedule) => schedule.id !== id);
    this.saveSchedules();
    await Promise.all(stopping);
    this.runs = this.runs.filter((run) => run.schedule_id !== id);
    this.saveRuns();
    rmSync(join(this.options.dir, "logs", id), { recursive: true, force: true });
    this.options.changed();
  }

  run(id: string, trigger: ScheduleRun["trigger"] = "manual"): ScheduleRun {
    const schedule = this.schedule(id);
    if (this.runs.some((run) => run.schedule_id === id && run.status === "running")) throw new ApiFailure("schedule_running", tr("schedules.its_already_running"));
    const started = new Date();
    const runId = `${started.toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 4)}`;
    const run: ScheduleRun = { id: runId, schedule_id: id, trigger, started_at: started.toISOString(), ended_at: null, status: "running", exit_code: null, pid: null, tail: "" };
    mkdirSync(join(this.options.dir, "logs", id), { recursive: true, mode: 0o700 });
    const log = openSync(this.logPath(run), "a", 0o600);
    const env = this.options.env();
    setEnv(env, "SCHEDULE", schedule.name);
    const program = this.options.program(schedule.command, this.exitPath(run));
    const child = outliving(() => spawn(program.file, program.args, {
      cwd: schedule.cwd,
      detached: true,
      stdio: ["ignore", log, log],
      env: { ...env, ...program.env },
    }));
    closeSync(log);
    run.pid = child.pid ?? null;
    this.runs = [run, ...this.runs];
    this.saveRuns();
    if (child.pid !== undefined) this.watch(run, schedule, child.pid);
    child.once("error", (err) => {
      appendFileSync(this.logPath(run), tr("schedules.handler_couldnt_run", { message: err.message }));
      this.finish(run, null);
    });
    child.once("exit", (code) => this.finish(run, code));
    child.unref();
    this.options.changed();
    return run;
  }

  async stopRun(scheduleId: string): Promise<boolean> {
    this.schedule(scheduleId);
    const run = this.runs.find((entry) => entry.schedule_id === scheduleId && entry.status === "running");
    if (!run) return false;
    await this.end(run.id, "stopped", KILL_AFTER_MS);
    return true;
  }

  log(runId: string): { log: string; truncated: boolean } {
    const run = this.runs.find((entry) => entry.id === runId);
    if (!run) throw new ApiFailure("schedule_run_not_found", tr("schedules.theres_no_run_record"));
    const { text, truncated } = readTail(this.logPath(run), LOG_LIMIT_BYTES);
    return { log: text, truncated };
  }

  async close(handoff: boolean): Promise<void> {
    this.closed = true;
    for (const timer of this.timers) clearInterval(timer);
    if (handoff) {
      for (const live of this.live.values()) for (const timer of live.timers) clearInterval(timer);
      this.live.clear();
      return;
    }
    await Promise.all([...this.live.keys()].map((runId) => this.end(runId, "interrupted", CLOSE_WAIT_MS)));
  }

  tick(now: number = Date.now()): void {
    if (this.closed) return;
    const due: { id: string; trigger: ScheduleRun["trigger"] }[] = [];
    this.schedules = this.schedules.map((schedule) => {
      const at = nextScheduleRun(schedule)?.getTime();
      if (at === undefined || at > now) return schedule;
      const late = now - at > 2 * TICK_MS;
      if (!late || schedule.catch_up) due.push({ id: schedule.id, trigger: late ? "catch_up" : "schedule" });
      return { ...schedule, last_due: new Date(late ? now : at).toISOString() };
    });
    if (due.length > 0) this.saveSchedules();
    for (const { id, trigger } of due) {
      if (this.runs.some((run) => run.schedule_id === id && run.status === "running")) continue;
      try {
        this.run(id, trigger);
      } catch (err) {
        console.error(`schedule ${id} did not start: ${(err as Error).message}`);
      }
    }
  }

  private get schedulesPath(): string {
    return join(this.options.dir, "schedules.json");
  }

  private get runsPath(): string {
    return join(this.options.dir, "runs.json");
  }

  private logPath(run: ScheduleRun): string {
    return join(this.options.dir, "logs", run.schedule_id, `${run.id}.log`);
  }

  private exitPath(run: ScheduleRun): string {
    return join(this.options.dir, "logs", run.schedule_id, `${run.id}.exit`);
  }

  private schedule(id: string): Schedule {
    const found = this.schedules.find((schedule) => schedule.id === id);
    if (!found) throw new ApiFailure("schedule_not_found", tr("schedules.theres_no_such_schedule"));
    return found;
  }

  private saveSchedules(): void {
    writeJson(this.schedulesPath, this.schedules);
  }

  private saveRuns(): void {
    const kept = new Set(this.runsOf(null, KEEP_RUNS));
    for (const run of this.runs) if (!kept.has(run)) rmSync(this.logPath(run), { force: true });
    this.runs = this.runs.filter((run) => kept.has(run));
    writeJson(this.runsPath, this.runs);
  }

  private adopt(run: ScheduleRun): void {
    const code = this.exitCode(run);
    const schedule = this.schedules.find((entry) => entry.id === run.schedule_id);
    if (code === null && schedule && run.pid !== null && commandLine(run.pid).includes(run.id)) {
      this.watch(run, schedule, run.pid);
      const poll = setInterval(() => {
        if (!os.treeAlive(run.pid!) || this.exitCode(run) !== null) this.finish(run, null);
      }, POLL_MS);
      poll.unref();
      this.live.get(run.id)!.timers.push(poll);
      return;
    }
    this.record(run, code === null ? "interrupted" : code === 0 ? "success" : "failed", code);
  }

  private watch(run: ScheduleRun, schedule: Schedule, pid: number): void {
    const live: LiveRun = { pid, ending: null, timers: [] };
    this.live.set(run.id, live);
    if (schedule.timeout_minutes === 0) return;
    const left = Date.parse(run.started_at) + schedule.timeout_minutes * 60_000 - Date.now();
    const timer = setTimeout(() => void this.end(run.id, "timeout", KILL_AFTER_MS), Math.min(MAX_TIMER_MS, Math.max(0, left)));
    timer.unref();
    live.timers.push(timer);
  }

  private async end(runId: string, ending: Ending, killAfterMs: number): Promise<void> {
    const live = this.live.get(runId);
    const run = this.runs.find((entry) => entry.id === runId);
    if (!live || !run) return;
    live.ending ??= ending;
    os.stopTree(live.pid, "SIGTERM");
    const deadline = Date.now() + killAfterMs;
    while (Date.now() < deadline && os.treeAlive(live.pid)) await new Promise((resolve) => setTimeout(resolve, 50));
    if (os.treeAlive(live.pid)) os.stopTree(live.pid, "SIGKILL");
    this.finish(run, null, true);
  }

  private exitCode(run: ScheduleRun): number | null {
    try {
      const text = readFileSync(this.exitPath(run), "utf8").trim();
      return /^\d+$/.test(text) ? Number(text) : null;
    } catch {
      return null;
    }
  }

  private finish(run: ScheduleRun, childCode: number | null, ended = false): void {
    const live = this.live.get(run.id);
    if (!live && run.pid !== null) return;
    if (run.status !== "running") return;
    if (live?.ending && !ended) return;
    for (const timer of live?.timers ?? []) clearInterval(timer);
    this.live.delete(run.id);
    const code = live?.ending ? null : (this.exitCode(run) ?? childCode);
    this.record(run, live?.ending ?? (code === 0 ? "success" : "failed"), code);
  }

  private record(run: ScheduleRun, status: ScheduleRunStatus, code: number | null): void {
    run.status = status;
    run.exit_code = code;
    run.ended_at = new Date().toISOString();
    run.pid = null;
    run.tail = readTail(this.logPath(run), TAIL_BYTES).text.trimEnd().split("\n").slice(-TAIL_LINES).join("\n");
    rmSync(this.exitPath(run), { force: true });
    this.saveRuns();
    this.options.changed();
    const schedule = this.schedules.find((entry) => entry.id === run.schedule_id);
    if (schedule?.notify_on_fail && (status === "failed" || status === "timeout")) this.options.failed(schedule, run);
  }
}
