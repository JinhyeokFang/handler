import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDaemon, throughCurrent, upgradeDaemon } from "./launch.js";

test("a command in one version is reached through the version in use", () => {
  const base = mkdtempSync(join(tmpdir(), "handler-launch-"));
  const folder = join(base, "versions", "0.1.0-abc");
  const command = join(folder, "resources", "bin", "handler");
  mkdirSync(join(folder, "resources", "bin"), { recursive: true });
  writeFileSync(command, "");
  assert.equal(throughCurrent(command), command);
  symlinkSync(folder, join(base, "current"));
  assert.equal(throughCurrent(command), join(base, "current", "resources", "bin", "handler"));
  assert.equal(throughCurrent("/opt/Handler/resources/bin/handler"), "/opt/Handler/resources/bin/handler");
});

test("a window on another computer's daemon neither replaces that daemon nor starts one here", { skip: process.platform === "win32" ? "listens on a Unix socket file" : false }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-far-"));
  const path = join(dir, "handler.sock");
  const asked: string[] = [];
  const names = ["HANDLER_REMOTE", "HANDLER_SOCKET_PATH", "HANDLER_CONFIG_DIR"];
  const before = names.map((name) => process.env[name]);
  let server: Server | null = null;
  try {
    process.env.HANDLER_CONFIG_DIR = dir;
    process.env.HANDLER_SOCKET_PATH = path;
    process.env.HANDLER_REMOTE = "me@box";
    await ensureDaemon(200);
    assert.deepEqual(["daemon.log", "daemon.pid", "handler.sock"].filter((name) => existsSync(join(dir, name))), []);
    server = createServer((socket) =>
      socket.on("data", (line) => {
        const { id, method } = JSON.parse(String(line)) as { id: string; method: string };
        asked.push(method);
        socket.write(`${JSON.stringify(method === "ping" ? { id, result: { type: "pong", build: "another", capabilities: { live_handoff: true } } } : { id, error: { code: "refused", message: "refused" } })}\n`);
      }),
    ).listen(path);
    assert.equal(await upgradeDaemon(200), false);
    assert.deepEqual(asked, []);
    delete process.env.HANDLER_REMOTE;
    await assert.rejects(upgradeDaemon(200), /refused/);
    assert.deepEqual(asked, ["ping", "server.live_handoff"]);
  } finally {
    server?.close();
    names.forEach((name, index) => (before[index] === undefined ? delete process.env[name] : (process.env[name] = before[index])));
    rmSync(dir, { recursive: true, force: true });
  }
});
