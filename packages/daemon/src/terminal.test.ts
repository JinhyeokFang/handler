import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HeldPty, type HolderLink } from "./holder/link.js";
import { PaneTerminal, shellIntegrationEnv, splitSessionProcesses } from "./terminal.js";

test("pane.read returns every line when lines exceeds the screen", async () => {
  const terminal = new PaneTerminal(
    { workspaceId: "w1", tabId: "w1:t1", paneId: "w1:p1", socketPath: "/tmp/none.sock", binPath: null },
    tmpdir(),
    40,
    10,
  );
  try {
    terminal.screen.reset();
    await new Promise<void>((resolve) => terminal.screen.write("\x1b[?1049h\x1b[H\x1b[2JROW0\r\nROW1\r\nROW2", resolve));
    const all = terminal.read("visible", "text", 80);
    assert.equal(all.text, "ROW0\nROW1\nROW2");
    assert.equal(all.truncated, false);
    const last = terminal.read("visible", "text", 2);
    assert.equal(last.text, "ROW1\nROW2");
    assert.equal(last.truncated, true);
  } finally {
    terminal.kill();
  }
});

test("bash puts the app commands first after its own profile", () => {
  const home = mkdtempSync(join(tmpdir(), "handler-bash-"));
  writeFileSync(join(home, ".bash_profile"), "PATH=/own/bin:$PATH\n");
  const env = shellIntegrationEnv("/bin/bash", { HOME: home, PATH: "/usr/bin:/bin" }, home);
  const path = execFileSync("/bin/bash", ["-lc", 'eval "$PROMPT_COMMAND"; eval "$PROMPT_COMMAND"; echo "$PATH"'], { env, encoding: "utf8" });
  assert.ok(path.startsWith(`${home}:/own/bin:`));
  assert.equal(shellIntegrationEnv("/bin/zsh", { PATH: "/usr/bin" }, home).PROMPT_COMMAND, undefined);
});

test("the daemon answers terminal queries when no window is attached", async () => {
  const terminal = new PaneTerminal(
    { workspaceId: "w1", tabId: "w1:t1", paneId: "w1:p1", socketPath: "/tmp/none.sock", binPath: null },
    tmpdir(),
    80,
    24,
    { argv: ["/bin/sh", "-c", "stty -echo -icanon min 1; printf '\\033[6n'; dd bs=1 count=6 2>/dev/null | od -An -c"] },
  );
  let output = "";
  terminal.on("output", (data) => (output += data));
  await new Promise<void>((resolve) => terminal.on("exit", () => resolve()));
  terminal.kill();
  assert.match(output, /033\s+\[\s+1\s+;\s+1\s+R/);
});

const IDENTITY = { workspaceId: "w1", tabId: "w1:t1", paneId: "w1:p1", socketPath: "/tmp/none.sock", binPath: null };

test("the exit event carries the signal that ended the program", async () => {
  const terminal = new PaneTerminal(IDENTITY, tmpdir(), 80, 24, { argv: ["/bin/sleep", "30"] });
  const ended = new Promise<[number, number | null]>((resolve) => terminal.on("exit", (code, signal) => resolve([code, signal])));
  process.kill(terminal.pid, "SIGKILL");
  assert.equal((await ended)[1], 9);
  await terminal.kill();
  const plain = new PaneTerminal(IDENTITY, tmpdir(), 80, 24, { argv: ["/bin/sh", "-c", "exit 3"] });
  assert.deepEqual(await new Promise((resolve) => plain.on("exit", (code, signal) => resolve([code, signal]))), [3, null]);
  await plain.kill();
});

test("the daemon answers a status query before a later device attributes query", { timeout: 10_000 }, async () => {
  const terminal = new PaneTerminal(IDENTITY, tmpdir(), 80, 24, { argv: ["/bin/sh", "-c", "stty -echo -icanon min 0 time 10; printf '\\033]7501;?\\007\\033[c'; dd bs=1 count=200 2>/dev/null | od -An -c | tr -d ' \\n'"] });
  let output = "";
  terminal.on("output", (data) => (output += data));
  await new Promise<void>((resolve) => terminal.on("exit", () => resolve()));
  await terminal.kill();
  assert.match(output, /033\]7501;\?:states=idle,working,done,blocked,error:kinds=permission,question,auth\\a033\[\?1;2c/);
});

test("closing a pane ends the shell and foreground groups and only hangs up the rest", () => {
  const table = ["  10 10 20", "  11 10 20", "  20 20 20", "  21 20 20", "  30 30 20", ""].join("\n");
  assert.deepEqual(splitSessionProcesses(10, table), { owned: [10, 11, 20, 21], others: [30] });
  assert.deepEqual(splitSessionProcesses(10, ""), { owned: [10], others: [] });
});

test("a nohup program keeps running after its pane closes", async () => {
  const terminal = new PaneTerminal(IDENTITY, tmpdir(), 80, 24, { argv: ["/bin/bash", "-c", "set -m; nohup sleep 60 >/dev/null 2>&1 & sleep 61 & echo pids $! $(jobs -p) end; sleep 62"] });
  let output = "";
  await new Promise<void>((resolve) =>
    terminal.on("output", (data) => {
      output += data;
      if (output.includes("end")) resolve();
    }),
  );
  const [plain, detached] = output.match(/\d+/g)!.map(Number) as [number, number];
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    await new Promise((resolve) => setTimeout(resolve, 200));
    await terminal.kill();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(alive(terminal.pid), false);
    assert.equal(alive(plain), false);
    assert.equal(alive(detached), true);
  } finally {
    if (alive(detached)) process.kill(detached, "SIGKILL");
  }
});

test("closing a held terminal that has not started yet ends its program and never signals pid 0", { timeout: 10_000 }, async (t) => {
  const kill = process.kill.bind(process);
  const signalled: number[] = [];
  t.mock.method(process, "kill", (pid: number, signal?: NodeJS.Signals | number) => {
    signalled.push(pid);
    return pid > 0 ? kill(pid, signal) : true;
  });
  const released: string[] = [];
  const link = { input: () => undefined, control: () => undefined, forget: (route: { key: string }) => released.push(route.key) } as unknown as HolderLink;
  const held = new HeldPty(link, "w1:p1");
  const holder = { link: { spawnPty: () => held }, key: "w1:p1" } as unknown as { link: HolderLink; key: string };
  const terminal = new PaneTerminal(IDENTITY, tmpdir(), 80, 24, { holder });
  const program = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
  const ended = new Promise<NodeJS.Signals | null>((resolve) => program.once("exit", (_code, signal) => resolve(signal)));
  const closing = terminal.kill();
  held.adopt({ pid: program.pid! } as Parameters<HeldPty["adopt"]>[0]);
  await closing;
  assert.equal(await ended, "SIGHUP");
  assert.deepEqual(signalled.filter((pid) => pid <= 0), []);
  assert.deepEqual(released, ["w1:p1"]);
});
