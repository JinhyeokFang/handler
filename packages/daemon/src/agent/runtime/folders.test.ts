import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { orderFolders, userPath } from "./folders.js";

test("folders are listed once, newest session first, with the asked folder on top", () => {
  const sessions = [
    { cwd: "/a", lastModified: 10 },
    { cwd: "/b", lastModified: 30 },
    { cwd: "/a", lastModified: 20 },
    { lastModified: 99 },
  ];
  assert.deepEqual(orderFolders(sessions, ["/c", "/b"], null).map((f) => f.path), ["/b", "/a", "/c"]);
  assert.deepEqual(orderFolders(sessions, [], "/d").map((f) => f.path), ["/d", "/b", "/a"]);
  assert.equal(orderFolders(sessions, [], "/a")[0]!.lastUsed, 20);
});

test("typed paths are read from the home folder", () => {
  assert.equal(userPath("~/work/"), join(homedir(), "work"));
  assert.equal(userPath("work"), join(homedir(), "work"));
  assert.equal(userPath(" /tmp/x "), "/tmp/x");
});
