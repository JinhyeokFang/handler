import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { filesInCommand, openedFiles } from "./opened-files.js";

const paths = (command: string, cwd = "/work/todo") => filesInCommand(command, cwd).map(({ path }) => path);

test("files read by commands are found through cd, git -C, and variables", () => {
  assert.deepEqual(paths("cat src/list.ts"), ["/work/todo/src/list.ts"]);
  assert.deepEqual(paths("cd api && sed -n 10,40p src/item.ts | head -5"), ["/work/todo/api/src/item.ts"]);
  assert.deepEqual(paths("git -C ../notes show origin/main:src/a.ts"), ["/work/notes/src/a.ts"]);
  assert.deepEqual(paths('D=web/src; grep -n "x" $D/page.tsx'), ["/work/todo/web/src/page.tsx"]);
  assert.deepEqual(paths("cat ~/notes/a.md"), [join(homedir(), "notes/a.md")]);
});

test("words that aren't files and build output folders are left out", () => {
  assert.deepEqual(paths("npm run build && ls -la && curl https://example.com/a.js"), []);
  assert.deepEqual(paths("cat node_modules/x/index.js dist/a.js/../b.js"), []);
  assert.deepEqual(paths("ls src/**/*.ts"), []);
});

test("the line range shown by sed is kept", () => {
  assert.deepEqual(filesInCommand("sed -n '10,40p' src/item.ts", "/work"), [{ path: "/work/src/item.ts", from: 10, to: 40, whole: false }]);
});

test("Read uses the lines that were shown, and Edit the changed text", () => {
  const read = openedFiles("Read", { file_path: "/work/a.ts" }, { file: { content: "const total = 1;", startLine: 5, numLines: 1, totalLines: 90 } }, "/work");
  assert.deepEqual(read, { files: [{ path: "/work/a.ts", from: 5, to: 5, whole: false }], text: "const total = 1;" });
  const edit = openedFiles("Edit", { file_path: "/work/a.ts", old_string: "a", new_string: "b" }, {}, "/work");
  assert.equal(edit.text, "a\nb");
  assert.deepEqual(openedFiles("Glob", { path: "/work" }, {}, "/work").files, []);
});
