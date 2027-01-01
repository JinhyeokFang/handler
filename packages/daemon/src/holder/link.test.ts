import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { holderSocketPath } from "@handler/shared";
import { HolderLink } from "./link.js";
import { encodeFrame, HELLO, HOLDER_VERSION } from "./protocol.js";

delete process.env.HANDLER_SOCKET_PATH;

test("a program started in a pane right after its shell talks to that program, not to the shell", { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-link-"));
  const before = process.env.HANDLER_CONFIG_DIR;
  process.env.HANDLER_CONFIG_DIR = dir;
  const link = await HolderLink.open();
  const { holder_pid } = await link.hello();
  try {
    const env = { PATH: "/usr/bin:/bin" };
    const shell = link.spawnPty("w1:p1", "/bin/sleep", ["30"], env, dir, 80, 24);
    const dropped = link.spawn("w1:p1", { command: "/bin/sh", args: ["-c", "echo dropped; sleep 30"], env, cwd: dir, signal: new AbortController().signal }, () => undefined);
    dropped.detach();
    const program = link.spawn("w1:p1", { command: "/bin/sh", args: ["-c", 'read line; echo "program:$line"'], env, cwd: dir, signal: new AbortController().signal }, () => undefined);
    program.stdin.write("hello\n");
    let output = "";
    program.stdout.on("data", (data: Buffer) => (output += data.toString("utf8")));
    await new Promise((resolve) => program.once("exit", resolve));
    assert.equal(output, "program:hello\n");
    await shell.started;
    assert.ok(shell.pid > 0);
    assert.notEqual(shell.pid, program.pid);
    shell.release(true);
  } finally {
    link.goodbye();
    process.kill(holder_pid, "SIGTERM");
    if (before === undefined) delete process.env.HANDLER_CONFIG_DIR;
    else process.env.HANDLER_CONFIG_DIR = before;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lost holder is replaced and new programs run in the new one", { timeout: 40_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-link-"));
  const before = process.env.HANDLER_CONFIG_DIR;
  process.env.HANDLER_CONFIG_DIR = dir;
  const link = await HolderLink.open();
  const { holder_pid } = await link.hello();
  let restored = 0;
  link.on("restored", () => (restored += 1));
  try {
    const env = { PATH: "/usr/bin:/bin" };
    const shell = link.spawnPty("w1:p1", "/bin/sh", ["-c", "echo up; exec sleep 30"], env, dir, 80, 24);
    await new Promise<void>((resolve) => shell.once("data", () => resolve()));
    const lost = new Promise<void>((resolve) => shell.once("lost", () => resolve()));
    process.kill(holder_pid, "SIGKILL");
    await lost;
    assert.equal(link.connected, false);
    const refused = link.spawnPty("w1:p2", "/bin/sleep", ["30"], env, dir, 80, 24);
    await new Promise<void>((resolve) => refused.once("lost", () => resolve()));
    await link.ready();
    assert.equal(restored, 1);
    const next = link.spawnPty("w1:p1", "/bin/sleep", ["30"], env, dir, 80, 24);
    await next.started;
    assert.ok(next.pid > 0);
    next.release(true);
  } finally {
    link.goodbye();
    if (before === undefined) delete process.env.HANDLER_CONFIG_DIR;
    else process.env.HANDLER_CONFIG_DIR = before;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a wrong message to the holder ends neither the daemon's connection nor its programs", { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-link-"));
  const before = process.env.HANDLER_CONFIG_DIR;
  process.env.HANDLER_CONFIG_DIR = dir;
  const link = await HolderLink.open();
  const { holder_pid } = await link.hello();
  let cut = 0;
  link.on("replaced", () => (cut += 1));
  link.on("lost", () => (cut += 1));
  try {
    assert.equal(statSync(holderSocketPath()).mode & 0o777, 0o600);
    const shell = link.spawnPty("w1:p1", "/bin/cat", [], { PATH: "/usr/bin:/bin" }, dir, 80, 24);
    await shell.started;
    for (const wrong of [encodeFrame(HELLO, 0, { version: HOLDER_VERSION, owner_pid: 1 }), encodeFrame(HELLO, 0, "not json")]) {
      const other = connect(holderSocketPath());
      other.on("error", () => undefined);
      other.write(wrong);
      await once(other, "close");
    }
    shell.resize(-1, -1);
    let output = "";
    shell.onData((data) => (output += data));
    shell.write("still here\n");
    while (!output.includes("still here")) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(cut, 0);
    shell.release(true);
  } finally {
    link.goodbye();
    process.kill(holder_pid, "SIGTERM");
    if (before === undefined) delete process.env.HANDLER_CONFIG_DIR;
    else process.env.HANDLER_CONFIG_DIR = before;
    rmSync(dir, { recursive: true, force: true });
  }
});
