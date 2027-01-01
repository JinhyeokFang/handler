import { test } from "node:test";
import assert from "node:assert/strict";
import { quotePath } from "./quote-path.js";

test("a dropped path is quoted for a Unix shell", () => {
  assert.equal(quotePath("/a/b.ts", "macos"), "/a/b.ts");
  assert.equal(quotePath("/a b/it's $(x).ts", "linux"), "'/a b/it'\\''s $(x).ts'");
  assert.equal(quotePath("/a\nb", "macos"), "$'/a\\012b'");
});

test("a dropped path on Windows is quoted so that cmd, PowerShell, and Bash read it alike", () => {
  assert.equal(quotePath("C:\\work\\a.ts", "windows"), '"C:\\work\\a.ts"');
  assert.equal(quotePath("C:\\", "windows"), '"C:/"');
  assert.equal(quotePath("C:\\한글 폴더\\it's & (1).ts", "windows"), '"C:\\한글 폴더\\it\'s & (1).ts"');
});

test("a name that a Windows shell could run is never typed", () => {
  for (const name of ["$(calc).txt", "`calc`.txt", "%PATH%.txt", "a!b.txt", "\u201d; calc; \u201d.txt", "a\rcalc.txt"]) assert.equal(quotePath(`C:\\work\\${name}`, "windows"), null, name);
});

test("a path on another computer keeps the Unix quoting on Windows", () => {
  assert.equal(quotePath("/tmp/$(x).txt", "windows"), "'/tmp/$(x).txt'");
});
