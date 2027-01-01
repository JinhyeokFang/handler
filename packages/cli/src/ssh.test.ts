import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nestedLaunchBlocked } from "./nested.js";
import { managedSshConfigText, sshArgs, sshControlPath, sshForwardArgs } from "@handler/shared";

const NO_SHARED_SSH = process.platform === "win32" ? "ssh on Windows cannot share one connection" : false;

test("managed ssh keeps the connection alive and uses its own control socket", { skip: NO_SHARED_SSH }, () => {
  const args = sshArgs("me@host", {}, true);
  assert.equal(args[args.indexOf("-S") + 1], sshControlPath("me@host"));
  assert.ok(args.includes("ControlMaster=auto") && args.includes("ControlPersist=600") && args.includes("BatchMode=yes"));
  const text = readFileSync(args[args.indexOf("-F") + 1]!, "utf8");
  assert.match(text, /ServerAliveInterval 15\n {2}ServerAliveCountMax 4\n$/);
  const tunnel = sshArgs("me@host", { control: "/tmp/own.sock" }, true);
  assert.deepEqual([tunnel[tunnel.indexOf("-S") + 1], tunnel.filter((arg) => arg.startsWith("Control"))], ["/tmp/own.sock", ["ControlMaster=yes", "ControlPersist=no"]]);
  assert.ok(!sshArgs("me@host", { interactive: true }, true).includes("BatchMode=yes"));
});

test("ssh is left to the user's settings when managing is off", { skip: NO_SHARED_SSH }, () => {
  const args = sshArgs("me@host", {}, false);
  assert.ok(!args.includes("-F") && !args.includes("-S"));
  assert.notEqual(sshControlPath("me@host"), sshControlPath("you@host"));
  assert.ok(`${sshControlPath("me@host").replace("%C", "0".repeat(40))}.${"0".repeat(16)}`.length < 104);
  assert.equal(managedSshConfigText(["/home/me/.ssh/config"]).split("\n")[0], 'Include "/home/me/.ssh/config"');
});

test("where a connection cannot be shared, ssh is told not to look for one", () => {
  process.env.HANDLER_SSH_RELAY = "1";
  try {
    for (const manage of [true, false]) {
      const args = sshArgs("me@host", {}, manage);
      assert.ok(!args.includes("-S") && args.includes("ControlMaster=no") && args.includes("ControlPath=none") && args.includes("BatchMode=yes"));
      assert.equal(args.includes("ServerAliveInterval=15"), !manage);
    }
    const asking = sshArgs("me@host", { interactive: true }, false);
    assert.ok(!asking.includes("BatchMode=yes") && asking.includes("ServerAliveInterval=15"));
  } finally {
    delete process.env.HANDLER_SSH_RELAY;
  }
});

test("handler does not open inside its own pane unless allowed", () => {
  assert.equal(nestedLaunchBlocked(false, { HANDLER_ENV: "1" }), true);
  assert.equal(nestedLaunchBlocked(true, { HANDLER_ENV: "1" }), false);
  assert.equal(nestedLaunchBlocked(false, {}), false);
});

test("no ssh connection lends the other computer keys, a screen, or ports of this computer", { skip: NO_SHARED_SSH }, () => {
  for (const manage of [true, false]) {
    for (const options of [{}, { interactive: true }, { control: "/tmp/own.sock" }]) {
      const args = sshArgs("me@host", options, manage);
      for (const wanted of ["-a", "-x", "-k", "PermitLocalCommand=no", "ClearAllForwardings=yes"]) assert.ok(args.includes(wanted), `${JSON.stringify(options)} ${wanted}`);
    }
  }
});

test("ports are added without reading the user's ssh settings", () => {
  assert.deepEqual(sshForwardArgs("forward", "/tmp/own.sock", [["/a", "/b"], ["/c", "/d"]], "me@host"), ["-F", "/dev/null", "-S", "/tmp/own.sock", "-O", "forward", "-L", "/a:/b", "-L", "/c:/d", "me@host"]);
});

test("every ssh the command line opens takes its settings from one place", () => {
  for (const name of ["machine", "remote"]) {
    const source = readFileSync(new URL(`../src/${name}.ts`, import.meta.url), "utf8");
    const opened = source.match(/spawn(?:Sync)?\(sshProgram\(\), [^\n]*/g) ?? [];
    assert.ok(opened.length > 0);
    for (const line of opened) assert.ok(line.includes("...sshArgs(") || line.includes("sshForwardArgs(") || /\(sshProgram\(\), args,/.test(line), line);
  }
});
