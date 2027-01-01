import assert from "node:assert/strict";
import { homedir } from "node:os";
import { test } from "node:test";
import { editedFile, filesIn, portNamed, screensIn, textsIn } from "./made-reading.js";

test("only paths of files that can be opened are read from text", () => {
  assert.deepEqual(filesIn("`/w/표_1.xlsx` 와 /w/그림.png, ~/Downloads/a.csv 를 만들었습니다. /w/a.xlsx 는 다시"), ["/w/표_1.xlsx", "/w/그림.png", `${homedir()}/Downloads/a.csv`, "/w/a.xlsx"]);
  assert.deepEqual(filesIn("/w/code.ts ./b.md docs/c.md https://x.dev/w/d.html /w/e.md5 /w/e.md5"), []);
  assert.deepEqual(filesIn("/w/a.md /w/a.md"), ["/w/a.md"]);
});

test("only the port and path of a local address are read, and what follows the question mark is dropped", () => {
  assert.deepEqual(screensIn("http://localhost:5173/a/b?token=1 http://127.0.0.1:3000/ http://app.localhost:8080"), [{ port: 5173, path: "/a/b" }, { port: 3000, path: null }, { port: 8080, path: null, name: "app.localhost" }]);
  assert.deepEqual(screensIn("https://example.com:5173/a localhost:5173"), []);
});

test("a name address without a port is read too", () => {
  assert.deepEqual(screensIn("http://web.shop.localhost/web?x=1 `http://acme.web-1.shop.localhost` http://web.한글-폴더.localhost/a"), [
    { port: 80, path: "/web", name: "web.shop.localhost" },
    { port: 80, path: null, name: "acme.web-1.shop.localhost" },
    { port: 80, path: "/a", name: new URL("http://web.한글-폴더.localhost").hostname },
  ]);
  assert.deepEqual(screensIn("http://localhost/a http://web.localhost.example.com/a http://web.localhosts/a"), []);
});

test("a server's port is found by name, with a prefix too", () => {
  const servers = [{ port: 5173, hosts: ["web.shop.localhost", null] }, { port: 5174, hosts: ["acme.web.shop.localhost", "web.한글.localhost"] }];
  assert.equal(portNamed("web.shop.localhost", servers), 5173);
  assert.equal(portNamed("other.web.shop.localhost", servers), 5173);
  assert.equal(portNamed("acme.web.shop.localhost", servers), 5174);
  assert.equal(portNamed(new URL("http://web.한글.localhost").hostname, servers), 5174);
  assert.equal(portNamed("shop.localhost", servers), null);
});

test("edited files and text given to tools are read", () => {
  assert.equal(editedFile("Write", { file_path: "/w/a.md" }), "/w/a.md");
  assert.equal(editedFile("NotebookEdit", { notebook_path: "/w/a.ipynb" }), "/w/a.ipynb");
  assert.equal(editedFile("Read", { file_path: "/w/a.md" }), null);
  assert.equal(textsIn({ url: "http://localhost:1/a", more: [{ text: "b" }, 3, null] }), "http://localhost:1/a\nb");
});
