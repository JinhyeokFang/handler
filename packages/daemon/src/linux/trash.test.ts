import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { moveToTrash } from "./trash.js";

const root = mkdtempSync(join(tmpdir(), "handler-trash-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("two files with one name are both kept in the trash with where they were", async () => {
  const [path, trash] = [join(root, "메모 1.txt"), join(root, "Trash")];
  for (const text of ["first", "second"]) {
    writeFileSync(path, text);
    await moveToTrash(path, trash);
    assert.ok(!existsSync(path));
  }
  assert.deepEqual(readdirSync(join(trash, "files")).sort(), ["메모 1.txt", "메모 1.txt.2"]);
  assert.equal(readFileSync(join(trash, "files", "메모 1.txt.2"), "utf8"), "second");
  const note = readFileSync(join(trash, "info", "메모 1.txt.2.trashinfo"), "utf8");
  assert.equal(decodeURIComponent(/^Path=(.+)$/m.exec(note)![1]!), path);
  assert.match(note, /^DeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/m);
});

test("a file that can't be moved leaves no note behind", async () => {
  const trash = join(root, "Other");
  await assert.rejects(moveToTrash(join(root, "missing"), trash));
  assert.deepEqual(readdirSync(join(trash, "info")), []);
});
