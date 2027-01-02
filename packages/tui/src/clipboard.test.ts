import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { os } from "@handler/shared";
import { droppedImage, droppedPath } from "./clipboard.js";

test("a picture file dropped on the terminal is known by its path", { skip: os.name === "windows" }, () => {
  assert.equal(droppedPath("/tmp/a\\ b.png"), "/tmp/a b.png");
  assert.equal(droppedPath("'/tmp/a b.JPG'\n"), "/tmp/a b.JPG");
  assert.equal(droppedPath("file:///tmp/a%20b.webp"), "/tmp/a b.webp");
  assert.deepEqual([droppedPath("/tmp/a.bmp"), droppedPath("/tmp/a.bmp", true)], [null, "/tmp/a.bmp"]);
  for (const text of ["", "a.png", "/tmp/a.txt", "/tmp/a.svg", "look at /tmp/a.png", "/tmp/a.png\n/tmp/b.png"]) assert.equal(droppedPath(text), null, text);
});

test("only a file that is there is read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-drop-"));
  const path = join(dir, "a.jpg");
  writeFileSync(path, "abc");
  assert.deepEqual(await droppedImage(path), { extension: "jpg", media_type: "image/jpeg", data: "YWJj" });
  assert.equal(await droppedImage(join(dir, "b.jpg")), null);
  rmSync(dir, { recursive: true });
});
