import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { FakeTerminal } from "./tui-screen.mjs";
import { ownHome, withoutService } from "./own-home.mjs";

const [archive, work, shots] = process.argv.slice(2).map((path) => resolve(path));
const PREFIX = "\x02";
const home = join(work, "h");
const data = join(home, ".config", "handler");
const command = join(home, ".local", "bin", "handler");
assert.ok(!existsSync(home), `${home} already exists`);
mkdirSync(join(work, "x"), { recursive: true });
mkdirSync(home);
mkdirSync(shots, { recursive: true });
const mac = process.platform === "darwin";
for (const name of [".zshrc", ".bashrc"]) writeFileSync(join(home, name), "PS1='$ '\n");
const env = withoutService(ownHome(home, { USER: "me", LOGNAME: "me", SHELL: mac ? "/bin/zsh" : "/bin/bash", LANG: "ko_KR.UTF-8", TERM: "xterm-256color", COLORTERM: "truecolor", HANDLER_UI_LANGUAGE: "ko", PATH: `${join(home, ".local", "bin")}:/usr/bin:/bin:/usr/sbin:/sbin` }));
const pid = (name) => Number(readFileSync(join(data, `${name}.pid`), "utf8"));
const ticks = () => (existsSync(join(home, "ticks")) ? readFileSync(join(home, "ticks"), "utf8").trim().split("\n") : []);
const alive = (id) => {
  try {
    return process.kill(id, 0);
  } catch {
    return false;
  }
};

const caches = join(homedir(), "Library", "Caches", "ms-playwright");
const executablePath = (mac ? readdirSync(caches) : [])
  .filter((each) => each.startsWith("chromium_headless_shell-"))
  .flatMap((each) => readdirSync(join(caches, each)).map((inner) => join(caches, each, inner, "chrome-headless-shell")))
  .filter((path) => existsSync(path))
  .at(-1);
const browser = await (await import("playwright")).chromium.launch({ executablePath });
const opened = [];

function connect(cols = 80, rows = 24) {
  const terminal = new FakeTerminal(command, [], { cols, rows, cwd: home, env: { ...env, SSH_CONNECTION: "10.0.0.2 50000 10.0.0.1 22" } });
  opened.push(terminal);
  return terminal;
}

async function shot(terminal, file, title) {
  await sleep(300);
  await terminal.flush();
  const page = await browser.newPage({ viewport: { width: terminal.term.cols * 10 + 40, height: terminal.term.rows * 22 + 70 }, deviceScaleFactor: 2 });
  await page.setContent(terminal.html(title));
  await page.screenshot({ path: join(shots, file) });
  await page.close();
}

const step = (text) => console.log(`ok  ${text}`);
try {
  execFileSync("tar", ["-xzf", archive, "-C", join(work, "x")]);
  execFileSync(join(work, "x", "handler-server", "install.sh"), { env });
  const first = connect();
  await first.wait(/\$/);
  await first.key(PREFIX, 60);
  await first.key("N", 500);
  await first.wait(/터미널 {2}지금 폴더에서 셸 열기/);
  await shot(first, "S1-0-new-workspace.png", "handler typed on the server and a new workspace");
  await first.key("2", 800);
  await first.wait(/\S+ +2 │/);
  await first.type("while :; do echo $$ >> ticks; echo 도는중-$((n+=1)); sleep 0.3; done\r");
  await first.wait(/도는중-3/);
  await shot(first, "S1-1-command.png", "the terminal that typed handler on the server: a command runs in the new workspace");
  step("the terminal opens, makes a team and runs a command");

  await first.kill();
  const [loop, seen] = [ticks().at(-1), ticks().length];
  await sleep(2_000);
  assert.ok(ticks().length > seen + 2 && ticks().at(-1) === loop);
  const second = connect();
  const text = await second.wait(/도는중-\d\d/);
  await shot(second, "S1-2-reconnected.png", "reconnected 2 seconds after the connection closed: the command kept running");
  assert.ok(Number(/도는중-(\d+)\D*$/.exec(text)?.[1] ?? 99) > 5);
  step("the command goes on without a connection and is there after connecting again");

  await second.key("\x03", 300);
  await second.key(PREFIX, 60);
  await second.key("c", 500);
  await second.wait(/터미널/);
  await second.key("2", 400);
  await second.wait(/새 탭/);
  await second.type("둘째 탭");
  await second.key("\r", 500);
  await second.wait(/둘째 탭 {2}\+/);
  await shot(second, "S2-1-before-stop.png", "before stopping: two workspaces and two tabs");
  await second.kill();
  const before = [pid("daemon"), pid("holder")];
  for (const id of before) process.kill(id, "SIGKILL");
  while (before.some(alive)) await sleep(50);
  const job = join(home, "Library", "LaunchAgents", "local.handler.server.plist");
  const { ProgramArguments } = !mac ? { ProgramArguments: [command, "server", "start"] } : JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", job], { encoding: "utf8" }));
  assert.equal(spawnSync(ProgramArguments[0], ProgramArguments.slice(1), { env: withoutService(ownHome(home, { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" })), cwd: "/" }).status, 0);
  assert.ok(alive(pid("daemon")) && !before.includes(pid("daemon")));
  const third = connect();
  await third.wait(/둘째 탭 {2}\+/);
  assert.equal((await third.text()).match(/^ · /gm).length, 2);
  await sleep(500);
  await third.type("echo 돌아옴-$((40+2))\r");
  await third.wait(/돌아옴-42/);
  await shot(third, "S2-2-after-restart.png", "after ending everything by force and running the registered start command: workspaces and tabs are back");
  const phone = connect(40, 20);
  await sleep(1_500);
  await shot(phone, "S2-3-phone-size.png", "phone size 40×20");
  step("after everything is killed the start line brings the teams and tabs back");
} finally {
  for (const terminal of opened) await terminal.kill();
  await browser.close();
  spawnSync(command, ["server", "uninstall"], { env, stdio: "inherit" });
}
rmSync(work, { recursive: true, force: true });
