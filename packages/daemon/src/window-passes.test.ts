import assert from "node:assert/strict";
import { test } from "node:test";
import { signPass } from "@handler/shared";
import { sessionDisplay } from "./linux/display.js";
import { appProgram, launchEnvironment, WindowPasses } from "./window-passes.js";

const key = "ab".repeat(32);

function kept(pid = process.pid): WindowPasses {
  const passes = new WindowPasses(null);
  passes.take([{ window: "w", key, pid }]);
  return passes;
}

test("a window proves itself with the key it was started with, and sees that the daemon has it too", () => {
  const passes = kept();
  const { proving, answer } = passes.begin({ window: "w", nonce: "n1" })!;
  assert.equal(answer.proof, signPass(key, "daemon", "n1", answer.nonce));
  assert.equal(passes.proves(proving, signPass(key, "window", answer.nonce, "n1")), true);
});

test("the daemon's own proof, another key, and an old answer do not open it", () => {
  const passes = kept();
  const first = passes.begin({ window: "w", nonce: "n1" })!;
  const old = signPass(key, "window", first.answer.nonce, "n1");
  const { proving, answer } = passes.begin({ window: "w", nonce: "n1" })!;
  for (const proof of [answer.proof, old, signPass("cd".repeat(32), "window", answer.nonce, "n1"), "", undefined]) assert.equal(passes.proves(proving, proof), false);
});

test("an unknown window and a window that has ended get no challenge", () => {
  assert.equal(kept().begin({ window: "x", nonce: "n" }), null);
  assert.equal(kept(2 ** 30).begin({ window: "w", nonce: "n" }), null);
});

test("passes of running windows go to the next daemon", () => {
  const next = new WindowPasses(null);
  next.take(kept().handOver());
  assert.ok(next.begin({ window: "w", nonce: "n" }));
  assert.deepEqual(kept(2 ** 30).handOver(), []);
});

test("the display comes from the login session, and a request adds only its startup tokens", () => {
  const own = { PATH: "/bin", DISPLAY: ":7", ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--inspect", LD_PRELOAD: "x" };
  const given = { DISPLAY: ":66", WAYLAND_DISPLAY: "fake", DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/fake", XDG_ACTIVATION_TOKEN: "t", NODE_OPTIONS: "--require x", PATH: "/evil" };
  assert.deepEqual(launchEnvironment(own, given, { DISPLAY: ":0" }), { PATH: "/bin", DISPLAY: ":0", XDG_ACTIVATION_TOKEN: "t" });
  assert.deepEqual(launchEnvironment(own, given, null), { PATH: "/bin", DISPLAY: ":66", WAYLAND_DISPLAY: "fake", DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/fake", XDG_ACTIVATION_TOKEN: "t" });
});

test("the login session's display is read from systemd, then from logind, and is unknown otherwise", async () => {
  const answering = (answers: Record<string, string>) => (file: string, args: string[]) => Promise.resolve(answers[`${file} ${args[0]}`] ?? "");
  assert.deepEqual(await sessionDisplay(1000, answering({ "systemctl --user": "HOME=/h\nWAYLAND_DISPLAY=wayland-0\nDISPLAY=:0\nLD_PRELOAD=x\n" })), { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" });
  const logind = { "loginctl show-user": "Display=2\n", "loginctl show-session": "Type=x11\nDisplay=:1\n" };
  assert.deepEqual(await sessionDisplay(1000, answering(logind)), { DISPLAY: ":1", XDG_SESSION_TYPE: "x11", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" });
  assert.equal(await sessionDisplay(1000, answering({ ...logind, "loginctl show-session": "Type=tty\nDisplay=\n" })), null);
  assert.equal(await sessionDisplay(1000, answering({})), null);
});

test("only the app can be opened, and only with known arguments", async () => {
  await assert.rejects(new WindowPasses(null).open({}), /without the app/);
  await assert.rejects(new WindowPasses(() => "/no/such/app").open({ args: ["--inspect"] }), /unsupported/);
});

test("the installed app is opened in its current version, on Linux through its starter", () => {
  const has = (...paths: string[]) => (path: string) => paths.includes(path);
  assert.equal(appProgram("/h/versions/1-a/handler", "linux", has("/h/current/handler", "/h/current/handler-start")), "/h/current/handler-start");
  assert.equal(appProgram("/opt/Handler/handler", "linux", has("/opt/Handler/handler", "/opt/Handler/handler-start")), "/opt/Handler/handler-start");
  assert.equal(appProgram("C:\\H\\versions\\1-a\\Handler.exe", "windows", has("C:\\H\\current\\Handler.exe")), "C:\\H\\current\\Handler.exe");
  assert.equal(appProgram("C:\\H\\current\\Handler.exe", "windows", has("C:\\H\\current\\Handler.exe")), "C:\\H\\current\\Handler.exe");
});
