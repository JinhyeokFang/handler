import { test } from "node:test";
import assert from "node:assert/strict";
import { apiSocketPath, clientSocketPath, daemonPidPath } from "./paths.js";

function withEnv(values: Record<string, string | undefined>, run: () => void): void {
  const saved: Record<string, string | undefined> = {};
  for (const key of ["CONFIG_DIR", "SOCKET_PATH", "SESSION"]) {
    saved[`HANDLER_${key}`] = process.env[`HANDLER_${key}`];
    delete process.env[`HANDLER_${key}`];
  }
  for (const key of Object.keys(values)) {
    saved[key] ??= process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  try {
    run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("an isolated config dir ignores an inherited socket outside it", () => {
  withEnv({ HANDLER_CONFIG_DIR: "/tmp/handler-test", HANDLER_SOCKET_PATH: "/Users/someone/.config/handler/handler.sock", HANDLER_SESSION: undefined }, () => {
    assert.equal(apiSocketPath(), "/tmp/handler-test/handler.sock");
    assert.equal(clientSocketPath(), "/tmp/handler-test/handler-client.sock");
    assert.equal(daemonPidPath().startsWith("/tmp/handler-test/"), true);
  });
});

test("a socket inside the isolated config dir is kept", () => {
  withEnv({ HANDLER_CONFIG_DIR: "/tmp/handler-test", HANDLER_SOCKET_PATH: "/tmp/handler-test/sessions/a/handler.sock", HANDLER_SESSION: undefined }, () => {
    assert.equal(apiSocketPath(), "/tmp/handler-test/sessions/a/handler.sock");
  });
  withEnv({ HANDLER_CONFIG_DIR: "/tmp/handler-test", HANDLER_SOCKET_PATH: "/tmp/handler-test-other/handler.sock", HANDLER_SESSION: undefined }, () => {
    assert.equal(apiSocketPath(), "/tmp/handler-test/handler.sock");
  });
});

test("without a config dir the socket override still wins", () => {
  withEnv({ HANDLER_CONFIG_DIR: undefined, HANDLER_SOCKET_PATH: "/tmp/remote-tunnel/handler.sock", HANDLER_SESSION: undefined }, () => {
    assert.equal(apiSocketPath(), "/tmp/remote-tunnel/handler.sock");
  });
});
