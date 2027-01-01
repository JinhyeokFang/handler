import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { NEEDS_SSHD, SSHD } from "./far-machine.mjs";
import { clearOwnerless } from "./own-home.mjs";
import { root, tmpRoot } from "./test-env.mjs";

const only = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const skipped = option("skip")?.split(",") ?? [];
const out = join(tmpRoot, "run-all");
mkdirSync(out, { recursive: true });

const base = {};
for (const [key, value] of Object.entries(process.env)) {
  if (/^HANDLER?_/.test(key) || key.startsWith("HERDR_") || key.startsWith("CLAUDE") || key === "CLAUDECODE") continue;
  base[key] = value;
}

const needsLogin = new Map(
  readFileSync(join(root, "scripts", "needs-login.txt"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"))
    .map(([name, reason]) => [name, reason ?? ""]),
);

const claudeHome = join(tmpRoot, "dau-home");
const SHARED_HOME = new Set(["e2e-claude-pane.mjs", "e2e-claude-attachments.mjs", "e2e-claude-model-fallback.mjs", "e2e-claude-fork.mjs", "e2e-claude-status-line.mjs", "e2e-claude-ime.mjs", "e2e-claude-panes.mjs", "e2e-claude-scroll.mjs"]);
const QUIET = new Set(["smoke-lag.mjs", "smoke-agent-model.mjs", "smoke-path-env.mjs", "smoke-agent-permission-mode.mjs"]);
const node = (script, args = [], env = {}) => ({ name: `${script}${args.length ? ` ${args.join(" ")}` : ""}`, script, cmd: [process.execPath, join("scripts", script), ...args], env });

const TESTS = [
  node("smoke-own-home.mjs"),
  node("e2e-app.mjs"),
  node("e2e-window.mjs"),
  node("e2e-window-config.mjs", ["--before=sound-agents"]),
  node("e2e-window-config.mjs", ["--from=sound-agents", "--before=keys-workspace"]),
  node("e2e-window-config.mjs", ["--from=keys-workspace", "--before=screen-mouse"]),
  node("e2e-window-config.mjs", ["--from=screen-mouse"]),
  node("e2e-window-config.mjs", ["--only=remote-paste"]),
  node("e2e-pane-headers.mjs"),
  node("e2e-terminal.mjs"),
  node("e2e-edit-menu-and-folds.mjs"),
  node("e2e-settings.mjs"),
  node("e2e-themes.mjs"),
  node("e2e-onboarding.mjs"),
  node("e2e-team-settings.mjs"),
  node("e2e-dashboard.mjs"),
  node("e2e-waiting.mjs"),
  node("e2e-limit.mjs"),
  node("e2e-idle.mjs"),
  node("e2e-outputs.mjs"),
  node("e2e-editor.mjs"),
  node("e2e-unsaved-text.mjs"),
  node("e2e-clone.mjs"),
  node("e2e-new-task.mjs"),
  node("e2e-mcp.mjs", ["window"]),
  node("e2e-mcp.mjs", ["tui"]),
  node("e2e-claude-pane.mjs", [], { E2E_HOME: claudeHome }),
  node("e2e-claude-text.mjs"),
  node("e2e-claude-edit.mjs"),
  node("e2e-claude-attachments.mjs"),
  node("e2e-claude-model-fallback.mjs"),
  node("e2e-claude-fork.mjs"),
  node("e2e-claude-status-line.mjs"),
  node("e2e-claude-ime.mjs"),
  node("e2e-claude-panes.mjs"),
  node("e2e-claude-scroll.mjs"),
  node("e2e-side-panel.mjs"),
  node("e2e-clone-actions.mjs"),
  node("e2e-search-window.mjs"),
  node("e2e-plugin-open.mjs", [], { WORLD_SECONDS: "10" }),
  node("e2e-plugin-places.mjs"),
  node("e2e-herdr-plugins.mjs"),
  node("smoke-herdr-plugins.mjs"),
  node("smoke-plugin-daemon.mjs"),
  node("smoke-phone.mjs"),
  node("smoke-one-ssh.mjs"),
  node("e2e-one-ssh.mjs"),
  node("e2e-one-ssh.mjs", ["--shared"]),
  node("smoke-plugin-late-errors.mjs"),
  node("e2e-folder-keys.mjs"),
  node("e2e-search-keys.mjs"),
  node("e2e-search-preview.mjs"),
  node("e2e-diff-review.mjs"),
  node("e2e-usage-window.mjs"),
  node("e2e-terminal-images.mjs"),
  node("e2e-agent-list.mjs"),
  ...(SSHD ? [node("e2e-far.mjs"), node("e2e-far-claude.mjs")] : []),
  node("e2e-agent-kinds.mjs"),
  node("e2e-agent-parity.mjs"),
  node("e2e-first-agent.mjs"),
  node("smoke-agent-kinds.mjs"),
  node("smoke-agent-parity.mjs"),
  node("smoke-daemon.mjs"),
  node("smoke-session.mjs"),
  node("smoke-daemon-restart.mjs"),
  node("smoke-update.mjs"),
  node("smoke-events-schema.mjs"),
  node("smoke-cli-options.mjs"),
  node("smoke-follow-cwd.mjs"),
  node("smoke-path-env.mjs"),
  node("smoke-pty-leak.mjs"),
  node("smoke-lag.mjs", [], { LAG_CPU_LIMIT: "25" }),
  node("smoke-clone.mjs"),
  node("smoke-agent-status.mjs"),
  node("smoke-agent-control.mjs"),
  node("e2e-tui.mjs"),
  node("smoke-agent-typed-history.mjs"),
  node("smoke-agent-interrupt.mjs"),
  node("smoke-agent-rewind.mjs"),
  node("smoke-agent-queue.mjs"),
  node("smoke-agent-title.mjs"),
  node("smoke-agent-handoff.mjs"),
  node("smoke-agent-limit.mjs"),
  node("smoke-agent-todos.mjs"),
  node("smoke-agent-model.mjs"),
  node("smoke-agent-permission-mode.mjs"),
];

const SKIP = new Map([
  ["e2e-app-handoff.mjs", "copies the packaged app and signs the copy again; runs only with HANDLER_TEST_COPIED_APP=1"],
  ["e2e-claude-sdk.mjs", "runs only in a clone without the Agent SDK"],
  ["compat-herdr.mjs", "needs herdr 0.9.5"],
  ...(SSHD ? [] : [["e2e-far.mjs", NEEDS_SSHD], ["e2e-far-claude.mjs", NEEDS_SSHD]]),
]);
const HELPERS = new Set(["test-env.mjs", "far-machine.mjs", "one-ssh.mjs", "note-window.mjs", "claude-pane-env.mjs", "mock-anthropic.mjs", "make-long-session.mjs", "run-all.mjs", "smoke-app.mjs", "package-mac.mjs", "package-desktop.mjs", "signing.mjs", "make-signing-cert.mjs", "gen-agent-manifests.mjs"]);

const STEP_LIMIT_MS = 20 * 60_000;
const QUIET_LIMIT_MS = 3 * 60_000;
const UNIT_TIMEOUT_MS = 120_000;
const MAX_LANES = Number(option("lanes") ?? 5);
const UNKNOWN_SECONDS = 60;
const LOAD_LIMIT = cpus().length * 1.5;

const BEFORE = [
  { name: "check:rules", cmd: ["npm", "run", "-s", "check:rules"] },
  { name: "typecheck", cmd: ["npm", "run", "-s", "typecheck"] },
  { name: "build", cmd: ["npm", "run", "-s", "build"] },
  { name: "unit tests", cmd: [process.execPath, "--import", "@handler/shared", "--test", `--test-timeout=${UNIT_TIMEOUT_MS}`, "packages/*/dist/**/*.test.js"], env: { HANDLER_UI_LANGUAGE: "ko" } },
];
const AFTER = [
  { name: "package", cmd: ["npm", "run", "-s", "package"] },
  { name: "smoke --packaged", cmd: [process.execPath, join("scripts", "smoke-app.mjs"), "--packaged"] },
];

function laneOf(test) {
  if (SHARED_HOME.has(test.script)) return "claude-home";
  if (QUIET.has(test.script)) return "quiet";
  return test.name;
}

const secondsPath = join(out, "seconds.json");
const seconds = existsSync(secondsPath) ? JSON.parse(readFileSync(secondsPath, "utf8")) : {};

const rows = [];
const listed = new Set(TESTS.map((test) => test.script));
for (const name of readdirSync(join(root, "scripts")).sort()) {
  if (!name.endsWith(".mjs") || HELPERS.has(name)) continue;
  if (needsLogin.has(name)) rows.push({ name, result: "skipped", seconds: 0, note: `needs a real sign-in: ${needsLogin.get(name)}` });
  else if (SKIP.has(name)) rows.push({ name, result: "skipped", seconds: 0, note: SKIP.get(name) });
  else if (!listed.has(name)) rows.push({ name, result: "skipped", seconds: 0, note: "not listed; add it to TESTS in scripts/run-all.mjs" });
}

function clearSessions(dir, depth) {
  if (!existsSync(dir)) return;
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.name === "session.json" && item.isFile()) rmSync(path);
    else if (item.name === "session-snapshots" && item.isDirectory()) rmSync(path, { recursive: true });
    else if (item.isDirectory() && depth > 0 && item.name !== "node_modules") clearSessions(path, depth - 1);
  }
}
clearSessions(tmpRoot, 3);

