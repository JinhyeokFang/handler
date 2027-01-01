import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scrollbackLines } from "@handler/shared";
import { newTerminalCwd, shellCommand } from "./terminal-config.js";

const env = { SHELL: "/bin/sh", PATH: "/usr/bin:/bin" };

test("the configured shell and mode decide the pane command", () => {
  assert.deepEqual(shellCommand({ defaultShell: "", shellMode: "auto" }, env, "darwin"), { file: "/bin/sh", args: ["-l"] });
  assert.deepEqual(shellCommand({ defaultShell: "", shellMode: "auto" }, env, "linux"), { file: "/bin/sh", args: [] });
  assert.deepEqual(shellCommand({ defaultShell: "/bin/bash", shellMode: "non_login" }, env, "darwin"), { file: "/bin/bash", args: [] });
  assert.deepEqual(shellCommand({ defaultShell: " bash ", shellMode: "login" }, { PATH: "/bin" }, "linux"), { file: "/bin/bash", args: ["-l"] });
  assert.deepEqual(shellCommand({ defaultShell: "", shellMode: "login" }, { PATH: "/bin" }, "linux"), { file: "/bin/sh", args: ["-l"] });
  assert.throws(() => shellCommand({ defaultShell: "/no/such/shell", shellMode: "auto" }, env, "darwin"), /not executable/);
});

test("fish puts the app commands first after its own config", () => {
  const fish = join(mkdtempSync(join(tmpdir(), "handler-fish-")), "fish");
  writeFileSync(fish, "#!/bin/sh\n", { mode: 0o755 });
  const first = ["-C", "set -gx PATH $HANDLER_SHELL_BIN $PATH"];
  assert.deepEqual(shellCommand({ defaultShell: fish, shellMode: "login" }, env, "darwin"), { file: fish, args: ["-l", ...first] });
  assert.deepEqual(shellCommand({ defaultShell: fish, shellMode: "non_login" }, env, "darwin"), { file: fish, args: first });
});

test("new terminals follow, go home, stay, or use a fixed folder", () => {
  assert.equal(newTerminalCwd("follow", "/tmp/source", "/home/me"), "/tmp/source");
  assert.equal(newTerminalCwd("follow", null, "/home/me"), "/home/me");
  assert.equal(newTerminalCwd("home", "/tmp/source", "/home/me"), "/home/me");
  assert.equal(newTerminalCwd("current", "/tmp/source", "/home/me"), process.cwd());
  assert.equal(newTerminalCwd("~/work", "/tmp/source", "/home/me"), "/home/me/work");
  assert.equal(newTerminalCwd("/tmp/fixed", "/tmp/source", "/home/me"), "/tmp/fixed");
});

test("the scrollback byte limit becomes a line count for the pane width", () => {
  assert.equal(scrollbackLines(10_000_000, 120), 10_330);
  assert.equal(scrollbackLines(20_000, 120), 20);
  assert.equal(scrollbackLines(1, 120), 1);
});
