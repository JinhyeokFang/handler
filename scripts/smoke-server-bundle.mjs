import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { ownHome, withoutService } from "./own-home.mjs";

const [archive, work] = process.argv.slice(2).map((path) => resolve(path));
const home = join(work, "h");
const unpacked = join(work, "x");
const moved = process.argv.includes("--config-dir");
const data = moved ? join(work, "c") : join(home, ".config", "handler");
const command = join(home, ".local", "bin", "handler");
const installed = join(home, ".local", "share", "handler", "server");
assert.ok(!existsSync(home), `${home} already exists`);
const env = withoutService(ownHome(home, { USER: process.env.USER ?? "user", SHELL: existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/bash", LANG: "C.UTF-8", TERM: "xterm-256color", PATH: "/usr/bin:/bin:/usr/sbin:/sbin", ...(moved ? { HANDLER_CONFIG_DIR: data } : {}) }));

function run(file, args = [], given = env) {
  const done = spawnSync(file, args, { env: given, cwd: home, encoding: "utf8", timeout: 60_000 });
  assert.equal(done.status, 0, `${file} ${args.join(" ")}: ${done.error?.message ?? ""}${done.stdout}${done.stderr}`);
  return done.stdout.trim();
}

const handler = (...args) => run(command, args);
const asked = (...args) => JSON.parse(handler(...args)).result;
const pid = (name) => Number(readFileSync(join(data, `${name}.pid`), "utf8"));
const lines = () => (existsSync(join(home, "ticks")) ? readFileSync(join(home, "ticks"), "utf8").trim().split("\n") : []);

function alive(id) {
  try {
    return process.kill(id, 0);
  } catch {
    return false;
  }
}

async function until(what, check, ms = 15_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(100);
  }
  assert.fail(`waited ${ms}ms for ${what}`);
}

const step = (text) => console.log(`ok  ${text}`);
const growing = async () => {
  const before = lines().length;
  await until("the command to keep running", () => lines().length > before);
};
const loopPid = () => Number(lines().at(-1).split(" ")[0]);

function startAsRegistered() {
  const job = join(home, "Library", "LaunchAgents", "local.handler.server.plist");
  if (!existsSync(job)) return run(command, ["server", "start"]);
  const { ProgramArguments, EnvironmentVariables } = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", job], { encoding: "utf8" }));
  const done = spawnSync(ProgramArguments[0], ProgramArguments.slice(1), { env: { PATH: env.PATH, USER: env.USER, ...EnvironmentVariables }, cwd: "/", encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr);
}

async function updateFromRelease() {
  const name = `handler-server-9.0.0-${process.platform === "darwin" ? "mac" : process.platform}-${process.arch}.tar.gz`;
  const digest = `sha256:${createHash("sha256").update(readFileSync(archive)).digest("hex")}`;
  const server = createServer((request, response) => {
    if (request.url !== "/releases") return createReadStream(archive).pipe(response);
    const base = `http://127.0.0.1:${server.address().port}`;
    response.end(JSON.stringify([{ tag_name: "v9.0.0", draft: false, prerelease: false, body: "", html_url: base, assets: [{ name, browser_download_url: `${base}/${name}`, size: statSync(archive).size, digest }] }]));
  });
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
  writeFileSync(join(data, "config.toml"), `[update]\nreleases = "http://127.0.0.1:${server.address().port}/releases"\n`);
  try {
    return (await promisify(execFile)(command, ["update"], { env, cwd: home })).stdout;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

mkdirSync(home, { recursive: true });
mkdirSync(unpacked, { recursive: true });
run("tar", ["-xzf", archive, "-C", unpacked]);
const installer = join(unpacked, "handler-server", "install.sh");
try {
  console.log(run(installer));
  for (const folder of moved ? [data] : [data, join(home, ".local", "state", "handler")]) assert.equal(statSync(folder).mode & 0o777, 0o700, folder);
  for (const name of ["handler.sock", "handler-client.sock", "handler-holder.sock"]) assert.equal(statSync(join(data, name)).mode & 0o077, 0);
  step("installs, and only the owner can open the data folders and the sockets");

  const made = asked("workspace", "create", "--label", "Home server", "--cwd", home);
  const pane = made.root_pane.pane_id;
  handler("tab", "create", "--workspace", made.workspace.workspace_id, "--label", "Second");
  handler("pane", "run", pane, "sh -c 'while :; do echo $$ >> ticks; sleep 0.2; done'");
  await until("the command to start", () => lines().length > 2);
  const loop = loopPid();
  await growing();
  step("a command runs in a team, and keeps running when no one is connected");

  const info = asked("pane", "process-info", "--pane", pane);
  assert.ok(JSON.stringify(info).includes("ticks"), JSON.stringify(info));
  step("the running command and its folder are recognised");

  const work2 = (...args) => handler("--session", "work", ...args);
  const other = (name) => Number(readFileSync(join(data, "sessions", "work", `${name}.pid`), "utf8"));
  work2("server", "start");
  const side = JSON.parse(work2("workspace", "create", "--label", "Other", "--cwd", home)).result.root_pane.pane_id;
  work2("pane", "run", side, "sh -c 'echo $$ > side; sleep 600'");
  await until("the command of the other session", () => existsSync(join(home, "side")) && readFileSync(join(home, "side"), "utf8").trim() !== "");
  const sideLoop = Number(readFileSync(join(home, "side"), "utf8"));
  const [sideFirst, sideHolder] = [other("daemon"), other("holder")];

  const [first, holder] = [pid("daemon"), pid("holder")];
  const later = new Date(Date.now() + 5_000);
  utimesSync(join(unpacked, "handler-server", "app", "dist", "daemon.js"), later, later);
  const { HANDLER_CONFIG_DIR: _, ...paneEnv } = env;
  console.log(run(installer, [], { ...paneEnv, HANDLER_SOCKET_PATH: join(data, "handler.sock") }));
  if (moved) assert.ok(!existsSync(join(home, ".config", "handler")));
  await growing();
  assert.notEqual(pid("daemon"), first);
  assert.equal(pid("holder"), holder);
  assert.equal(loopPid(), loop);
  assert.ok(!alive(first));
  assert.notEqual(other("daemon"), sideFirst);
  assert.ok(alive(other("daemon")) && alive(sideLoop));
  step("the same line updates every session, and the running commands are the same processes");

  const entry = join(unpacked, "handler-server", "app", "dist", "daemon.js");
  copyFileSync(entry, `${entry}.good`);
  writeFileSync(entry, "process.exit(1);\n");
  const refused = spawnSync(installer, { env, cwd: home, encoding: "utf8" });
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /was put back/);
  copyFileSync(`${entry}.good`, entry);
  await growing();
  assert.equal(loopPid(), loop);
  assert.equal(handler("--version"), `handler ${JSON.parse(readFileSync(join(unpacked, "handler-server", "release.json"), "utf8")).version}`);
  step("a version that does not start is taken back, and the running command goes on");

  const job = join(home, "Library", "LaunchAgents", "local.handler.server.plist");
  if (process.platform === "darwin") {
    const [kept, build] = [readFileSync(job), readFileSync(join(installed, "release.json"), "utf8")];
    rmSync(job);
    mkdirSync(job);
    writeFileSync(join(unpacked, "handler-server", "marker"), "new");
    const unregistered = spawnSync(installer, { env, cwd: home, encoding: "utf8" });
    rmSync(join(unpacked, "handler-server", "marker"));
    rmSync(job, { recursive: true });
    writeFileSync(job, kept);
    assert.equal(unregistered.status, 1);
    assert.match(unregistered.stderr, /was put back/);
    assert.equal(readFileSync(join(installed, "release.json"), "utf8"), build);
    assert.ok(!existsSync(join(installed, "marker")) && !existsSync(`${installed}.before`));
    await growing();
    step("when it can't be registered, the version before it is put back");
  }

  const beforeRelease = pid("daemon");
  assert.match(await updateFromRelease(), /is updated; running sessions were kept/);
  await growing();
  assert.notEqual(pid("daemon"), beforeRelease);
  assert.equal(loopPid(), loop);
  step("handler update takes a newer release, and the running command goes on");

  const second = pid("daemon");
  process.kill(second, "SIGKILL");
  await until("the daemon to end", () => !alive(second));
  startAsRegistered();
  await growing();
  assert.equal(loopPid(), loop);
  step("after a crash the start line brings it back with the running command");

  for (const signal of ["SIGTERM", "SIGKILL"]) {
    const [daemonPid, holderPid] = [pid("daemon"), pid("holder")];
    process.kill(daemonPid, signal);
    await until("the daemon to end", () => !alive(daemonPid));
    if (alive(holderPid)) process.kill(holderPid, "SIGKILL");
    await until("the holder to end", () => !alive(holderPid));
    if (alive(loopPid())) process.kill(loopPid(), "SIGKILL");
    startAsRegistered();
    assert.deepEqual(asked("workspace", "list").workspaces.map(({ label }) => label), ["Home server"]);
    assert.deepEqual(asked("tab", "list").tabs.map(({ label }) => label), ["1", "Second"]);
    const [again] = asked("pane", "list").panes;
    handler("pane", "run", again.pane_id, `echo back-${signal} > back`);
    await until("a command after the restart", () => existsSync(join(home, "back")) && readFileSync(join(home, "back"), "utf8").trim() === `back-${signal}`);
    step(`after the computer restarts (${signal === "SIGTERM" ? "shut down" : "power lost"}) the team and its tabs are back and take commands`);
  }

  if (process.platform === "darwin") {
    assert.match(run(installer, ["--at-boot"]), /sudo launchctl bootstrap system/);
    assert.match(run(installer), /sudo launchctl bootstrap system/);
    assert.ok(existsSync(job));
    step("an update keeps the choice to start before login, and login starts it until an administrator registers that");
  }

  const [daemonPid, holderPid] = [pid("daemon"), pid("holder")];
  if (process.argv.includes("--measure")) {
    await sleep(20_000);
    const used = () => execFileSync("ps", ["-o", "pid=,rss=,time=", "-p", `${daemonPid},${holderPid}`], { encoding: "utf8" }).trimEnd();
    console.log(used());
    await sleep(30_000);
    console.log(used());
  }
  rmSync(join(home, "ticks"));
  const [last] = asked("pane", "list").panes;
  handler("pane", "run", last.pane_id, "sh -c 'while :; do echo $$ >> ticks; sleep 0.2; done'");
  await until("the command to start", () => lines().length > 2);
  const left = loopPid();
  process.kill(daemonPid, "SIGKILL");
  await until("the daemon to end", () => !alive(daemonPid));
  console.log(handler("server", "uninstall"));
  await until("the running commands to end", () => !alive(left) && !alive(sideLoop) && !alive(sideHolder));
  await until("everything to end", () => !alive(holderPid));
  assert.ok(!existsSync(installed) && !existsSync(command) && existsSync(join(data, "session.json")));
  step("one line removes it and ends running commands even when the daemon had died, and leaves the settings and sessions");
} finally {
  for (const folder of [data, join(data, "sessions", "work")]) for (const name of ["daemon", "holder"]) {
    const path = join(folder, `${name}.pid`);
    const id = existsSync(path) ? Number(readFileSync(path, "utf8")) : 0;
    if (id > 0 && alive(id)) process.kill(id, "SIGTERM");
  }
}
rmSync(work, { recursive: true, force: true });
