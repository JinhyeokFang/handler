import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ApiError, requestOnce } from "./client.js";
import { sendFar } from "./joined/files.js";
import { MachineLink } from "./joined/link.js";
import { cutProblem, relayProblem, sshProblem } from "./ssh-problem.js";
import { SshRelay, openSshRelay, type FarProcess } from "./ssh-relay.js";

const NO_SHELL = process.platform === "win32" ? "starts a fake ssh made from a shell script; scripts/smoke-windows-more.mjs checks this on Windows" : false;

async function withRelay(run: (relay: SshRelay, dir: string) => Promise<void>, profile = ""): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "handler-relay-"));
  writeFileSync(join(dir, ".profile"), profile);
  writeFileSync(join(dir, "reach.sh"), `#!/bin/sh\necho "$@" | head -n 1 >> '${dir}/calls'\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec sh -c "$*"\n`, { mode: 0o755 });
  const relay = await openSshRelay({ program: join(dir, "reach.sh"), args: [], target: "me@box", env: { PATH: "/usr/bin:/bin", HOME: dir }, timeout: 10_000 });
  try {
    assert.ok(relay instanceof SshRelay, JSON.stringify(relay));
    await run(relay, dir);
  } finally {
    if (relay instanceof SshRelay) relay.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function ran(child: FarProcess, input: string | Buffer = ""): Promise<{ code: number | null; out: Buffer; said: string }> {
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    let said = "";
    child.stdout!.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr!.on("data", (chunk: Buffer) => (said += chunk));
    child.on("close", (code) => resolve({ code, out: Buffer.concat(out), said }));
    child.stdin!.end(input);
  });
}

test("many commands share one connection, each with its own input, output, and exit code", { skip: NO_SHELL }, () =>
  withRelay(async (relay, dir) => {
    const bytes = randomBytes(3 * 1024 * 1024);
    const [echoed, failed, quick, killed] = await Promise.all([ran(relay.run("cat"), bytes), ran(relay.run("echo out; echo err >&2; exit 7")), ran(relay.run(`printf '%s' "it's 한글"`)), ran(relay.run("kill -9 $$"))]);
    assert.ok(echoed.out.equals(bytes));
    assert.deepEqual([echoed.code, failed.code, failed.out.toString().trim(), failed.said.trim()], [0, 7, "out", "err"]);
    assert.deepEqual([quick.out.toString(), killed.code], ["it's 한글", 137]);
    assert.equal(readFileSync(join(dir, "calls"), "utf8").match(/^-T me@box/gm)?.length, 1);
  }),
);

test("a login greeting before the connection is ready is passed over", { skip: NO_SHELL }, () =>
  withRelay(async (relay) => assert.equal((await ran(relay.run("echo ok"))).out.toString(), "welcome\nok\n"), "echo welcome"),
);

test("a command that fills its output does not hold up the others, and ends when it is no longer wanted", { skip: NO_SHELL }, () =>
  withRelay(async (relay, dir) => {
    const loud = relay.run(`echo $$ > '${dir}/pid'; while :; do echo loud; done`);
    const upload = relay.run("sleep 2; cat > /dev/null");
    upload.stdin!.write(Buffer.alloc(8 * 1024 * 1024));
    loud.stdout!.resume();
    const started = Date.now();
    assert.equal((await ran(relay.run("echo ok"))).out.toString().trim(), "ok");
    assert.ok(Date.now() - started < 1_500, `${Date.now() - started}ms`);
    const closed = new Promise((resolve) => loud.on("close", resolve));
    loud.kill();
    await closed;
    upload.kill();
    const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
    const alive = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    for (const end = Date.now() + 5_000; alive() && Date.now() < end; await sleep(20));
    assert.equal(alive(), false);
  }),
);

test("a socket of the other computer answers over the same connection", { skip: NO_SHELL }, () =>
  withRelay(async (relay, dir) => {
    const server = createServer((socket) => socket.on("data", (line) => socket.end(`${JSON.stringify({ id: "x", result: { type: "ok", asked: JSON.parse(String(line)).method } })}\n`))).listen(join(dir, "far.sock"));
    try {
      const answer = await requestOnce("ping", {}, join(dir, "far.sock"), (path) => relay.dial(path));
      assert.deepEqual(answer, { type: "ok", asked: "ping" });
      await assert.rejects(requestOnce("ping", {}, join(dir, "none.sock"), (path) => relay.dial(path)), (error: Error) => !(error instanceof ApiError) && /No such file/.test(error.message));
    } finally {
      server.close();
    }
  }),
);

test("when the connection ends, everything on it ends and nothing is left waiting", { skip: NO_SHELL }, () =>
  withRelay(async (relay) => {
    const waiting = ran(relay.run("sleep 30"));
    await sleep(200);
    relay.close();
    await relay.ended;
    assert.equal((await waiting).code, null);
    assert.equal((await ran(relay.run("echo late"))).code, null);
  }),
);

