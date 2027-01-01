import assert from "node:assert/strict";
import { test } from "node:test";
import { folderOfSocket, launchdJob, macStart, nothingToUpdate, registeredFolder, systemdUnit } from "./service.js";

test("the systemd unit follows the daemon to a new process and leaves the panes alone", () => {
  const unit = systemdUnit("/home/me/.local/share/handler/server/bin/handler", "/home/me/.config/handler/daemon.pid", null);
  assert.match(unit, /^Type=forking\nPIDFile=\/home\/me\/\.config\/handler\/daemon\.pid\nEnvironment="HANDLER_SERVICE=1"\nExecStart="\/home\/me\/\.local\/share\/handler\/server\/bin\/handler" server start\nKillMode=process$/m);
  assert.match(unit, /^WantedBy=default\.target$/m);
});

test("characters systemd reads are escaped", () => {
  const unit = systemdUnit('/home/a "b" 50%/$x/handler', "/home/50%/daemon.pid", '/home/50%/a "b"');
  assert.match(unit, /^ExecStart="\/home\/a \\"b\\" 50%%\/\$\$x\/handler" server start$/m);
  assert.match(unit, /^PIDFile=\/home\/50%%\/daemon\.pid$/m);
  assert.match(unit, /^Environment="HANDLER_CONFIG_DIR=\/home\/50%%\/a \\"b\\""$/m);
});

test("the launchd job names a user only when it starts before login", () => {
  const job = launchdJob("/Users/a&b/handler", "/Users/a&b", "/Users/a&b/daemon.log", null, null);
  assert.ok(job.includes("<string>/Users/a&amp;b/handler</string>"));
  assert.ok(!job.includes("UserName") && !job.includes("HANDLER_CONFIG_DIR"));
  assert.match(launchdJob("/x", "/h", "/l", "me", null), /<key>UserName<\/key>\n {2}<string>me<\/string>/);
});

test("a Mac that starts Handler before login keeps that when it is updated without the option", () => {
  assert.equal(macStart(false, false, false), "login");
  assert.equal(macStart(true, false, false), "boot");
  assert.equal(macStart(false, false, true), "boot");
  assert.equal(macStart(false, true, true), "running at boot");
});

test("the launchd job starts with the settings folder chosen at install", () => {
  assert.match(launchdJob("/x", "/h", "/l", null, "/data/a&b"), /<key>HANDLER_CONFIG_DIR<\/key>\n {4}<string>\/data\/a&amp;b<\/string>\n {2}<\/dict>/);
});

test("the settings folder chosen at install is read back from what was registered", () => {
  for (const folder of ["/data/handler", '/data/50% "a" & <b> \\c']) {
    assert.equal(registeredFolder(systemdUnit("/x", "/p", folder)), folder);
    assert.equal(registeredFolder(launchdJob("/x", "/h", "/l", null, folder)), folder);
  }
  assert.equal(registeredFolder(systemdUnit("/x", "/p", null)), null);
  assert.equal(registeredFolder(launchdJob("/x", "/h", "/l", null, null)), null);
});

test("an update without an address says where to set one", () => {
  assert.match(nothingToUpdate(""), /no address to update from; set releases under \[update\] in config\.toml\. To update from a bundle you built/);
  assert.match(nothingToUpdate("https://example.com/releases"), /no newer server bundle at https:\/\/example\.com\/releases\./);
});

test("inside a pane the settings folder is the one its socket is in", () => {
  assert.equal(folderOfSocket("/data/c/handler.sock", "/home/me/.config/handler"), "/data/c");
  assert.equal(folderOfSocket("/data/c/sessions/work/handler.sock", "/home/me/.config/handler"), "/data/c");
  assert.equal(folderOfSocket("/home/me/.config/handler/sessions/work/handler.sock", "/home/me/.config/handler"), null);
});
