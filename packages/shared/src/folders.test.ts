import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { homePath } from "./folders.js";

test("a path that starts with ~ leads to the home folder", () => {
  assert.equal(homePath("~"), homedir());
  assert.equal(homePath("~/notes"), join(homedir(), "notes"));
  assert.equal(homePath(" /tmp/a "), "/tmp/a");
});
