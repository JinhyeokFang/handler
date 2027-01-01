import assert from "node:assert/strict";
import { test } from "node:test";
import { appKind, socketHolders } from "./app-window.js";

const INSTALLED = "/Users/me/Applications/Handler.app/Contents/Frameworks/Handler Helper.app/Contents/MacOS/Handler Helper";
const APP = "/Users/me/Applications/Handler.app/Contents/MacOS/Handler";
const kind = (executable: string, args = "", environment = "", daemon = INSTALLED) => appKind({ executable, command: `${executable}${args}`, environment: `${executable}${args} ${environment}` }, daemon);

test("only windows of the installed app count as the app", () => {
  assert.equal(kind(APP), "app");
  assert.equal(kind(APP, " --user-data-dir=/tmp/a"), "app");
});

test("an app replaced by a new version needs no further signature check", () => {
  assert.equal(kind(APP.replace("Handler.app", "Handler.app.prev-20260101-0900")), "replaced");
  assert.equal(kind(APP.replace("Handler.app", "Handler.app.prev-x/y.app")), null);
});

test("apps with similar names or in other folders aren't the app", () => {
  for (const name of ["Handler.app2", "Handler.app.evil", "Handler.apple.app", "Handler 2.app"]) assert.equal(kind(APP.replace("Handler.app", name)), null, name);
  for (const path of ["/usr/bin/nc", "/opt/homebrew/bin/node", "/tmp/Handler.app/Contents/MacOS/Handler", `${APP}2`, INSTALLED]) assert.equal(kind(path), null, path);
});

test("the app run as Node or opened for remote control isn't the app", () => {
  assert.equal(kind(APP, " -e 1", "ELECTRON_RUN_AS_NODE=1"), null);
  assert.equal(kind(APP, "", "DYLD_INSERT_LIBRARIES=/tmp/a.dylib"), null);
  for (const arg of ["--inspect=0", "-inspect", "--INSPECT-brk", "-inspect-brk=1", "--remote-debugging-port=0", "-remote-debugging-port=0", "--Remote-Debugging-Pipe", "--remote-allow-origins=*", "--js-flags=--expose-gc", "--renderer-cmd-prefix=/tmp/a", "--gpu-launcher=/tmp/a"]) assert.equal(kind(APP, ` ${arg}`), null, arg);
});

test("in development only the repository's Electron window counts as the app", () => {
  const electron = "/code/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron";
  assert.equal(kind(electron, " --inspect=0", "", "/opt/homebrew/bin/node"), "app");
  assert.equal(kind("/opt/homebrew/bin/node", "", "", "/opt/homebrew/bin/node"), null);
  assert.equal(kind("/tmp/Electron.app/Contents/MacOS/Electron", "", "", "/opt/homebrew/bin/node"), null);
  assert.equal(kind(electron), null);
});

test("every process that holds the other end of a socket is found", () => {
  const listed = "p10\nf14\nd0xaa\nn/tmp/a.sock\nf15\nd0xbb\nn/tmp/a.sock\np20\nf3\nd0xcc\nn->0xaa\np30\nf9\nd0xcc\nn->0xaa\np40\nf3\nd0xdd\nn->0xbb\n";
  assert.deepEqual(socketHolders(listed, 10, 14), [20, 30]);
  assert.deepEqual(socketHolders(listed, 10, 99), []);
});
