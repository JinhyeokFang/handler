import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Schedule, ScheduleRun } from "@handler/shared";
import { ScheduleRunner } from "./runner.js";
import { scheduledProgram } from "./program.js";

const every = { kind: "every" as const, minutes: 60 };

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "handler-schedules-"));
  const failures: string[] = [];
  const make = () =>
    new ScheduleRunner({ dir, program: (command, exitPath) => scheduledProgram("/bin/sh", command, exitPath), env: () => ({ PATH: "/usr/bin:/bin" }), changed: () => undefined, failed: (_schedule: Schedule, run: ScheduleRun) => failures.push(run.status) });
  const runner = make();
  runner.start();
  t.after(async () => {
    await runner.close(false);
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, runner, make, failures };
}

async function until(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    assert.ok(Date.now() < deadline, "condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("a run keeps its exit code, log and failure alert", async (t) => {
  const { runner, failures } = setup(t);
  const good = runner.save({ name: "good", command: "echo hello", when: every });
  const bad = runner.save({ name: "bad", command: "echo broken; exit 3", when: every });
  const quiet = runner.save({ name: "quiet", command: "exit 4", when: every, notify_on_fail: false });
  const runs = [good, bad, quiet].map((schedule) => runner.run(schedule.id));
  assert.throws(() => runner.run(good.id), /이미 실행 중/);
  await until(() => runs.every((run) => run.status !== "running"));
  assert.deepEqual(runs.map((run) => [run.status, run.exit_code]), [["success", 0], ["failed", 3], ["failed", 4]]);
  assert.equal(runner.log(runs[0]!.id).log, "hello\n");
  assert.equal(runs[1]!.tail, "broken");
  assert.deepEqual(failures, ["failed"]);
});

test("stopping a run ends every process it started", async (t) => {
  const { runner, dir } = setup(t);
  const pidFile = join(dir, "pid");
  const schedule = runner.save({ name: "long", command: `sleep 60 & echo $! > ${pidFile}; wait`, when: every });
  const run = runner.run(schedule.id);
  let pid = 0;
  await until(() => {
    try {
      pid = Number(readFileSync(pidFile, "utf8"));
    } catch {
      return false;
    }
    return pid > 0;
  });
  assert.equal(await runner.stopRun(schedule.id), true);
  assert.equal(run.status, "stopped");
  await until(() => {
    try {
      return !process.kill(pid, 0);
    } catch {
      return true;
    }
  }, 2_000);
  assert.equal(await runner.stopRun(schedule.id), false);
});

test("a run missed while handler was off starts once, and only when asked to catch up", async (t) => {
  const { runner } = setup(t);
  const caught = runner.save({ name: "caught", command: "true", when: every });
  const skipped = runner.save({ name: "skipped", command: "true", when: every, catch_up: false });
  const later = Date.now() + 5 * 60 * 60_000;
  runner.tick(later);
  runner.tick(later + 1_000);
  assert.deepEqual(runner.runsOf(caught.id, 10).map((run) => run.trigger), ["catch_up"]);
  assert.deepEqual(runner.runsOf(skipped.id, 10), []);
  await until(() => runner.runsOf(caught.id, 10)[0]!.status === "success");
});

test("a run started before a handoff is finished by the next daemon", async (t) => {
  const { runner, make } = setup(t);
  const schedule = runner.save({ name: "handoff", command: "sleep 1; exit 7", when: every });
  runner.run(schedule.id);
  await runner.close(true);
  const next = make();
  next.start();
  t.after(() => next.close(false));
  assert.equal(next.list()[0]!.running, true);
  await until(() => next.runsOf(schedule.id, 1)[0]!.status !== "running");
  assert.deepEqual([next.runsOf(schedule.id, 1)[0]!.status, next.runsOf(schedule.id, 1)[0]!.exit_code], ["failed", 7]);
});

test("a run whose process is gone is marked interrupted", async (t) => {
  const { runner, make, dir } = setup(t);
  const schedule = runner.save({ name: "gone", command: "true", when: every });
  const run = { id: "lost", schedule_id: schedule.id, trigger: "schedule", started_at: new Date().toISOString(), ended_at: null, status: "running", exit_code: null, pid: 999_999, tail: "" };
  writeFileSync(join(dir, "runs.json"), JSON.stringify([run]));
  const next = make();
  next.start();
  t.after(() => next.close(false));
  assert.equal(next.runsOf(schedule.id, 1)[0]!.status, "interrupted");
});

test("bad input is refused and turning a schedule on again counts from now", (t) => {
  const { runner } = setup(t);
  assert.throws(() => runner.save({ name: "", command: "true", when: every }), /이름/);
  assert.throws(() => runner.save({ name: "a", command: "true", cwd: "/no/such/folder", when: every }), /폴더/);
  assert.throws(() => runner.save({ name: "a", command: "true", when: { kind: "daily", times: ["25:00"], days: [1] } }), /시각/);
  const saved = runner.save({ name: "a", command: "true", when: every, enabled: false });
  assert.equal(saved.next, null);
  const renamed = runner.save({ id: saved.id, name: "b" });
  assert.equal(renamed.last_due, saved.last_due);
  assert.ok(Date.parse(runner.save({ id: saved.id, enabled: true }).next!) >= Date.now() + 59 * 60_000);
});