const wanted = (step) => !skipped.some((item) => step.name.includes(item)) && (only.length === 0 || only.some((item) => step.name.includes(item)));
let index = 0;

function stepProcesses(id) {
  const listed = spawnSync("ps", ["-Aww", "-E", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).stdout ?? "";
  return listed
    .split("\n")
    .filter((line) => line.includes(` RUN_ALL_STEP=${id} `) || line.endsWith(` RUN_ALL_STEP=${id}`))
    .map((line) => Number(line.trim().split(/\s+/)[0]))
    .filter((pid) => pid !== process.pid);
}

function killGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {}
  }
}

const children = new Set();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    for (const pid of children) killGroup(pid, "SIGTERM");
    process.exit(130);
  });
}

function sleptBetween(from, to) {
  const listed = spawnSync("pmset", ["-g", "log"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).stdout ?? "";
  return listed.split("\n").some((line) => {
    const match = /^(\S+) (\S+) ([+-]\d\d)(\d\d) .*Entering (DarkWake|Sleep) state/.exec(line);
    const at = match ? Date.parse(`${match[1]}T${match[2]}${match[3]}:${match[4]}`) : 0;
    return at >= from - 1000 && at <= to;
  });
}

async function runStep(step, again = false) {
  index += 1;
  const number = index;
  if (step.script && !existsSync(join(root, "scripts", step.script))) {
    rows.push({ name: step.name, result: "skipped", seconds: 0, note: "file not found" });
    return;
  }
  const log = join(out, `${String(number).padStart(2, "0")}-${step.name.replace(/[^A-Za-z0-9.-]+/g, "_")}.log`);
  console.log(`▶ ${number}. ${step.name}`);
  const started = Date.now();
  const fd = openSync(log, "w");
  const child = spawn(step.cmd[0], step.cmd.slice(1), { cwd: root, env: { ...base, ...(step.env ?? {}), RUN_ALL_STEP: `${process.pid}-${number}` }, stdio: ["ignore", fd, fd], detached: true });
  children.add(child.pid);
  let size = 0;
  let quietSince = Date.now();
  let stopped = null;
  const finished = new Promise((done) => child.on("close", (code, signal) => done({ code, signal })));
  const watch = setInterval(() => {
    const now = statSync(log).size;
    if (now !== size) {
      size = now;
      quietSince = Date.now();
    }
    if (!stopped && Date.now() - started > STEP_LIMIT_MS) stopped = "timed out";
    if (!stopped && Date.now() - quietSince > QUIET_LIMIT_MS) stopped = "stuck (no output for 3 minutes)";
    if (stopped) {
      killGroup(child.pid, "SIGTERM");
      setTimeout(() => killGroup(child.pid, "SIGKILL"), 5000).unref();
    }
  }, 5000);
  const { code, signal } = await finished;
  clearInterval(watch);
  children.delete(child.pid);
  for (const pid of stepProcesses(`${process.pid}-${number}`)) killGroup(pid, "SIGTERM");
  const took = Math.round((Date.now() - started) / 1000);
  const text = readFileSync(log, "utf8");
  const mismatches = text.split("\n").filter((line) => /^FAIL(?! 0\b)/.test(line)).length;
  const summary = mismatches > 0 ? `${mismatches} mismatches` : text.split("\n").reverse().find((line) => /^(result|PASS|FAIL|✓|✗|ok|not ok|# (pass|fail))/.test(line.trim())) ?? "";
  const result = stopped ?? (code === 0 && mismatches === 0 ? "passed" : `failed (${code === 0 ? "mismatch" : (code ?? signal)})`);
  if (result !== "passed" && step.script && !again && sleptBetween(started, Date.now())) {
    console.log(`  again · ${took}s · ${step.name} · the computer slept and closed the test app`);
    return runStep(step, true);
  }
  if (!stopped) seconds[step.name] = took;
  rows.push({ name: step.name, result, seconds: took, note: `${again ? "run again after the computer slept. " : ""}${summary.trim()}`.slice(0, 100), log });
  console.log(`  ${result} · ${took}s · ${step.name}`);
}

for (const step of BEFORE) if (wanted(step)) await runStep(step);

const lanes = new Map();
for (const test of TESTS) {
  if (needsLogin.has(test.script) || !wanted(test)) continue;
  const lane = laneOf(test);
  if (!lanes.has(lane)) lanes.set(lane, []);
  lanes.get(lane).push(test);
}
const expected = (lane) => lane.reduce((sum, test) => sum + (seconds[test.name] ?? UNKNOWN_SECONDS), 0);
const waiting = [...lanes.values()].sort((a, b) => expected(b) - expected(a));
const started = Date.now();
const running = new Set();
while (waiting.length > 0 || running.size > 0) {
  if (waiting.length > 0 && running.size < MAX_LANES && (running.size === 0 || loadavg()[0] < LOAD_LIMIT)) {
    const lane = waiting.shift();
    const job = (async () => {
      for (const test of lane) await runStep(test);
    })();
    running.add(job);
    job.finally(() => running.delete(job));
    await sleep(2000);
    continue;
  }
  await Promise.race([...running, sleep(5000)]);
}

const testMinutes = ((Date.now() - started) / 60_000).toFixed(1);
for (const step of AFTER) if (wanted(step)) await runStep(step);
writeFileSync(secondsPath, `${JSON.stringify(seconds, null, 2)}\n`);

const left = clearOwnerless();
if (left > 0) rows.push({ name: "leftover test processes", result: "cleaned", seconds: 0, note: `ended ${left}` });

const width = Math.max(...rows.map((row) => row.name.length), 10);
console.log(`\n${"step".padEnd(width)}  result      time   note`);
for (const row of rows) console.log(`${row.name.padEnd(width)}  ${row.result.padEnd(10)}  ${String(row.seconds).padStart(4)}s  ${row.note}`);
writeFileSync(join(out, "summary.json"), `${JSON.stringify(rows, null, 2)}\n`);
console.log(`\n${testMinutes} minutes of tests, ${MAX_LANES} at a time`);
console.log(`table and logs: ${out}`);
process.exit(rows.some((row) => row.result.startsWith("failed") || row.result === "timed out" || row.result.startsWith("stuck")) ? 1 : 0);