test("a computer without perl, and one that never answers, are told apart from a failed sign-in", { skip: NO_SHELL }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-relay-"));
  const reach = (body: string) => {
    writeFileSync(join(dir, "reach.sh"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return openSshRelay({ program: join(dir, "reach.sh"), args: [], target: "me@box", env: { PATH: "/usr/bin:/bin" }, timeout: 500 });
  };
  try {
    assert.deepEqual(await reach("echo hello; echo @handler-no-perl"), { failed: "perl", said: "" });
    assert.deepEqual(await reach("exec sleep 20"), { failed: "late", said: "" });
    assert.deepEqual(await reach("echo no >&2; exit 255"), { failed: "ssh", said: "no\n" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a sign-in that fails is told in plain words with what ssh said", () => {
  const cases: [string, RegExp][] = [
    ["me@box: Permission denied (publickey).", /등록|registered/],
    ["No ED25519 host key is known for box and you have requested strict checking.\nHost key verification failed.", /처음|before/],
    ["@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.", /known_hosts/],
    ["ssh: connect to host box port 22: Connection refused", /닿지|reach/],
    ["ssh: Could not resolve hostname box: No such host is known.", /주소|address/],
    ["Bad owner or permissions on C:\\\\Users\\\\me/.ssh/config", /권한|permissions/],
    ["ssh was not found", /OpenSSH/],
  ];
  for (const [said, wanted] of cases) {
    assert.match(sshProblem(said), wanted);
    assert.ok(sshProblem(said).endsWith(`(${said.split("\n").at(-1)})`), sshProblem(said));
  }
  assert.equal(sshProblem("something new"), "something new");
  assert.match(sshProblem("Received disconnect from 10.0.0.2 port 22:2: Too many authentication failures\nDisconnected from 10.0.0.2 port 22"), /\(Received disconnect from .*: Too many authentication failures\)$/);
  const warned = "** WARNING: connection is not using a post-quantum key exchange algorithm.\n** The server may need to be upgraded. See https://openssh.com/pq.html\n";
  assert.equal(cutProblem(warned), cutProblem(""));
  assert.equal(relayProblem({ failed: "late", said: warned }), relayProblem({ failed: "late", said: "" }));
  assert.match(sshProblem(`${warned}me@box: Permission denied (publickey).`), /\(me@box: Permission denied \(publickey\)\.\)$/);
  assert.match(relayProblem({ failed: "perl", said: "" }), /perl/);
  assert.notEqual(relayProblem({ failed: "late", said: "" }), "");
});

test("a computer reached without a shared connection signs in once, and says so when it is cut or refused", { skip: NO_SHELL }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-alone-"));
  const socket = join(dir, "herdr.sock");
  const server = createServer((near) => near.on("data", () => near.write(`${JSON.stringify({ id: "x", result: { type: "ok" } })}\n`))).listen(socket);
  writeFileSync(join(dir, "herdr"), `#!/bin/sh\n[ -e '${dir}/slow' ] && { : > '${dir}/looking'; sleep 20; }\necho '${JSON.stringify({ running: true, protocol: 1, socket })}'\n`, { mode: 0o755 });
  writeFileSync(join(dir, "reach.sh"), `#!/bin/sh\necho call >> '${dir}/calls'; echo $$ > '${dir}/pid'\n[ -e '${dir}/refuse' ] && { echo 'me@box: Permission denied (publickey).' >&2; exit 255; }\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec sh -c "$*"\n`, { mode: 0o755 });
  const machine = { id: "0123abcd".repeat(4), label: "box", target: "me@box", session: "default", enabled: true };
  const nothing = () => "";
  const made = () => new MachineLink(machine, "box", { program: join(dir, "reach.sh"), alone: true, args: () => [], env: async () => ({ PATH: `${dir}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir }) }, { missing: nothing, outdated: nothing, stopped: nothing, notStarted: nothing, noAnswer: nothing });
  const link = made();
  const fresh = made();
  const until = async (ready: () => boolean) => {
    for (const end = Date.now() + 8_000; !ready(); await sleep(20)) assert.ok(Date.now() < end, JSON.stringify(link.info));
  };
  const calls = () => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n").length : 0);
  try {
    link.start();
    await until(() => link.info.status === "online");
    const peer = await link.open();
    assert.equal((await peer.request("ping")).type, "ok");
    assert.equal((await link.run("echo one")).out.trim(), "one");
    assert.equal(calls(), 1);
    writeFileSync(join(dir, "refuse"), "");
    const said: (string | null)[] = [];
    link.on("changed", () => said.push(`${link.info.status} ${link.info.error}`));
    const closed = new Promise((resolve) => peer.on("close", () => resolve(true)));
    await link.run("kill -9 $PPID");
    assert.equal(await closed, true);
    await until(() => link.info.status === "attention");
    assert.match(said[0]!, /^reconnecting .*(끊겼|was lost)/);
    assert.match(link.info.error!, /\(me@box: Permission denied \(publickey\)\.\)$/);
    rmSync(join(dir, "refuse"));
    link.hurry();
    await until(() => link.info.status === "online");

    const sending = assert.rejects(sendFar(link, "big.bin", Buffer.alloc(96 * 1024 * 1024)), /끊겼|was lost/);
    const cut = () => process.kill(Number(readFileSync(join(dir, "pid"), "utf8")), "SIGKILL");
    writeFileSync(join(dir, "slow"), "");
    setTimeout(cut, 20);
    await sending;
    link.stop();
    fresh.start();
    await until(() => existsSync(join(dir, "looking")));
    cut();
    await until(() => fresh.info.status !== "connecting");
    assert.match(`${fresh.info.status} ${fresh.info.error}`, /^reconnecting .*(끊겼|was lost)/);
  } finally {
    link.stop();
    fresh.stop();
    server.close();
    await sleep(100);
    rmSync(dir, { recursive: true, force: true });
  }
});
