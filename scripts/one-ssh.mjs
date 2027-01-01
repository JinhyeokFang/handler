import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { root } from "./test-env.mjs";

const ANSWERS = `use strict; use Socket; my $path = shift; unlink $path;
socket(my $server, AF_UNIX, SOCK_STREAM, 0) or die $!; bind($server, sockaddr_un($path)) or die "$path: $!"; listen($server, 64) or die $!;
$SIG{CHLD} = "IGNORE"; alarm 120;
while (accept(my $near, $server)) { next if fork; alarm 30; while (<$near>) { my ($id) = /"id":"([^"]*)"/;
if (/"bytes":(\\d+)/) { print $near qq({"id":"$id","result":{"type":"big","text":"), "x" x $1, qq("}}\\n); close $near; exit }
syswrite($near, qq({"id":"$id","result":{"type":"pong","from":"$path"}}\\n)) } exit }
`;

export function oneSshSteps({ dir, sh, version, node = process.execPath }) {
  const posix = (path) => (process.platform === "win32" ? path.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`) : path);
  const sockets = process.platform === "win32" ? `/tmp/handler-${process.pid}` : join(dir, "far");
  const bin = join(dir, "far-bin");
  const calls = join(dir, "calls");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(dir, "answers.pl"), ANSWERS);
  const status = JSON.stringify({ running: true, protocol: 1, socket: `${sockets}.sock` });
  writeFileSync(join(bin, "handler"), `#!/bin/sh\ncase "$*" in *--version) [ -e '${posix(join(dir, "slow"))}' ] && sleep 5; echo 'handler ${version}' ;; *) echo '${status}' ;; esac\n`, { mode: 0o755 });
  writeFileSync(
    join(dir, "reach.cjs"),
    `const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
require("node:fs").appendFileSync(${JSON.stringify(calls)}, process.pid + "\\n");
const child = spawn(${JSON.stringify(sh)}, ["-c", args.slice(args.indexOf("--") + 1).join(" ")], { env: { ...process.env, HOME: ${JSON.stringify(dir)} } });
process.stdin.pipe(child.stdin).on("error", () => undefined);
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
child.on("close", (code) => process.exit(code ?? 255));
`,
  );
  writeFileSync(join(dir, ".profile"), `export PATH='${posix(bin)}':/usr/bin:/bin\n`);
  writeFileSync(join(dir, "reach.cmd"), '@node "%~dp0\\reach.cjs" %*\r\n');
  writeFileSync(join(dir, "reach"), `#!/bin/sh\nexec '${node}' '${join(dir, "reach.cjs")}' "$@"\n`, { mode: 0o755 });
  const program = join(dir, process.platform === "win32" ? "reach.cmd" : "reach");
  const pids = () => readFileSync(calls, "utf8").trim().split("\n").map(Number);
  const signIns = () => pids().length;

  const opened = async (shared) => {
    const relay = await shared.openSshRelay({ program, args: shared.sshArgs("me@box"), target: "me@box", env: shared.sshEnvironment(process.env), timeout: 30_000 });
    assert.ok(relay instanceof shared.SshRelay, JSON.stringify(relay));
    return relay;
  };
  const ran = (child, input = "") =>
    new Promise((resolve) => {
      const out = [];
      let said = "";
      child.stdout.on("data", (chunk) => out.push(chunk));
      child.stderr.on("data", (chunk) => (said += chunk));
      child.on("close", (code) => resolve({ code, out: Buffer.concat(out), said }));
      child.stdin.end(input);
    });
  const serve = (relay) => {
    for (const path of [`${sockets}.sock`, `${sockets}-client.sock`]) relay.run(`exec perl '${posix(join(dir, "answers.pl"))}' '${path}'`).on("error", () => undefined);
    return ran(relay.run(`for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do [ -S '${sockets}.sock' ] && [ -S '${sockets}-client.sock' ] && break; sleep 0.2; done`));
  };

  const openRemote = (noted) => {
    const env = { ...process.env, HANDLER_SSH_PROGRAM: program, HANDLER_SSH_RELAY: "1", HANDLER_UI_LANGUAGE: "ko", TEST_NOTED_WINDOW: noted, NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, "note-window.mjs"))}` };
    const child = spawn(node, [join(root, "packages", "cli", "dist", "main.js"), "--remote", "me@box"], { env, stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => (text += chunk));
    return { said: () => text, ended: new Promise((resolve) => child.once("exit", resolve)), kill: () => child.kill("SIGKILL") };
  };

  return [
    [
      "one ssh carries many commands and sockets",
      async (shared) => {
        writeFileSync(calls, "");
        const relay = await opened(shared);
        try {
          const bytes = randomBytes(2 * 1024 * 1024);
          const [echoed, failed] = await Promise.all([ran(relay.run("cat"), bytes), ran(relay.run("echo 한글; echo no >&2; exit 7"))]);
          assert.ok(echoed.out.equals(bytes));
          assert.deepEqual([failed.code, failed.out.toString().trim(), failed.said.trim()], [7, "한글", "no"]);
          await serve(relay);
          const answer = await shared.requestOnce("ping", {}, `${sockets}.sock`, (path) => relay.dial(path));
          assert.equal(answer.from, `${sockets}.sock`);
          assert.equal(signIns(), 1);
        } finally {
          relay.close();
        }
      },
    ],
    [
      "handler --remote signs in once, answers on sockets of this computer, and says when it is cut",
      async (shared) => {
        const servers = await opened(shared);
        const noted = join(dir, "window.json");
        let child = null;
        try {
          await serve(servers);
          writeFileSync(calls, "");
          child = openRemote(noted);
          const { ended, said } = child;
          for (const end = Date.now() + 30_000; !/attached to|error:/.test(said()) && Date.now() < end; await sleep(50));
          assert.match(said(), /attached to me@box/);
          const { HANDLER_SOCKET_PATH: here } = JSON.parse(readFileSync(noted, "utf8"));
          assert.equal((await shared.requestOnce("ping", {}, here)).from, `${sockets}.sock`);
          for (const bytes of [20_000, 200_000, 1_000_000]) {
            const sizes = await Promise.all(Array.from({ length: 20 }, () => shared.requestOnce("big", { bytes }, here).then((answer) => answer.text.length, (error) => error.message)));
            assert.deepEqual([...new Set(sizes)], [bytes], `long answers of ${bytes} bytes`);
          }
          const window = await shared.ClientConnection.open(join(dirname(here), "handler-client.sock"));
          assert.equal((await window.request("ping")).from, `${sockets}-client.sock`);
          window.close();
          assert.equal(signIns(), 1);
          process.kill(pids()[0], "SIGKILL");
          assert.equal(await Promise.race([ended, sleep(10_000, "handler --remote did not end", { ref: false })]), 1, said());
          assert.match(said(), /error: 상대 컴퓨터와 연결이 끊겼습니다\n.*handler --remote me@box/);
          assert.equal(existsSync(here), false);
        } finally {
          child?.kill();
          servers.close();
        }
      },
    ],
    [
      "a connection cut right after signing in is told as cut, not as a missing Handler",
      async () => {
        writeFileSync(calls, "");
        writeFileSync(join(dir, "slow"), "");
        const { said, ended, kill } = openRemote(join(dir, "window.json"));
        try {
          for (const end = Date.now() + 20_000; readFileSync(calls, "utf8") === "" && Date.now() < end; await sleep(50));
          await sleep(1_500);
          process.kill(pids()[0], "SIGKILL");
          assert.equal(await Promise.race([ended, sleep(10_000, "handler --remote did not end", { ref: false })]), 1, said());
          assert.match(said(), /error: 상대 컴퓨터와 연결이 끊겼습니다/);
          assert.doesNotMatch(said(), /matching Handler/);
        } finally {
          kill();
          rmSync(join(dir, "slow"));
        }
      },
    ],
    [
      "a real ssh that cannot connect says so in plain words",
      async (shared) => {
        const target = "ssh://nobody@127.0.0.1:1";
        const failure = await shared.openSshRelay({ program: "ssh", args: shared.sshArgs(target), target, env: shared.sshEnvironment(process.env), timeout: 30_000 });
        assert.equal(failure.failed, "ssh", JSON.stringify(failure));
        console.log(shared.relayProblem(failure));
        assert.match(shared.relayProblem(failure), /^상대 컴퓨터에 닿지 않습니다.*\(/);
      },
    ],
  ];
}
