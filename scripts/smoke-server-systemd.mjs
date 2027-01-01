import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { FakeTerminal } from "./tui-screen.mjs";

if (process.platform !== "linux" || !process.env.CI) throw new Error("this installs Handler for the current user; run it only on a throwaway Linux machine with CI=1");

const [archive, work] = process.argv.slice(2).map((path) => resolve(path));
const home = homedir();
const data = join(home, ".config", "handler");
const command = join(home, ".local", "bin", "handler");
const { uid, username } = userInfo();
const { HANDLER_CONFIG_DIR: _, ...rest } = process.env;
const env = { ...rest, XDG_RUNTIME_DIR: `/run/user/${uid}` };
assert.ok(!existsSync(data) && !existsSync(command), "Handler is already here");
mkdirSync(work, { recursive: true });

function run(file, args = [], given = env) {
  const done = spawnSync(file, args, { env: given, cwd: home, encoding: "utf8", timeout: 90_000 });
  assert.equal(done.status, 0, `${file} ${args.join(" ")}: ${done.error?.message ?? ""}${done.stdout}${done.stderr}`);
  return done.stdout.trim();
}

const handler = (...args) => run(command, args);
const asked = (...args) => JSON.parse(handler(...args)).result;
const unit = (name) => run("systemctl", ["--user", "show", "handler.service", "-p", name, "--value"]);
const pid = (name) => Number(readFileSync(join(data, `${name}.pid`), "utf8"));
const lines = () => (existsSync(join(home, "ticks")) ? readFileSync(join(home, "ticks"), "utf8").trim().split("\n") : []);
const loopPid = () => Number(lines().at(-1));
const shots = process.env.SERVER_SHOTS;
async function keep(terminal, name, title) {
  await sleep(500);
  await terminal.flush();
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `${name}.html`), terminal.html(title));
}

const step = (text) => console.log(`ok  ${text}`);
const alive = (id) => {
  try {
    return process.kill(id, 0);
  } catch {
    return false;
  }
};

async function until(what, check, ms = 30_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch {}
    await sleep(200);
  }
  assert.fail(`waited ${ms}ms for ${what}\n${spawnSync("systemctl", ["--user", "status", "handler.service", "--no-pager"], { env, encoding: "utf8" }).stdout}`);
}

const growing = async () => {
  const before = lines().length;
  await until("the command to keep running", () => lines().length > before);
};

