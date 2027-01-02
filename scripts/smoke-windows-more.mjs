import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { root } from "./test-env.mjs";
import { oneSshSteps } from "./one-ssh.mjs";
import { powershell, windowsRun } from "./windows-env.mjs";
import { buildLauncher, placeLauncher } from "./windows-launcher.mjs";

const { out, home, config, env, handler, answer, read, until, step, finish } = windowsRun("more");
process.env.HANDLER_CONFIG_DIR = config;
process.env.HANDLER_UI_LANGUAGE = "ko";
const shared = await import("@handler/shared");
const { requestOnce } = shared;
const settings = (text) => {
  writeFileSync(join(config, "config.toml"), text);
  handler("server", "reload-config");
};
let pane = "";
const split = () => answer("pane", "split", pane, "--direction", "down").pane.pane_id;

const CLOSING_SESSION = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Session {
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObjectW(IntPtr security, IntPtr name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] limits, int size);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  public static bool Enter() {
    byte[] limits = new byte[144];
    BitConverter.GetBytes(0x2000).CopyTo(limits, 16);
    IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    return SetInformationJobObject(job, 9, limits, limits.Length) && AssignProcessToJobObject(job, GetCurrentProcess());
  }
}
'@
if (-not [Session]::Enter()) { throw 'no job' }
& $env:TEST_HANDLER server start
Write-Output "started $LASTEXITCODE"
`;
const startAndLeave = (extra) => powershell(CLOSING_SESSION, { ...env, ...extra, TEST_HANDLER: join(root, "packages", "daemon", "shell", "bin", "handler.cmd") });
const daemonAlive = () => {
  try {
    return process.kill(Number(readFileSync(join(config, "daemon.pid"), "utf8")), 0);
  } catch {
    return false;
  }
};

await step("where closing a connection ends its programs, a plainly started daemon ends", async () => {
  assert.match(startAndLeave({}), /started 0/);
  await until("daemon ended", () => !daemonAlive());
});
await step("a daemon started over SSH stays after the connection closes", async () => {
  assert.match(startAndLeave({ SSH_CONNECTION: "127.0.0.1 1 127.0.0.1 22" }), /started 0/);
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  assert.ok(daemonAlive());
  assert.match(handler("status", "server"), /status: running/);
});
if (!daemonAlive()) handler("server", "start");
pane = answer("workspace", "create", "--cwd", home, "--label", "more").root_pane.pane_id;
await step("handler.exe passes quotes and & as they are", async () => {
  const bin = join(home, "bin dir");
  const built = buildLauncher(join(bin, "handler.exe"));
  placeLauncher(built, built, { program: process.execPath, script: join(root, "packages", "cli", "dist", "main.js") });
  placeLauncher(built, join(bin, "herdr.exe"), { program: process.execPath, script: join(root, "packages", "cli", "dist", "main.js"), env: { HANDLER_AS: "herdr" } });
  const run = (name, ...args) => spawnSync(join(bin, name), args, { env, encoding: "utf8", timeout: 20_000 });
  const sent = run("handler.exe", "pane", "run", pane, "Write-Output \"Q & A 100% <한글> 'x'\"");
  assert.equal(sent.status, 0, sent.stderr);
  await until("sent text", () => /^Q & A 100% <한글> 'x'/m.test(read(pane)));
  assert.equal(run("handler.exe", "pane", "read", "w9:p9").status === 0, false);
  assert.match(run("herdr.exe", "--version").stdout, /^herdr/);
});
await step("Git Bash and cmd can be chosen", async () => {
  settings('[terminal]\ndefault_shell = "git-bash"\n');
  const bash = split();
  handler("pane", "run", bash, "echo BASH-$((40+2))-$BASH");
  writeFileSync(join(out, "git-bash.txt"), await until("bash", () => /BASH-42-.*bash/.test(read(bash)) && read(bash)));
  settings('[terminal]\ndefault_shell = "cmd"\n');
  const cmd = split();
  handler("pane", "run", cmd, "set /a 40+2 & ver");
  writeFileSync(join(out, "cmd.txt"), await until("cmd", () => /42[\s\S]*Microsoft Windows/.test(read(cmd)) && read(cmd)));
  handler("pane", "run", bash, "mkdir -p '옮길 곳' && cd '옮길 곳'");
  await until("folder changed by Git Bash", () => answer("pane", "get", bash).pane.cwd.endsWith("\\옮길 곳"));
  for (const each of [bash, cmd]) handler("pane", "close", each);
  settings("");
});
await step("recycle bin, staying awake, open ports", async () => {
  const file = join(home, "버릴 파일.txt");
  writeFileSync(file, "x");
  await requestOnce("ext.fs.trash", { root: home, path: "버릴 파일.txt" });
  assert.equal(existsSync(file), false);
  assert.match(powershell("(New-Object -ComObject Shell.Application).Namespace(10).Items() | % Name"), /버릴 파일|\.txt/);
  const name = "휴지통에 못 들어가는 파일.txt";
  writeFileSync(join(home, name), "x");
  const shared = `\\\\localhost\\${home[0]}$${home.slice(2)}`;
  assert.ok(existsSync(join(shared, name)));
  await assert.rejects(requestOnce("ext.fs.trash", { root: shared, path: name }), (error) => {
    console.log("places without a recycle bin:", error.message);
    return true;
  });
  assert.ok(existsSync(join(home, name)));
  assert.equal((await requestOnce("stay_awake.set", { on: true })).on, true);
  console.log(powershell("powercfg /requests"));
  assert.equal((await requestOnce("stay_awake.set", { on: false })).on, false);
  const { windowsProcesses } = await import("../packages/daemon/dist/windows/processes.js");
  const server = createServer().listen(0);
  await until("port", () => windowsProcesses.listeners().some(({ pid, port }) => pid === process.pid && port === server.address()?.port));
  server.close();
  assert.equal(windowsProcesses.cwds([process.pid]).get(process.pid)?.toLowerCase(), process.cwd().toLowerCase());
  assert.ok(windowsProcesses.environment(process.pid).some((entry) => entry === `HANDLER_CONFIG_DIR=${config}`) || windowsProcesses.environment(process.pid).length > 10);
});
await step("the agent hook is installed and reports the session", async () => {
  mkdirSync(join(home, ".claude"), { recursive: true });
  console.log(handler("integration", "install", "claude"));
  const hooks = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8")).hooks.SessionStart[0].hooks[0].command;
  console.log(hooks);
  const id = "11111111-2222-4333-8444-555555555555";
  const input = JSON.stringify({ hook_event_name: "SessionStart", session_id: id, source: "startup" });
  const command = hooks.replace(/"/g, "'");
  await requestOnce("pane.send_input", { pane_id: pane, text: `'${input}' | ${command}`, keys: ["Enter"] });
  await until("session ID", async () => JSON.stringify(await requestOnce("pane.get", { pane_id: pane })).includes(id));
});
await step("a plugin built with npm and a batch file is installed, and its batch file is called", async () => {
  const source = join(home, "repos", "someone", "kit");
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: source, encoding: "utf8" });
  mkdirSync(join(source, "bin"), { recursive: true });
  writeFileSync(join(source, "package.json"), JSON.stringify({ name: "kit", version: "1.0.0", scripts: { build: "node -e \"require('fs').writeFileSync('npm.txt','npm')\"" } }));
  writeFileSync(join(source, "bin", "build.cmd"), "@echo off\r\necho batch-%1>batch.txt\r\n");
  writeFileSync(join(source, "bin", "answer.cmd"), '@echo off\r\necho {"said":"%1"}\r\n');
  writeFileSync(
    join(source, "handler-plugin.toml"),
    [
      'id = "some.kit"', 'name = "Kit"', 'version = "1.0.0"', 'platforms = ["windows"]',
      '[[build]]', 'command = ["npm", "run", "build"]', '[[build]]', 'command = ["bin/build.cmd", "one"]',
      '[[methods]]', 'id = "answer"', 'command = ["bin/answer.cmd", "method"]',
      '[[panes]]', 'id = "screen"', 'title = "Kit"', 'command = ["bin/answer.cmd", "pane"]', 'data = ["bin/answer.cmd", "data"]', "",
    ].join("\n"),
  );
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "first");
  git("clone", "-q", "--bare", source, `${source}.git`);
  Object.assign(env, { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: `url.file:///${join(home, "repos").replaceAll("\\", "/")}/.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/", GIT_CONFIG_KEY_1: "uploadpack.allowAnySHA1InWant", GIT_CONFIG_VALUE_1: "true" });
  console.log(handler("plugin", "install", "someone/kit", "--yes"));
  const { plugin_root } = (await requestOnce("plugin.list", { plugin_id: "some.kit" })).plugins[0];
  assert.equal(readFileSync(join(plugin_root, "npm.txt"), "utf8"), "npm");
  assert.equal(readFileSync(join(plugin_root, "batch.txt"), "utf8").trim(), "batch-one");
  assert.deepEqual((await requestOnce("ext.some.kit.answer", {})).result, { said: "method" });
  const called = await requestOnce("plugin.pane.call", { plugin_id: "some.kit", entrypoint: "screen", wait: true });
  assert.equal(called.stdout.trim(), '{"said":"data"}', JSON.stringify(called));
});
await step("npm commands and batch files start directly in a pane", async () => {
  writeFileSync(join(home, "say.cmd"), "@echo off\r\necho SAY-%1\r\nping -n 30 127.0.0.1 >nul\r\n");
  const made = (await requestOnce("layout.apply", { tab_label: "batch", root: { type: "pane", cwd: home, command: [join(home, "say.cmd"), "hello"] } })).layout;
  const id = JSON.stringify(made).match(/"pane_id":"([^"]+)"/)[1];
  await until("batch text", () => /SAY-hello/.test(read(id)));
});
await step("a scheduled command keeps its exit code and output, and stopping ends its children", async () => {
  const save = async (name, command) => (await requestOnce("schedule.save", { schedule: { name, command, cwd: home, when: { kind: "every", minutes: 1440 }, enabled: false } })).schedule.id;
  const ran = async (id) => (await requestOnce("schedule.list")).runs.find((run) => run.schedule_id === id);
  const first = await save("짧은 일", "Write-Output '예약-글'; exit 7");
  await requestOnce("schedule.run", { schedule_id: first });
  const run = await until("exit code", async () => ((await ran(first))?.status !== "running" ? ran(first) : null));
  console.log(JSON.stringify(run));
  assert.equal(run.exit_code, 7);
  assert.match((await requestOnce("schedule.log", { run_id: run.id })).log, /예약-글/);
  const outer = await save("바깥 프로그램", "cmd /c exit 9");
  await requestOnce("schedule.run", { schedule_id: outer });
  assert.equal((await until("exit code of an outside program", async () => ((await ran(outer))?.status !== "running" ? ran(outer) : null))).exit_code, 9);
  const long = await save("긴 일", "ping -n 600 127.0.0.3");
  await requestOnce("schedule.run", { schedule_id: long });
  const count = () => powershell("@(Get-CimInstance Win32_Process -Filter \"Name='PING.EXE'\" | ? CommandLine -match '127.0.0.3').Count");
  await until("ping", () => count() === "1");
  await requestOnce("schedule.stop", { schedule_id: long });
  await until("ping ended", () => count() === "0");
});
const farDir = join(home, "far");
mkdirSync(farDir, { recursive: true });
for (const [title, run] of oneSshSteps({ dir: farDir, sh: shared.os.claudeCommand("").file, version: shared.HANDLER_VERSION })) await step(title, () => run(shared));
await step("new panes work after the holder dies", async () => {
  process.kill(Number(readFileSync(join(config, "holder.pid"), "utf8")));
  const made = await until("new pane", () => {
    try {
      return answer("workspace", "create", "--cwd", home, "--label", "again").root_pane.pane_id;
    } catch {
      return null;
    }
  });
  handler("pane", "run", made, "echo AGAIN-ok");
  await until("text of the new pane", () => /^AGAIN-ok/m.test(read(made)));
});
await step("the daemon is stopped", () => void handler("server", "stop"));
finish();
