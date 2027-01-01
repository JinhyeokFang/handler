import assert from "node:assert/strict";
import { test } from "node:test";
import { fileUrl, folderOf, isAbsolutePath, lastPart, nameOf, pathIn, setHome, shortenHome, withinFolder } from "./home.js";
import { relativePath } from "./names.js";

test("a path is shown from the folder it is in", () => {
  setHome("/Users/me");
  assert.equal(relativePath("/work/a/b.ts", "/work"), "a/b.ts");
  assert.equal(relativePath("/work/a/b.ts", "/work/"), "a/b.ts");
  assert.equal(relativePath("/a.ts", "/"), "a.ts");
  assert.equal(relativePath("/workshop/a.ts", "/work"), "/workshop/a.ts");
  assert.equal(relativePath("/work\\a.ts", "/work"), "/work\\a.ts");
  assert.equal(relativePath("/Users/me/x.ts", "/work"), "~/x.ts");
  assert.equal(relativePath("/Users/me-too/x.ts", null), "/Users/me-too/x.ts");
  assert.equal(shortenHome("/Users/me"), "~");
  assert.equal(shortenHome("/Users/me/"), "~/");
});

test("a Windows path is shown from its folder with either separator", () => {
  setHome("C:\\Users\\me");
  assert.equal(relativePath("C:\\work\\a\\b.ts", "C:\\work"), "a\\b.ts");
  assert.equal(relativePath("C:\\work/a.ts", "C:\\work\\"), "a.ts");
  assert.equal(relativePath("C:\\a.ts", "C:\\"), "a.ts");
  assert.equal(relativePath("C:\\Users\\me\\한글 폴더\\x.ts", "C:\\work"), "~\\한글 폴더\\x.ts");
  assert.equal(relativePath("C:\\Users\\meow\\x.ts", "C:\\work"), "C:\\Users\\meow\\x.ts");
  assert.equal(withinFolder("\\\\server\\share\\a.ts", "\\\\server\\share"), "a.ts");
  assert.equal(lastPart("C:\\work\\그림.png"), "그림.png");
  assert.equal(lastPart("/work/a\\b.png"), "a\\b.png");
  setHome("");
  assert.equal(shortenHome("C:\\Users\\me"), "C:\\Users\\me");
});

test("a path is taken apart and joined with the separators of its system", () => {
  assert.deepEqual(["/a", "C:\\a", "\\\\server\\share", "a/b", "~/a"].map(isAbsolutePath), [true, true, true, false, false]);
  assert.deepEqual(["/a/b.ts", "C:\\a\\b.ts", "C:\\a/b.ts", "a/b.ts"].map(folderOf), ["/a", "C:\\a", "C:\\a", "a"]);
  assert.deepEqual(["/a/b/", "/", "C:\\a\\b\\", "C:\\"].map(nameOf), ["b", "/", "b", "C:"]);
  assert.deepEqual([pathIn("/", "a.ts"), pathIn("/a/", "b.ts"), pathIn("C:\\", "a.ts"), pathIn("C:\\a", "b/c.ts")], ["/a.ts", "/a/b.ts", "C:/a.ts", "C:\\a/b/c.ts"]);
  assert.equal(fileUrl("/a b/한.ts"), "file:///a%20b/%ED%95%9C.ts");
  assert.equal(fileUrl("C:\\a b\\c.ts"), "file:///C:/a%20b/c.ts");
});
