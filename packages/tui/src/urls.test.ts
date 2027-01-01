import assert from "node:assert/strict";
import { test } from "node:test";
import { isWebAddress, urlAround, urlsIn } from "./urls.js";

test("an address ends before the punctuation and the particle after it", () => {
  assert.deepEqual(urlsIn("see (https://a.example/x_(1)), or https://b.example/y.").map(({ url }) => url), ["https://a.example/x_(1)", "https://b.example/y"]);
  assert.deepEqual(urlsIn("https://a.example/x\uc5d0\uc11c").map(({ url }) => url), ["https://a.example/x"]);
});

test("only plain web addresses are handed to the program that opens them", () => {
  for (const address of ["https://a.example/x?y=1", "http://127.0.0.1:80/", "HTTP://a.example"]) assert.ok(isWebAddress(address), address);
  for (const address of ["file:///etc/hosts", "javascript:alert(1)", "slack://open", "-a Calculator", "--help", "https://a.example/ -a", "https://a.example/\n", "\u0007https://a.example", ""]) assert.ok(!isWebAddress(address), address);
});

test("only the place that was pressed counts", () => {
  assert.equal(urlAround("go https://a.example now", 5), "https://a.example");
  assert.equal(urlAround("go https://a.example now", 1), null);
});