const loop = "sh -c 'while :; do echo $$ >> ~/ticks; sleep 0.2; done'";
run("tar", ["-xzf", archive, "-C", work]);
const installer = join(work, "handler-server", "install.sh");
try {
  const entry = join(work, "handler-server", "app", "dist", "daemon.js");
  copyFileSync(entry, `${entry}.good`);
  writeFileSync(entry, "process.exit(1);\n");
  assert.equal(spawnSync(installer, { env, cwd: home, encoding: "utf8" }).status, 1);
  const tries = () => spawnSync("journalctl", ["--user", "-u", "handler.service", "--no-pager", "-o", "cat"], { env, encoding: "utf8" }).stdout.split("\n").length;
  const seen = tries();
  await sleep(6_000);
  assert.equal(tries(), seen);
  assert.notEqual(unit("ActiveState"), "activating");
  assert.ok(!existsSync(command) && !existsSync(join(home, ".config", "systemd", "user", "handler.service")));
  step("a first install that can't start leaves no service that keeps trying");

  const line = /^rm -rf handler-server .*$/m.exec(readFileSync(new URL("../README.md", import.meta.url), "utf8"))[0];
  copyFileSync(archive, join(work, "handler-server.tar.gz"));
  const told = run("sh", ["-c", `cd '${work}' && ${line}`]);
  assert.match(told, /starts when this computer turns on/);
  assert.equal(unit("ActiveState"), "active");
  assert.equal(unit("UnitFileState"), "enabled");
  assert.equal(Number(unit("MainPID")), pid("daemon"));
  step("installs as a systemd user service without administrator rights, and it is on");

  const made = asked("workspace", "create", "--label", "Home server", "--cwd", home);
  await until("the prompt", () => handler("pane", "read", made.root_pane.pane_id).includes("$"));
  handler("pane", "run", made.root_pane.pane_id, "echo 한글-$((40+2)) > ~/hangul");
  await until("Korean text typed in a pane", () => readFileSync(join(home, "hangul"), "utf8") === "한글-42\n");
  handler("tab", "create", "--workspace", made.workspace.workspace_id, "--label", "Second");
  handler("pane", "run", made.root_pane.pane_id, loop);
  await until("the command to start", () => lines().length > 2);
  const running = loopPid();

  const crashed = pid("daemon");
  process.kill(crashed, "SIGKILL");
  await until("systemd to bring the daemon back", () => !alive(crashed) && Number(unit("MainPID")) === pid("daemon") && alive(pid("daemon")) && unit("ActiveState") === "active");
  await growing();
  assert.equal(loopPid(), running);
  step("systemd brings a crashed daemon back, and the running command is the same process");

  const before = pid("daemon");
  const later = new Date(Date.now() + 5_000);
  utimesSync(join(work, "handler-server", "app", "dist", "daemon.js"), later, later);
  assert.match(run(installer), /updated; running sessions were kept/);
  await until("systemd to follow the new daemon", () => pid("daemon") !== before && Number(unit("MainPID")) === pid("daemon") && unit("ActiveState") === "active");
  await growing();
  assert.equal(loopPid(), running);
  step("after an update systemd follows the new daemon, and the running command goes on");

  handler("server", "stop");
  await until("the service to stop", () => unit("ActiveState") === "inactive");
  await sleep(4_000);
  assert.equal(unit("ActiveState"), "inactive");
  handler("server", "start");
  assert.equal(unit("ActiveState"), "active");
  assert.equal(Number(unit("MainPID")), pid("daemon"));
  step("a stop stays stopped, and a start goes through the service");

  rmSync(join(home, "ticks"));
  const old = [pid("daemon"), pid("holder")];
  run("sudo", ["systemctl", "stop", `user@${uid}.service`]);
  await until("everything of this user to end", () => !old.some(alive));
  run("sudo", ["systemctl", "start", `user@${uid}.service`]);
  await until("Handler to start by itself", () => unit("ActiveState") === "active" && alive(pid("daemon")));
  await until("the socket", () => asked("workspace", "list"));
  assert.deepEqual(asked("workspace", "list").workspaces.map(({ label }) => label), ["Home server"]);
  assert.deepEqual(asked("tab", "list").tabs.map(({ label }) => label), ["1", "Second"]);
  step("when this user's systemd starts as it does at boot, with no one logged in, Handler starts by itself with its teams and tabs");

  assert.notEqual(spawnSync(command, ["claude-sdk", "status"], { env }).status, 0);
  handler("claude-sdk", "install");
  assert.match(handler("claude-sdk", "status"), /^ready/);
  step("the Agent SDK is downloaded with a command, and the running daemon sees it");

  if (spawnSync("sh", ["-lc", "command -v claude"], { env }).status === 0) {
    const talk = asked("tab", "create", "--label", "Talk").root_pane.pane_id;
    handler("pane", "run", talk, "claude");
    await until("the pane to become a conversation", () => asked("pane", "get", talk).pane.kind === "agent");
    await sleep(2_000);
    assert.doesNotMatch(readFileSync(join(data, "daemon.log"), "utf8"), /sdk.*(missing|not found)/i);
    handler("pane", "close", talk);
    step("typing claude in a pane opens a conversation");
  }

  const key = join(work, "key");
  run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
  mkdirSync(join(home, ".ssh"), { recursive: true, mode: 0o700 });
  appendFileSync(join(home, ".ssh", "authorized_keys"), readFileSync(`${key}.pub`));
  chmodSync(join(home, ".ssh", "authorized_keys"), 0o600);
  run("sudo", ["systemctl", "start", "ssh"]);
  const target = ["-i", key, "-o", "StrictHostKeyChecking=accept-new", "-o", "IdentitiesOnly=yes", `${username}@localhost`];
  assert.match(run("ssh", [...target, "sh", "-lc", "'~/.local/bin/handler status server'"]), /status: running/);
  const connect = async (cols = 80, rows = 24) => {
    const terminal = new FakeTerminal("ssh", ["-tt", ...target], { cols, rows, cwd: home, env: { ...env, TERM: "xterm-256color" } });
    await terminal.wait(/\$ *$/m, 30_000);
    await terminal.type("handler\r");
    return terminal;
  };
  const first = await connect();
  await first.wait(/Home server/, 30_000);
  await first.wait(/Second/);
  await keep(first, "S2-after-boot", "Ubuntu, over ssh: after this user's systemd started again, the team and its tabs are back");
  await first.key("\x02", 60);
  await first.key("N", 500);
  await first.wait(/2 Terminal/);
  await keep(first, "S1-new-team", "Ubuntu, over ssh: making a new team on the screen");
  await first.key("2", 800);
  await first.wait(/\S+ +2 │/);
  await first.type("while :; do echo $$ >> ~/over; echo over-ssh-$((n+=1)); sleep 0.3; done\r");
  await first.wait(/over-ssh-3/);
  await keep(first, "S1-command", "Ubuntu, over ssh: a command runs in the team just made on the screen");
  assert.equal(asked("workspace", "list").workspaces.length, 2);
  await first.kill();
  const count = () => readFileSync(join(home, "over"), "utf8").length;
  const then = count();
  await sleep(1_500);
  assert.ok(count() > then);
  const second = await connect();
  await second.wait(/over-ssh-1\d/, 30_000);
  await keep(second, "S1-again", "Ubuntu, over ssh: connected again after the connection was cut");
  const phone = await connect(50, 30);
  await phone.wait(/Home server/, 30_000);
  await keep(phone, "S1-phone", "Ubuntu, over ssh: 50x30, the size of a phone");
  await phone.kill();
  await second.kill();
  step("over real ssh the terminal screen opens, a cut connection leaves the command running, and connecting again shows it");

  const last = [pid("daemon"), pid("holder")];
  handler("pane", "run", asked("pane", "list").panes[0].pane_id, `${command} server uninstall`);
  await until("everything to end", () => !last.some(alive));
  assert.ok(!existsSync(join(home, ".config", "systemd", "user", "handler.service")) && !existsSync(command) && existsSync(join(data, "session.json")));
  step("uninstall typed in a pane removes the service and the program and keeps the sessions");
} catch (error) {
  console.log(spawnSync("journalctl", ["--user", "-u", "handler.service", "--no-pager", "-n", "60"], { env, encoding: "utf8" }).stdout);
  if (existsSync(join(data, "daemon.log"))) console.log(execFileSync("tail", ["-40", join(data, "daemon.log")], { encoding: "utf8" }));
  throw error;
}
rmSync(work, { recursive: true, force: true });
